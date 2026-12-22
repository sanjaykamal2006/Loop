import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * FRESH4 lifecycle/waitlist DB regressions (20261137): ended/completed
 * inside the late-cancel window scores like a cancel, a genuinely-run
 * ride does not, terminal rides cannot be rescheduled to reopen
 * chat/roster/report windows, and a female-only waitlist offer cannot
 * be claimed after flipping gender away. All mutations roll back.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("fresh4 lifecycle (20261137)", () => {
  let sql: postgres.Sql;
  const uid = (n: number) =>
    `d4440000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  type Tx = postgres.TransactionSql;
  const rollback = async (fn: (tx: Tx) => Promise<void>) => {
    await sql
      .begin(async (tx) => {
        await fn(tx);
        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((e) => {
        if ((e as Error).message !== "ROLLBACK_FOR_TEST_ISOLATION") throw e;
      });
  };
  const expectReject = async (
    tx: Tx,
    probe: (sp: Tx) => Promise<unknown>,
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
  const makeUser = async (tx: Tx, n: number, gender = "male") => {
    const id = uid(n);
    await tx`INSERT INTO auth.users (id, email) VALUES (${id}, ${`fresh4_user${n}@vitapstudent.ac.in`})`;
    await tx`
      INSERT INTO public.profiles (id, display_name, gender, reg_no, bio)
      VALUES (${id}, ${"Fresh4 User " + n}, ${gender}, ${"24MIC" + String(4000 + n)}, 'hello bio')
    `;
    return id;
  };
  const impersonate = async (tx: Tx, id: string) => {
    await tx`SELECT set_config('request.jwt.claim.sub', ${id}, true)`;
    await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
    await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${id}::text, 'role', 'authenticated')::text, true)`;
    await tx`SET LOCAL ROLE authenticated`;
  };
  const clearAuth = async (tx: Tx) => {
    await tx`RESET ROLE`;
    await tx`SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true)`;
    await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'service_role')::text, true)`;
  };
  const makeLoop = async (
    tx: Tx,
    creator: string,
    opts: { depHours?: number; limit?: number; status?: string; femaleOnly?: boolean } = {}
  ) => {
    const dep = opts.depHours ?? 5;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO public.loops
        (creator_id, destination, participants_limit, status, departure_time, expires_at, is_female_only)
      VALUES (${creator}, 'Station', ${opts.limit ?? 10}, ${opts.status ?? "open"},
              now() + make_interval(hours => ${dep}),
              now() + make_interval(hours => ${dep + 5}),
              ${opts.femaleOnly ?? false})
      RETURNING id
    `;
    return row.id;
  };
  const latePoints = async (tx: Tx, host: string, loopId: string) => {
    const rows = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.trust_events
      WHERE subject_id = ${host} AND loop_id = ${loopId} AND kind = 'late_cancel'
        AND retracted_at IS NULL`;
    return rows[0].n;
  };

  it("ended inside the late window scores; genuinely-run and early-ended do not", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 1);
      const rider = await makeUser(tx, 2);

      // Departure in 1h, rider aboard, host flips to ended: point.
      const dodge = await makeLoop(tx, host, { depHours: 1 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${dodge}, ${rider})`;
      await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${dodge}`;
      expect(await latePoints(tx, host, dodge)).toBe(1);

      // Departure already passed, then ended: ride presumed run, no point.
      const ran = await makeLoop(tx, host, { depHours: -1 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ran}, ${rider})`;
      await tx`UPDATE public.loops SET status = 'completed' WHERE id = ${ran}`;
      expect(await latePoints(tx, host, ran)).toBe(0);

      // Ended more than 2h before departure: free, like an early cancel.
      const early = await makeLoop(tx, host, { depHours: 10 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${early}, ${rider})`;
      await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${early}`;
      expect(await latePoints(tx, host, early)).toBe(0);

      // No other participants: ending inside the window is free.
      const solo = await makeLoop(tx, host, { depHours: 1 });
      await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${solo}`;
      expect(await latePoints(tx, host, solo)).toBe(0);
    });
  });

  it("terminal rides cannot be rescheduled; finishing cannot smuggle a schedule move", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 11);

      const cancelled = await makeLoop(tx, host, { depHours: 5 });
      await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${cancelled}`;
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.loops
                    SET departure_time = now() + interval '7 days',
                        expires_at = now() + interval '7 days 5 hours'
                    WHERE id = ${cancelled}`,
        /finished|schedule/i
      );

      const live = await makeLoop(tx, host, { depHours: 5 });
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.loops
                    SET status = 'ended',
                        departure_time = now() + interval '7 days',
                        expires_at = now() + interval '7 days 5 hours'
                    WHERE id = ${live}`,
        /finished and rescheduled|schedule/i
      );

      // min_departure_time cannot be pushed into the future by hand.
      const [before] = await tx<{ min_departure_time: string }[]>`
        SELECT min_departure_time FROM public.loops WHERE id = ${live}`;
      await tx`UPDATE public.loops
               SET min_departure_time = now() + interval '30 days'
               WHERE id = ${live}`;
      const [after] = await tx<{ min_departure_time: string }[]>`
        SELECT min_departure_time FROM public.loops WHERE id = ${live}`;
      expect(new Date(after.min_departure_time).getTime()).toBe(
        new Date(before.min_departure_time).getTime()
      );
    });
  });

  it("female-only waitlist claim is rechecked at claim time", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 21, "female");
      const rider = await makeUser(tx, 22, "female");
      const waiter = await makeUser(tx, 23, "female");
      const nextWaiter = await makeUser(tx, 24, "female");

      const ride = await makeLoop(tx, host, { depHours: 10, limit: 2, femaleOnly: true });
      // Host is auto-enrolled by trigger; one more rider fills the ride.
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride}, ${rider})`;

      await impersonate(tx, waiter);
      await tx`SELECT * FROM public.join_waitlist(${ride})`;
      await clearAuth(tx);
      await impersonate(tx, nextWaiter);
      await tx`SELECT * FROM public.join_waitlist(${ride})`;
      await clearAuth(tx);

      // Seat opens: first waiter is offered it.
      await tx`DELETE FROM public.loop_members WHERE loop_id = ${ride} AND user_id = ${rider}`;
      const [offered] = await tx<{ status: string }[]>`
        SELECT status FROM public.ride_waitlist
        WHERE loop_id = ${ride} AND user_id = ${waiter}`;
      expect(offered.status).toBe("offered");

      // Flip gender away, then try to claim: rejected, not a member.
      await tx`UPDATE public.profiles SET gender = 'male' WHERE id = ${waiter}`;
      await impersonate(tx, waiter);
      await expectReject(
        tx,
        (sp) => sp`SELECT public.claim_waitlist_seat(${ride})`,
        /expired|not offered/i
      );
      await clearAuth(tx);
      const members = await tx<{ user_id: string }[]>`
        SELECT user_id FROM public.loop_members WHERE loop_id = ${ride}`;
      expect(members.map((m) => m.user_id)).not.toContain(waiter);

      // The held seat passes to the next eligible waiter on the next touch.
      await impersonate(tx, nextWaiter);
      const [status] = await tx<{ my_status: string }[]>`
        SELECT my_status FROM public.get_waitlist_status(${ride})`;
      expect(status.my_status).toBe("offered");
      await tx`SELECT public.claim_waitlist_seat(${ride})`;
      await clearAuth(tx);
      const after = await tx<{ user_id: string }[]>`
        SELECT user_id FROM public.loop_members WHERE loop_id = ${ride}`;
      expect(after.map((m) => m.user_id)).toContain(nextWaiter);
    });
  });
});
