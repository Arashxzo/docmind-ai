import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { EnvironmentConfigurationError, getDatabaseConfig } from '@/lib/config/env';
import * as schema from './schema';

export type DocMindDb = NodePgDatabase<typeof schema>;

interface DbSingleton {
  pool: Pool;
  db: DocMindDb;
  connectionString: string;
}

const globalForDb = globalThis as unknown as {
  __docmindDbSingleton?: DbSingleton;
};

export function isDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    getDatabaseConfig(env);
    return true;
  } catch (err) {
    if (err instanceof EnvironmentConfigurationError) {
      return false;
    }
    return false;
  }
}

export function getPgPool(): Pool {
  const { databaseUrl } = getDatabaseConfig();

  const existing = globalForDb.__docmindDbSingleton;
  if (existing && existing.connectionString === databaseUrl) {
    return existing.pool;
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const db = drizzle(pool, { schema });
  globalForDb.__docmindDbSingleton = {
    pool,
    db,
    connectionString: databaseUrl,
  };

  return pool;
}

export function getDb(): DocMindDb {
  getPgPool();
  return globalForDb.__docmindDbSingleton!.db;
}

export async function closeDbPool(): Promise<void> {
  const existing = globalForDb.__docmindDbSingleton;
  if (existing) {
    await existing.pool.end();
    globalForDb.__docmindDbSingleton = undefined;
  }
}
