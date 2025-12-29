import pg from 'pg';
import type { Logger } from 'pino';
import { config } from '../../config/index.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function getDbPool(logger?: Logger): pg.Pool {
  if (pool) {
    return pool;
  }

  pool = new Pool({
    connectionString: config.db.url,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  pool.on('error', (err) => {
    logger?.error({ error: err.message }, 'Database pool error');
  });

  return pool;
}

export async function closeDbPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}


