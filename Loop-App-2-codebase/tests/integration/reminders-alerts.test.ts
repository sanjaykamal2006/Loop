import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261128 (departure reminders + private
 * route alerts):
 *
 *   - route_alerts is owner-only: another student cannot SELECT,
 *     DELETE, or INSERT-as someone else's alert (not a public board).
 *   - Cap: at most 5 active alerts per student, DB-enforced even on
 *     direct table insert; expired alerts do not count.
 *   - Date bounds: past dates and >60 days ahead are rejected;
 *     identical route+date duplicates are rejected.
 *   - departure_reminder_log / route_alert_notifications are
 *     service-role-only (no client SELECT/INSERT) and their PKs make
 *     duplicate claims impossible (dedupe).
 *   - purge_reminder_data() reaps expired alerts and old log rows,
 *     keeps active ones, and is not executable by clients.
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("reminders + route alerts DB (20261128)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d2810000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  it("route alerts: owner-only RLS, cap, date bounds, duplicates", async () => {
    await sql.begin(async (tx) => {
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
          VALUES (${id}, ${"r28_user" + n + "@vitapstudent.ac.in"})
        `;
        await tx`
          INSERT INTO public.profiles (id, display_name, gender)
          VALUES (${id}, ${"R28 User " + n}, 'female')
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

      const owner = await makeUser(1);
      const other = await makeUser(2);
      const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

      // Owner creates an alert (direct table insert, as the client does).
      await impersonate(owner);
      const [alert] = await tx<{ id: string }[]>`
        INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
        VALUES (${owner}, 'VIT-AP Campus', 'Station', ${tx.unsafe(today)} + 3)
        RETURNING id
      `;
      expect(alert.id).toBeDefined();

      // Duplicate route+date (different casing/spacing) is rejected.
      await expectReject(
        (sp) => sp`
          INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
          VALUES (${owner}, 'vit-ap  campus', 'STATION', ${tx.unsafe(today)} + 3)
        `,
        /duplicate key|unique/i
      );

      // Past date and >60 days ahead are rejected by the guard.
      await expectReject(
        (sp) => sp`
          INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
          VALUES (${owner}, 'VIT-AP Campus', 'Airport', ${tx.unsafe(today)} - 1)
        `,
        /cannot be in the past/i
      );
      await expectReject(
        (sp) => sp`
          INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
          VALUES (${owner}, 'VIT-AP Campus', 'Airport', ${tx.unsafe(today)} + 61)
        `,
        /at most 60 days/i
      );

      // Fill to the cap of 5 active, then the 6th is rejected.
      for (let i = 0; i < 4; i++) {
        await tx`
          INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
          VALUES (${owner}, 'VIT-AP Campus', ${"Place " + i}, ${tx.unsafe(today)} + 4)
        `;
      }
      await expectReject(
        (sp) => sp`
          INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
          VALUES (${owner}, 'VIT-AP Campus', 'One Too Many', ${tx.unsafe(today)} + 5)
        `,
        /at most 5 active route alerts/i
      );

      // Owner sees exactly their 5; deleting one frees a slot.
      const mine = await tx`SELECT id FROM public.route_alerts`;
      expect(mine.length).toBe(5);
      const deleted = await tx`
        DELETE FROM public.route_alerts WHERE id = ${alert.id} RETURNING id
      `;
      expect(deleted.length).toBe(1);
      await tx`
        INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
        VALUES (${owner}, 'VIT-AP Campus', 'One Too Many', ${tx.unsafe(today)} + 5)
      `;

      // Another student: sees nothing, cannot delete owner's, cannot
      // insert an alert in the owner's name.
      await impersonate(other);
      const visible = await tx`SELECT id FROM public.route_alerts`;
      expect(visible.length).toBe(0);
      const otherDeleted = await tx`
        DELETE FROM public.route_alerts WHERE user_id = ${owner} RETURNING id
      `;
      expect(otherDeleted.length).toBe(0);
      await expectReject(
        (sp) => sp`
          INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
          VALUES (${owner}, 'VIT-AP Campus', 'Forged', ${tx.unsafe(today)} + 6)
        `,
        /row-level security/i
      );

      await clearAuth();
      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if ((err as Error).message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);

  it("dedupe logs are service-role-only and PK-deduped; purge reaps expired", async () => {
    await sql.begin(async (tx) => {
      const makeUser = async (n: number) => {
        const id = uid(n);
        await tx`
          INSERT INTO auth.users (id, email)
          VALUES (${id}, ${"r28_log" + n + "@vitapstudent.ac.in"})
        `;
        await tx`
          INSERT INTO public.profiles (id, display_name, gender)
          VALUES (${id}, ${"R28 Log " + n}, 'male')
        `;
        return id;
      };

      const host = await makeUser(11);
      const rider = await makeUser(12);

      const [loop] = await tx<{ id: string }[]>`
        INSERT INTO public.loops
          (creator_id, destination, participants_limit, status, departure_time, expires_at)
        VALUES (${host}, 'Station', 10, 'open',
                now() + interval '2 days',
                now() + interval '2 days' + interval '5 hours')
        RETURNING id
      `;

      // Claim once; the same (loop, user, kind) cannot be claimed twice.
      await tx`
        INSERT INTO public.departure_reminder_log (loop_id, user_id, kind)
        VALUES (${loop.id}, ${rider}, '60m')
      `;
      let dupMessage = "";
      await tx
        .savepoint(async (sp) => {
          try {
            await sp`
              INSERT INTO public.departure_reminder_log (loop_id, user_id, kind)
              VALUES (${loop.id}, ${rider}, '60m')
            `;
          } catch (err) {
            dupMessage = (err as Error).message;
            throw err;
          }
        })
        .catch(() => {});
      expect(dupMessage).toMatch(/duplicate key|unique/i);

      // Clients have no access to either log table at all.
      const privileges = await tx<
        { auth_select: boolean; auth_insert: boolean; anon_select: boolean }[]
      >`
        SELECT
          has_table_privilege('authenticated', 'public.departure_reminder_log', 'SELECT') AS auth_select,
          has_table_privilege('authenticated', 'public.route_alert_notifications', 'INSERT') AS auth_insert,
          has_table_privilege('anon', 'public.route_alerts', 'SELECT') AS anon_select
      `;
      expect(privileges[0]).toEqual({
        auth_select: false,
        auth_insert: false,
        anon_select: false,
      });

      // purge_reminder_data is not client-executable.
      const fnPriv = await tx<{ auth_fn: boolean; service_fn: boolean }[]>`
        SELECT
          has_function_privilege('authenticated', 'public.purge_reminder_data()', 'EXECUTE') AS auth_fn,
          has_function_privilege('service_role', 'public.purge_reminder_data()', 'EXECUTE') AS service_fn
      `;
      expect(fnPriv[0]).toEqual({ auth_fn: false, service_fn: true });

      // Expired alert (seeded as service role, bypassing the guard's
      // past-date check by backdating after insert) is reaped; the
      // active one and the fresh log row survive.
      const [expired] = await tx<{ id: string }[]>`
        INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
        VALUES (${rider}, 'VIT-AP Campus', 'Airport',
                (now() AT TIME ZONE 'Asia/Kolkata')::date + 1)
        RETURNING id
      `;
      const [active] = await tx<{ id: string }[]>`
        INSERT INTO public.route_alerts (user_id, from_location, to_location, travel_date)
        VALUES (${rider}, 'VIT-AP Campus', 'Station',
                (now() AT TIME ZONE 'Asia/Kolkata')::date + 2)
        RETURNING id
      `;
      await tx`
        UPDATE public.route_alerts
        SET travel_date = (now() AT TIME ZONE 'Asia/Kolkata')::date - 1
        WHERE id = ${expired.id}
      `;
      // Old log row (>30d) reaped, fresh one kept.
      await tx`
        INSERT INTO public.departure_reminder_log (loop_id, user_id, kind, sent_at)
        VALUES (${loop.id}, ${rider}, '15m', now() - interval '31 days')
      `;

      await tx`SELECT public.purge_reminder_data()`;

      const remainingAlerts = await tx<{ id: string }[]>`
        SELECT id FROM public.route_alerts WHERE user_id = ${rider}
      `;
      expect(remainingAlerts.map((r) => r.id)).toEqual([active.id]);
      const remainingLogs = await tx<{ kind: string }[]>`
        SELECT kind FROM public.departure_reminder_log WHERE loop_id = ${loop.id}
      `;
      expect(remainingLogs.map((r) => r.kind)).toEqual(["60m"]);

      throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
    }).catch((err) => {
      if ((err as Error).message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
    });
  }, DB_TIMEOUT_MS);
});
