/**
 * Database connections.
 *
 * Two drivers sit behind one type:
 *  - postgres-js, for a real Postgres (Supabase) in production.
 *  - PGlite, a Postgres compiled to run inside the Node process, for tests,
 *    the simulator and local development with zero setup.
 *
 * Both speak real Postgres SQL and run the same migrations, so what passes
 * locally behaves the same against Supabase.
 */
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import { migrate as migratePostgres } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema.js';

/** The driver-independent database handle the store is written against. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  /** Applies any migrations in ./drizzle that have not run yet. */
  migrate(): Promise<void>;
  close(): Promise<void>;
}

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../drizzle', import.meta.url));

/** Connects to a real Postgres, e.g. the Supabase connection string. */
export function connectPostgres(url: string): DbHandle {
  // `prepare: false` is required by Supabase's transaction-mode connection pooler.
  // Postgres notices ("schema already exists, skipping" on every migrate) are
  // routine and would otherwise be printed raw into the logs.
  const client = postgres(url, { prepare: false, onnotice: () => {} });
  const db = drizzlePostgres(client, { schema });
  return {
    db,
    migrate: () => migratePostgres(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    close: () => client.end(),
  };
}

/**
 * Starts an in-process Postgres.
 * @param dataDir Where to persist data. Omit for a throwaway in-memory database.
 */
export function connectPglite(dataDir?: string): DbHandle {
  const client = new PGlite(dataDir);
  const db = drizzlePglite(client, { schema });
  return {
    db,
    migrate: () => migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    close: () => client.close(),
  };
}
