import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * 20261140: account deletion must not delete storage.objects in SQL.
 * Supabase storage.protect_delete() blocks it (42501), which rolled back
 * every in-app account deletion in production. Avatar removal is the
 * Storage API's job (account-delete route, service role).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("delete avatar trigger (20261140)", () => {
  let sql: postgres.Sql;
  beforeAll(() => {
    const isLocal = /localhost|127\.0\.0\.1/.test(TEST_DATABASE_URL as string);
    sql = postgres(TEST_DATABASE_URL as string, {
      max: 1, prepare: false, ssl: isLocal ? false : "require", connect_timeout: 20,
    });
  });
  afterAll(async () => { await sql?.end({ timeout: 5 }); });

  it("avatar trigger and function are gone", async () => {
    const [trg] = await sql`select count(*)::int as n from pg_trigger where tgname = 'trg_delete_user_avatars'`;
    expect(trg.n).toBe(0);
    const [fn] = await sql`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'delete_user_avatars'`;
    expect(fn.n).toBe(0);
  });

  it("tools_delete_user_assets scrubs messages, never touches storage", async () => {
    const [row] = await sql`select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'tools_delete_user_assets'`;
    expect(row.def).not.toMatch(/storage\.objects/i);
    expect(row.def).toMatch(/Message removed: account deleted/);
  });

  it("no public function deletes from storage.objects", async () => {
    const rows = await sql`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and pg_get_functiondef(p.oid) ~* 'delete\\s+from\\s+storage\\.objects'`;
    expect(rows.map((r) => r.proname)).toEqual([]);
  });
});
