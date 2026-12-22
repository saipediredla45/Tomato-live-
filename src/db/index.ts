import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

const TRANSIENT_PG_CODES = new Set(['57P01', '57P02', '57P03', '08000', '08003', '08006']);

export function isTransientConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; message?: unknown; cause?: unknown };
  if (typeof err.code === 'string') {
    if (
      TRANSIENT_PG_CODES.has(err.code) ||
      err.code === 'ECONNRESET' ||
      err.code === 'ETIMEDOUT' ||
      err.code === 'EPIPE'
    ) {
      return true;
    }
  }
  if (typeof err.message === 'string') {
    const msg = err.message.toLowerCase();
    if (
      msg.includes('connection terminated unexpectedly') ||
      msg.includes('connection reset') ||
      msg.includes('socket hang up') ||
      msg.includes('client has encountered a connection error')
    ) {
      return true;
    }
  }
  if (err.cause && err.cause !== error) {
    return isTransientConnectionError(err.cause);
  }
  return false;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      min: 0,
      max: 15,
      idleTimeoutMillis: 15_000,
      maxLifetimeSeconds: 180,
      allowExitOnIdle: true,
      connectionTimeoutMillis: 15_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 5_000,
    });

    global._postgresPool.on('error', (err) => {
      // pg.Pool automatically removes broken idle clients and reconnects on the next query.
      if (isTransientConnectionError(err)) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`SQL pool idle client warning: ${message}`);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
