import cookieParser from 'cookie-parser';
import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';

dotenv.config();

import dashboardRoutes from './components/DashboardRoutes.js';
import loginRoutes from './components/loginRoutes.js';
import db, { checkDatabaseHealth, dbState, initDatabase } from './db.js';
import {
  keepAliveState,
  ML_BASE,
  performHealthPing,
  startKeepAliveScheduler,
  stopKeepAliveScheduler,
} from './keepalive.js';

const app = express();
app.set('trust proxy', 1);

const startedAtMs = Date.now();

const frontendEnv = process.env.FRONTEND_URL || 'http://localhost:5173';
const allowedOrigins = new Set();

for (const rawUrl of frontendEnv.split(',')) {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) continue;
  try {
    const parsed = new URL(trimmed);
    allowedOrigins.add(parsed.origin);
    if (parsed.hostname === 'localhost') {
      const loopbackUrl = new URL(trimmed);
      loopbackUrl.hostname = '127.0.0.1';
      allowedOrigins.add(loopbackUrl.origin);
    } else if (parsed.hostname === '127.0.0.1') {
      const localhostUrl = new URL(trimmed);
      localhostUrl.hostname = 'localhost';
      allowedOrigins.add(localhostUrl.origin);
    }
  } catch {
    console.warn(`[Server] Invalid URL in FRONTEND_URL: ${trimmed}`);
  }
}

app.use(cors({
  origin: (origin, callback) => callback(null, Boolean(!origin || allowedOrigins.has(origin))),
  credentials: true,
}));
app.use(express.json());
app.use(cookieParser());

const buildHealthPayload = () => ({
  status: dbState.ready ? 'ok' : 'degraded',
  alive: true,
  service: 'arc-stream-server',
  timestamp: new Date().toISOString(),
  uptime_seconds: Math.floor((Date.now() - startedAtMs) / 1000),
  database: {
    status: dbState.status,
    ready: dbState.ready,
    schema_verified: dbState.schemaVerified,
    latency_ms: dbState.latencyMs,
    last_checked_at: dbState.lastCheckedAt,
  },
  ml_service: {
    url: ML_BASE,
    status: keepAliveState.lastDiagnostics?.mlService?.status || 'unknown',
    latency_ms: keepAliveState.lastDiagnostics?.mlService?.latencyMs ?? null,
  },
  keep_alive: {
    interval_minutes: keepAliveState.intervalMinutes,
    total_pings: keepAliveState.totalPings,
    last_ping_time: keepAliveState.lastPingTime,
    next_ping_time: keepAliveState.nextPingTime,
    last_ping_status: keepAliveState.lastPingStatus,
  },
  vector_dimension: 7,
  seq_window: { min: 5, max: 9 },
});

// Lightweight liveness & keep-alive endpoints (always HTTP 200 while server process is alive
// so Render health checks and external uptime monitors never kill the instance on a transient DB hiccup).
const handleLiveness = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'HEAD') {
    return res.status(200).end();
  }
  return res.status(200).json(buildHealthPayload());
};

// Deep readiness check that actively queries PostgreSQL and the ML service.
const handleDeepHealth = async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const dbHealth = await checkDatabaseHealth();
  let mlHealth = { status: 'unknown', latencyMs: null };
  try {
    const mlStart = Date.now();
    const mlRes = await fetch(`${ML_BASE}/health`, { signal: AbortSignal.timeout(15_000) });
    mlHealth = {
      status: mlRes.ok ? 'connected' : `http_${mlRes.status}`,
      latencyMs: Date.now() - mlStart,
    };
  } catch (error) {
    mlHealth = { status: 'unreachable', latencyMs: null, error: error.message };
  }

  const ok = dbHealth.status === 'connected';
  return res.status(ok ? 200 : 503).json({
    ...buildHealthPayload(),
    status: ok && mlHealth.status === 'connected' ? 'ok' : 'degraded',
    database: {
      status: dbHealth.status,
      ready: dbState.ready,
      latency_ms: dbHealth.latencyMs,
      error: dbHealth.error,
    },
    ml_service: {
      url: ML_BASE,
      status: mlHealth.status,
      latency_ms: mlHealth.latencyMs,
      error: mlHealth.error,
    },
  });
};

// Active keep-alive trigger endpoint: wakes DB + ML service + self on demand.
const handleKeepAlivePing = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const triggeredBy = req.get('X-Keep-Alive') ? 'external-monitor' : 'api';
  const report = await performHealthPing(triggeredBy);
  return res.status(200).json({
    alive: true,
    service: 'arc-stream-server',
    status: keepAliveState.lastPingStatus,
    report,
    keep_alive: {
      interval_minutes: keepAliveState.intervalMinutes,
      total_pings: keepAliveState.totalPings,
      last_ping_time: keepAliveState.lastPingTime,
      next_ping_time: keepAliveState.nextPingTime,
    },
  });
};

app.all('/health', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return handleLiveness(req, res);
  return next();
});
app.all('/api/health', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return handleLiveness(req, res);
  return next();
});
app.get('/health/deep', handleDeepHealth);
app.get('/api/health/deep', handleDeepHealth);
app.get('/health/ping', handleKeepAlivePing);
app.post('/health/ping', handleKeepAlivePing);
app.get('/api/health/ping', handleKeepAlivePing);
app.post('/api/health/ping', handleKeepAlivePing);

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    service: 'arc-stream-server',
    alive: true,
    status: dbState.ready ? 'ok' : 'degraded',
    health: '/health',
  });
});

app.use('/', loginRoutes);
app.use('/api/ai', dashboardRoutes);
app.use('/api/dashboard', dashboardRoutes);

app.use((error, _req, res, _next) => {
  console.error('[Server] Unhandled error:', error.message);
  if (res.headersSent) return;
  res.status(500).json({
    error: 'Internal server error',
    detail: process.env.NODE_ENV === 'development' ? error.message : undefined,
  });
});

// Prevent transient unhandled errors from killing the Render instance with exit status 1.
process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled promise rejection:', reason instanceof Error ? reason.stack : reason);
});

process.on('uncaughtException', (error) => {
  console.error('[Server] Uncaught exception:', error?.stack || error);
});

const port = Number(process.env.PORT) || 3000;
const host = '0.0.0.0';

const server = app.listen(port, host, () => {
  console.log(`[Arc-Stream] Server listening on http://${host}:${port}`);
  // Initialize DB asynchronously with retries so Render port binding and /health never fail on boot.
  initDatabase().catch((err) => {
    console.error('[Server] Background DB init error:', err.message);
  });
  startKeepAliveScheduler();
});

server.on('error', (error) => {
  console.error('[Server] HTTP server error:', error.message);
});

let shuttingDown = false;
const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
  stopKeepAliveScheduler();

  const forceTimer = setTimeout(() => {
    console.warn('[Server] Forced shutdown after timeout.');
    process.exit(0);
  }, 10_000);
  if (forceTimer.unref) forceTimer.unref();

  try {
    await new Promise((resolve) => server.close(resolve));
    await db.end();
    console.log('[Server] Shutdown complete.');
    process.exit(0);
  } catch (error) {
    console.error('[Server] Error during shutdown:', error.message);
    process.exit(0);
  }
};

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
