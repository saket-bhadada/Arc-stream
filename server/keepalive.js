import dotenv from 'dotenv';
import { checkDatabaseHealth, dbState, initDatabase } from './db.js';

dotenv.config();

/**
 * Normalizes ML_SERVICE_URL so Render `fromService` host/hostport values
 * (which omit http:// or https://) never fail fetch() URL parsing.
 */
export const resolveMlBaseUrl = () => {
  const raw = (process.env.ML_SERVICE_URL || process.env.ML_BASE || 'http://localhost:8000').trim();
  if (!raw) return 'http://localhost:8000';

  const cleaned = raw.replace(/\/+$/, '');
  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned;
  }

  const isLocalOrInternal =
    cleaned.startsWith('localhost')
    || cleaned.startsWith('127.')
    || cleaned.includes(':')
    || !cleaned.includes('.');

  return `${isLocalOrInternal ? 'http' : 'https'}://${cleaned}`;
};

export const ML_BASE = resolveMlBaseUrl();

// Default to 0.2 hours (12 minutes) so Render free-tier services stay under the 15-minute idle timeout.
const DEFAULT_INTERVAL_HOURS = 0.2;
const MIN_INTERVAL_MS = 60_000; // 1 minute safety floor

const resolveIntervalMs = () => {
  const rawMinutes = process.env.KEEP_ALIVE_INTERVAL_MINUTES?.trim();
  if (rawMinutes) {
    const minutes = Number(rawMinutes);
    if (Number.isFinite(minutes) && minutes > 0) {
      return Math.max(MIN_INTERVAL_MS, Math.round(minutes * 60 * 1000));
    }
    console.warn(`[KeepAlive] Invalid KEEP_ALIVE_INTERVAL_MINUTES="${rawMinutes}"; using default.`);
  }

  const rawHours = process.env.KEEP_ALIVE_INTERVAL_HOURS?.trim();
  if (rawHours) {
    const hours = Number(rawHours);
    if (Number.isFinite(hours) && hours > 0) {
      return Math.max(MIN_INTERVAL_MS, Math.round(hours * 60 * 60 * 1000));
    }
    console.warn(`[KeepAlive] Invalid KEEP_ALIVE_INTERVAL_HOURS="${rawHours}"; falling back to ${DEFAULT_INTERVAL_HOURS}h.`);
  }

  return Math.round(DEFAULT_INTERVAL_HOURS * 60 * 60 * 1000);
};

const INTERVAL_MS = resolveIntervalMs();
const intervalHours = Number((INTERVAL_MS / (60 * 60 * 1000)).toFixed(4));
const intervalMinutes = Number((INTERVAL_MS / 60_000).toFixed(2));

let schedulerTimer = null;
let startupTimer = null;
let inFlightPing = null;

export const keepAliveState = {
  startedAt: new Date().toISOString(),
  intervalHours,
  intervalMinutes,
  intervalMs: INTERVAL_MS,
  mlServiceUrl: ML_BASE,
  totalPings: 0,
  consecutiveFailures: 0,
  lastPingTime: null,
  lastPingStatus: 'initialized',
  nextPingTime: null,
  lastDiagnostics: null,
};

const resolveSelfUrl = () => {
  const raw = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || process.env.SERVER_URL || '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/\/+$/, '');
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  return `https://${cleaned}`;
};

/**
 * Performs a comprehensive keep-alive ping:
 * 1. Executes a warm-up query on PostgreSQL (`SELECT 1`) and retries DB init if needed
 * 2. Pings the FastAPI ML service `/health` endpoint to keep it awake & verify reachability
 * 3. Pings the public app URL `/health` (e.g. RENDER_EXTERNAL_URL) so Render registers inbound HTTP traffic
 */
export const performHealthPing = async (triggeredBy = 'automated') => {
  if (inFlightPing) {
    return inFlightPing;
  }

  inFlightPing = (async () => {
    const startTime = Date.now();
    const report = {
      triggeredBy,
      timestamp: new Date().toISOString(),
      database: { status: 'unknown', latencyMs: null },
      mlService: { status: 'unknown', latencyMs: null, url: `${ML_BASE}/health` },
      selfPing: { status: 'skipped', latencyMs: null, url: null },
    };

    // 1. Touch Database (and lazily recover schema/readiness if startup DB failed)
    if (dbState.configured && !dbState.ready) {
      await initDatabase({ retries: 1, baseDelayMs: 1000 });
    }
    const dbResult = await checkDatabaseHealth();
    report.database = dbResult;

    // 2. Touch ML Service lightweight /health endpoint (generous timeout for free-tier cold starts)
    try {
      const mlStart = Date.now();
      const mlRes = await fetch(`${ML_BASE}/health`, {
        headers: { 'X-Keep-Alive': '1' },
        signal: AbortSignal.timeout(45_000),
      });
      report.mlService.latencyMs = Date.now() - mlStart;
      if (mlRes.ok) {
        const mlData = await mlRes.json().catch(() => ({}));
        report.mlService.status = 'connected';
        if (typeof mlData.model_loaded === 'boolean') {
          report.mlService.modelLoaded = mlData.model_loaded;
        }
        if (typeof mlData.uptime_seconds === 'number') {
          report.mlService.uptimeSeconds = mlData.uptime_seconds;
        }
      } else {
        report.mlService.status = `http_${mlRes.status}`;
      }
    } catch (err) {
      report.mlService.status = 'unreachable';
      report.mlService.error = err.message;
    }

    // 3. Ping external app URL if set (Render / Railway / Koyeb keep-alive)
    const appUrl = resolveSelfUrl();
    if (appUrl && triggeredBy !== 'self') {
      try {
        const selfStart = Date.now();
        const target = `${appUrl}/health`;
        report.selfPing.url = target;
        const selfRes = await fetch(target, {
          headers: { 'X-Keep-Alive': '1' },
          signal: AbortSignal.timeout(15_000),
        });
        report.selfPing.status = selfRes.ok ? 'ok' : `http_${selfRes.status}`;
        report.selfPing.latencyMs = Date.now() - selfStart;
      } catch (err) {
        report.selfPing.status = 'failed';
        report.selfPing.error = err.message;
      }
    }

    // Update State
    const healthy = report.database.status === 'connected' && report.mlService.status === 'connected';
    keepAliveState.totalPings += 1;
    keepAliveState.consecutiveFailures = healthy ? 0 : keepAliveState.consecutiveFailures + 1;
    keepAliveState.lastPingTime = new Date().toISOString();
    keepAliveState.nextPingTime = new Date(Date.now() + INTERVAL_MS).toISOString();
    keepAliveState.lastDiagnostics = report;
    keepAliveState.lastPingStatus = healthy ? 'healthy' : 'degraded';

    console.log(
      `[KeepAlive] Heartbeat #${keepAliveState.totalPings} (${triggeredBy}) completed in ${Date.now() - startTime}ms (${keepAliveState.lastPingStatus}; db=${report.database.status}, ml=${report.mlService.status}, self=${report.selfPing.status}). Next run: ${keepAliveState.nextPingTime}`,
    );

    return report;
  })().finally(() => {
    inFlightPing = null;
  });

  return inFlightPing;
};

/**
 * Starts the automated recurring keep-alive scheduler.
 */
export const startKeepAliveScheduler = () => {
  if (schedulerTimer) {
    return schedulerTimer;
  }

  const runSafePing = (triggeredBy) => {
    performHealthPing(triggeredBy).catch((err) => {
      console.error('[KeepAlive] Automated ping failed:', err.message);
    });
  };

  console.log(
    `[KeepAlive] Automated background keep-alive active: pinging every ${intervalMinutes} minutes (${intervalHours}h) -> ML=${ML_BASE}, self=${resolveSelfUrl() || 'local'}`,
  );

  // Brief delay on boot so HTTP listener is ready before self-ping hits RENDER_EXTERNAL_URL/health
  keepAliveState.nextPingTime = new Date(Date.now() + 5000).toISOString();
  startupTimer = setTimeout(() => {
    startupTimer = null;
    runSafePing('startup');
  }, 5000);
  if (startupTimer.unref) {
    startupTimer.unref();
  }

  schedulerTimer = setInterval(() => {
    runSafePing('automated');
  }, INTERVAL_MS);

  if (schedulerTimer.unref) {
    schedulerTimer.unref();
  }

  return schedulerTimer;
};

export const stopKeepAliveScheduler = () => {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
};
