import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers.js';

/**
 * Supabase serves every public table through its Data API, reachable with the
 * project's publishable key. Row-level security with no policies makes that
 * API see nothing, while the server, which owns the tables, is unaffected.
 */
/** Runs raw SQL and returns its rows. */
async function query<T>(app: TestApp, statement: ReturnType<typeof sql>): Promise<T[]> {
  const result: unknown = await app.db.execute(statement);
  return (result as { rows: T[] }).rows;
}

describe('database access from outside the server', () => {
  let app: TestApp;
  beforeEach(async () => {
    app = await createTestApp();
  });
  afterEach(() => app.close());

  it('has row-level security on every table, including any added later', async () => {
    const rows = await query<{ table: string }>(
      app,
      sql`
      select c.relname as "table"
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
    `,
    );
    expect(rows.map((r) => r.table)).toEqual([]);
  });

  it('shows a role like the Data API none of the rows, while the server still works', async () => {
    await app.onboardedUser('Sam', ['basketball']);
    // Stand-in for Supabase's "anon" role: allowed to select, owns nothing.
    await app.db.execute(sql`create role api_reader`);
    await app.db.execute(sql`grant usage on schema public to api_reader`);
    await app.db.execute(sql`grant select on all tables in schema public to api_reader`);

    await app.db.execute(sql`set role api_reader`);
    const seen = await query<{ n: number }>(app, sql`select count(*)::int as n from users`);
    await app.db.execute(sql`reset role`);

    expect(seen[0]!.n).toBe(0);
    expect(await app.deps.store.users.findByPhone('+15125550001')).not.toBeNull();
  });
});
