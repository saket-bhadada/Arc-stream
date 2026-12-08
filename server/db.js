import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import pg from 'pg';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const candidateSchemaPaths = [
  process.env.SCHEMA_PATH,
  path.join(__dirname, '../database/database_schema.sql'),
  path.join(__dirname, 'database/database_schema.sql'),
].filter(Boolean);
const schemaPath = candidateSchemaPaths.find((p) => fs.existsSync(p)) || null;

export const dbState = {
  configured: false,
  ready: false,
  schemaVerified: false,
  status: 'initializing',
  latencyMs: null,
  lastCheckedAt: null,
  lastError: null,
};

const buildPoolConfig = () => {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  let poolConfig = null;

  if (databaseUrl) {
    // Normalize postgres:// to postgresql:// if provided
    const normalizedUrl = databaseUrl.startsWith('postgres://')
      ? databaseUrl.replace(/^postgres:\/\//, 'postgresql://')
      : databaseUrl;

    const isLocal = normalizedUrl.includes('localhost') || normalizedUrl.includes('127.0.0.1') || normalizedUrl.includes('@db:');
    const needsSsl = process.env.DB_SSL === 'true' || (process.env.NODE_ENV === 'production' && !isLocal);
    const connectionUrl = new URL(normalizedUrl);
    connectionUrl.searchParams.delete('sslmode');
    connectionUrl.searchParams.delete('ssl');

    poolConfig = {
      connectionString: connectionUrl.toString(),
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    };
  } else {
    const databaseName = process.env.DB_DATABASE || process.env.DB_NAME;
    const required = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD'];
    const missing = required.filter((key) => !process.env[key]);
    if (!databaseName) missing.push('DB_DATABASE or DB_NAME');
    if (missing.length) {
      throw new Error(`[DB] Missing environment variables: ${missing.join(', ')}`);
    }

    const isLocal = ['localhost', '127.0.0.1', 'db'].includes(process.env.DB_HOST);
    const needsSsl = process.env.DB_SSL === 'true' || (process.env.NODE_ENV === 'production' && !isLocal);

    poolConfig = {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      database: databaseName,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    };
  }

  poolConfig.max = Number.parseInt(process.env.DB_MAX_CONNECTIONS, 10) || 10;
  poolConfig.idleTimeoutMillis = Number.parseInt(process.env.DB_IDLE_TIMEOUT_MS, 10) || 30_000;
  poolConfig.connectionTimeoutMillis = Number.parseInt(process.env.DB_CONNECTION_TIMEOUT_MS, 10) || 15_000;
  poolConfig.keepAlive = true;
  poolConfig.keepAliveInitialDelayMillis = 10_000;

  return poolConfig;
};

let pool;
try {
  const poolConfig = buildPoolConfig();
  pool = new pg.Pool(poolConfig);
  dbState.configured = true;
  dbState.status = 'connecting';

  pool.on('error', (error) => {
    dbState.ready = false;
    dbState.status = 'error';
    dbState.lastError = error.message;
    dbState.lastCheckedAt = new Date().toISOString();
    console.error('[DB] Unexpected pool error:', error.message);
  });
} catch (configError) {
  dbState.configured = false;
  dbState.ready = false;
  dbState.status = 'unconfigured';
  dbState.lastError = configError.message;
  console.error('[DB] Configuration error (server will stay online in degraded mode):', configError.message);

  pool = {
    query: async () => {
      throw new Error(configError.message);
    },
    connect: async () => {
      throw new Error(configError.message);
    },
    end: async () => {},
    on: () => {},
  };
}

export const checkDatabaseHealth = async () => {
  if (!dbState.configured) {
    dbState.lastCheckedAt = new Date().toISOString();
    return {
      status: 'unconfigured',
      latencyMs: null,
      error: dbState.lastError,
    };
  }

  const startedAt = Date.now();
  try {
    await pool.query('SELECT 1');
    const latencyMs = Date.now() - startedAt;
    dbState.ready = true;
    dbState.status = 'connected';
    dbState.latencyMs = latencyMs;
    dbState.lastError = null;
    dbState.lastCheckedAt = new Date().toISOString();
    return { status: 'connected', latencyMs };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    dbState.ready = false;
    dbState.status = 'error';
    dbState.latencyMs = latencyMs;
    dbState.lastError = error.message;
    dbState.lastCheckedAt = new Date().toISOString();
    return { status: 'error', latencyMs, error: error.message };
  }
};

let initPromise = null;

export const initDatabase = async ({ retries = 5, baseDelayMs = 2000 } = {}) => {
  if (!dbState.configured) {
    return false;
  }
  if (dbState.ready && dbState.schemaVerified) {
    return true;
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      let client;
      const startedAt = Date.now();
      try {
        console.log(`[DB] Attempting to connect (attempt ${attempt}/${retries})...`);
        client = await pool.connect();
        await client.query('SELECT 1');
        dbState.ready = true;
        dbState.status = 'connected';
        dbState.latencyMs = Date.now() - startedAt;
        dbState.lastError = null;
        dbState.lastCheckedAt = new Date().toISOString();
        console.log('[DB] Successfully connected.');

        if (process.env.SKIP_SCHEMA_SYNC === 'true') {
          console.log('[DB] SKIP_SCHEMA_SYNC=true; skipping schema check.');
          dbState.schemaVerified = true;
        } else if (!schemaPath) {
          console.warn('[DB] database_schema.sql not found in container; skipping schema sync.');
          dbState.schemaVerified = false;
        } else {
          try {
            console.log('[DB] Checking schema...');
            await client.query(fs.readFileSync(schemaPath, 'utf8'));
            dbState.schemaVerified = true;
            console.log('[DB] Schema verified successfully.');
          } catch (schemaError) {
            dbState.schemaVerified = false;
            console.warn(
              '[DB] Non-fatal schema verification warning (continuing with existing schema):',
              schemaError.message,
            );
          }
        }
        return true;
      } catch (error) {
        dbState.ready = false;
        dbState.status = 'error';
        dbState.lastError = error.message;
        dbState.lastCheckedAt = new Date().toISOString();
        console.error(`[DB] Connection attempt ${attempt}/${retries} failed:`, error.message);
        if (attempt < retries) {
          const delayMs = Math.min(30_000, baseDelayMs * (2 ** (attempt - 1)));
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      } finally {
        if (client) client.release();
      }
    }

    console.warn('[DB] Database unavailable after startup retries; server remains online and will retry on requests/keep-alive.');
    return false;
  })().finally(() => {
    initPromise = null;
  });

  return initPromise;
};

// Retained for backwards compatibility; never rejects so importing db.js cannot crash startup.
export const databaseReady = Promise.resolve();

export default pool;
