import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/** 20261141: anon must not execute the 3 advisor-flagged functions. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("advisor anon revoke (20261141)", () => {
  let sql: postgres.Sql;
  beforeAll(() => {
    const isLocal = /localhost|127\.0\.0\.1/.test(TEST_DATABASE_URL as string);
    sql = postgres(TEST_DATABASE_URL as string, {
      max: 1, prepare: false, ssl: isLocal ? false : "require", connect_timeout: 20,
    });
  });
  afterAll(async () => { await sql?.end({ timeout: 5 }); });

  const canExec = async (role: string, fn: string) => {
    const [row] = await sql`select has_function_privilege(${role}, ${"public." + fn}, 'EXECUTE') as ok`;
    return row.ok as boolean;
  };

  it("anon cannot execute any of the three", async () => {
    for (const fn of ["check_auth_user_email_domain()", "current_caller_id()", "health_check()"]) {
      expect(await canExec("anon", fn), fn).toBe(false);
    }
  });
  it("authenticated keeps current_caller_id only", async () => {
    expect(await canExec("authenticated", "current_caller_id()")).toBe(true);
    expect(await canExec("authenticated", "check_auth_user_email_domain()")).toBe(false);
    expect(await canExec("authenticated", "health_check()")).toBe(false);
  });
  it("service_role keeps all three (keep-alive + trigger path)", async () => {
    for (const fn of ["check_auth_user_email_domain()", "current_caller_id()", "health_check()"]) {
      expect(await canExec("service_role", fn), fn).toBe(true);
    }
  });
});
