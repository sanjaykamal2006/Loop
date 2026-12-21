import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261132_reports_whitelist.sql:
 *   - new rider/driver reports always start unresolved (client-supplied
 *     resolved_at/resolution stripped)
 *   - driver-report cap is 3/24h (4th report rejected), so one account
 *     hides at most 3 listings a day
 *   - admin RPCs are service-role only: authenticated cannot resolve,
 *     moderate or purge; service path resolves rider reports, restores
 *     (unhide + resolve siblings), keep_hidden and removes drivers
 *   - purge_old_reports: resolved >90d and unresolved >180d deleted,
 *     recent rows kept, purging never unhides a listing
 * (Whitelist ban/login enforcement is app-side: tests/syncWhitelist.test.ts
 * and tests/api/adminReportsWhitelist.test.ts.)
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("reports queue + retention (20261132)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;
  const uid = (n: number) =>
    `d3210000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  beforeAll(() => {
    const isLocal = /localhost|127\.0\.0\.1/.test(TEST_DATABASE_URL as string);
    sql = postgres(TEST_DATABASE_URL as string, {
      max: 1,
      prepare: false,
      ssl: isLocal ? false : "require",
      connect_timeout: 20,
    });
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
  });

  it("resolution state, 3/day driver cap, admin RPCs, purge", async () => {
    await sql
      .begin(async (tx) => {
        const expectReject = async (
          probe: (sp: postgres.TransactionSql) => Promise<unknown>,
          pattern: RegExp
        ) => {
          let message = "";
          await tx
            .savepoint(async (sp) => {
              try {
                await probe(sp);
              } catch (err) {
                message = (err as Error).message;
                throw err;
              }
            })
            .catch(() => {});
          expect(message).toMatch(pattern);
        };
        const makeUser = async (n: number) => {
          const id = uid(n);
          await tx`
            INSERT INTO auth.users (id, email)
            VALUES (${id}, ${"reports_user" + n + "@vitapstudent.ac.in"})
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"Reports User " + n}, 'male')
          `;
          return id;
        };
        const impersonate = async (id: string) => {
          await tx`SELECT set_config('request.jwt.claim.sub', ${id}, true)`;
          await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
          await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${id}::text, 'role', 'authenticated')::text, true)`;
          await tx`SET LOCAL ROLE authenticated`;
        };
        const clearAuth = async () => {
          await tx`RESET ROLE`;
          await tx`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true)`;
          await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'service_role')::text, true)`;
        };

        const reporter = await makeUser(1);
        const reported = await makeUser(2);
        const adder = await makeUser(3);
        const reporter2 = await makeUser(4);

        // Direct client inserts are revoked (20261134): reports go
        // through submit_report with co-rider eligibility.
        await impersonate(reporter);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.user_reports (reporter_id, reported_id, category)
            VALUES (${reporter}, ${reported}, 'unsafe')
          `,
          /permission denied/i
        );
        await clearAuth();
        // Service insert: supplied resolution is stripped by trigger.
        const [riderReport] = await tx<
          { id: string; resolved_at: Date | null; resolution: string | null }[]
        >`
          INSERT INTO public.user_reports
            (reporter_id, reported_id, category, resolved_at, resolution)
          VALUES (${reporter}, ${reported}, 'unsafe', now(), 'dismissed')
          RETURNING id, resolved_at, resolution
        `;
        expect(riderReport.resolved_at).toBeNull();
        expect(riderReport.resolution).toBeNull();
        await impersonate(reporter);

        // Authenticated cannot use the admin RPCs or purge.
        await expectReject(
          (sp) =>
            sp`SELECT public.admin_resolve_user_report(${riderReport.id}, 'dismissed')`,
          /permission denied/
        );
        await expectReject(
          (sp) => sp`SELECT public.purge_old_reports()`,
          /permission denied/
        );
        await clearAuth();

        // Service path resolves exactly once.
        const [resolved] = await tx<{ ok: boolean }[]>`
          SELECT public.admin_resolve_user_report(${riderReport.id}, 'actioned') AS ok
        `;
        expect(resolved.ok).toBe(true);
        const [again] = await tx<{ ok: boolean }[]>`
          SELECT public.admin_resolve_user_report(${riderReport.id}, 'dismissed') AS ok
        `;
        expect(again.ok).toBe(false);

        // Drivers + cap: reporter hides 3, the 4th report is rejected.
        const driverIds: string[] = [];
        await impersonate(adder);
        for (let i = 0; i < 4; i++) {
          const [added] = await tx<{ id: string }[]>`
            SELECT * FROM public.add_shared_trusted_driver(
              ${"Driver " + i}, 'auto', ${"98765010" + String(10 + i)})
          `;
          driverIds.push(added.id);
        }
        await impersonate(reporter);
        for (let i = 0; i < 3; i++) {
          await tx`
            INSERT INTO public.shared_driver_reports
              (driver_id, reporter_id, reason, resolved_at, resolution)
            VALUES (${driverIds[i]}, ${reporter}, 'bad', now(), 'dismissed')
          `;
        }
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_reports (driver_id, reporter_id)
            VALUES (${driverIds[3]}, ${reporter})
          `,
          /Too many driver reports/
        );
        await clearAuth();
        const hidden = await tx<{ id: string; is_hidden: boolean }[]>`
          SELECT id, is_hidden FROM public.shared_trusted_drivers
          WHERE id = ANY(${driverIds}) ORDER BY phone_number
        `;
        expect(hidden.map((d) => d.is_hidden)).toEqual([true, true, true, false]);
        const openReports = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.shared_driver_reports
          WHERE reporter_id = ${reporter} AND resolved_at IS NULL
        `;
        expect(openReports[0].n).toBe(3);

        // Second reporter on driver 0, then restore resolves both.
        await impersonate(reporter2);
        await tx`
          INSERT INTO public.shared_driver_reports (driver_id, reporter_id)
          VALUES (${driverIds[0]}, ${reporter2})
        `;
        await expectReject(
          (sp) =>
            sp`SELECT public.admin_moderate_driver(${driverIds[0]}, 'restore')`,
          /permission denied/
        );
        await clearAuth();
        const [restored] = await tx<{ result: { reports_resolved: number } }[]>`
          SELECT public.admin_moderate_driver(${driverIds[0]}, 'restore') AS result
        `;
        expect(restored.result.reports_resolved).toBe(2);
        const [d0] = await tx<{ is_hidden: boolean }[]>`
          SELECT is_hidden FROM public.shared_trusted_drivers WHERE id = ${driverIds[0]}
        `;
        expect(d0.is_hidden).toBe(false);

        // keep_hidden resolves the report, listing stays hidden.
        await tx`SELECT public.admin_moderate_driver(${driverIds[1]}, 'keep_hidden')`;
        const [d1] = await tx<{ is_hidden: boolean }[]>`
          SELECT is_hidden FROM public.shared_trusted_drivers WHERE id = ${driverIds[1]}
        `;
        expect(d1.is_hidden).toBe(true);

        // remove deletes the listing; its report resolves detached.
        await tx`SELECT public.admin_moderate_driver(${driverIds[2]}, 'remove')`;
        const d2 = await tx`
          SELECT id FROM public.shared_trusted_drivers WHERE id = ${driverIds[2]}
        `;
        expect(d2.length).toBe(0);
        const detached = await tx<
          { driver_id: string | null; resolution: string }[]
        >`
          SELECT driver_id, resolution FROM public.shared_driver_reports
          WHERE reporter_id = ${reporter} AND resolution = 'removed'
        `;
        expect(detached).toEqual([{ driver_id: null, resolution: "removed" }]);

        // Purge: resolved 91d ago and unresolved 181d ago go; recent
        // resolved/unresolved stay; hidden listing is not unhidden.
        await tx`
          UPDATE public.user_reports
          SET resolved_at = now() - interval '91 days'
          WHERE id = ${riderReport.id}
        `;
        const [oldOpen] = await tx<{ id: string }[]>`
          INSERT INTO public.user_reports (reporter_id, reported_id, category)
          VALUES (${reporter2}, ${reported}, 'spam_scam') RETURNING id
        `;
        await tx`
          UPDATE public.user_reports
          SET created_at = now() - interval '181 days'
          WHERE id = ${oldOpen.id}
        `;
        const [recentOpen] = await tx<{ id: string }[]>`
          INSERT INTO public.user_reports (reporter_id, reported_id, category)
          VALUES (${adder}, ${reported}, 'other') RETURNING id
        `;
        const [purge] = await tx<
          { result: { user_reports_deleted: number } }[]
        >`SELECT public.purge_old_reports() AS result`;
        expect(purge.result.user_reports_deleted).toBeGreaterThanOrEqual(2);
        const remaining = await tx<{ id: string }[]>`
          SELECT id FROM public.user_reports
          WHERE id IN (${riderReport.id}, ${oldOpen.id}, ${recentOpen.id})
        `;
        expect(remaining.map((r) => r.id)).toEqual([recentOpen.id]);
        const [d1After] = await tx<{ is_hidden: boolean }[]>`
          SELECT is_hidden FROM public.shared_trusted_drivers WHERE id = ${driverIds[1]}
        `;
        expect(d1After.is_hidden).toBe(true);

        throw new Error("rollback");
      })
      .catch((e) => {
        if ((e as Error).message !== "rollback") throw e;
      });
  }, DB_TIMEOUT_MS);
});
