import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * FRESH5 DB majors (20261139): female-only switch-on (6), secret-block
 * oracle scoping (7), phone-claim format/uniqueness/reuse limits (8).
 * All mutations roll back.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("fresh5 DB majors (20261139)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;
  const uid = (n: number) =>
    `d5550000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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
  const makeUser = async (tx: Tx, n: number, gender = "female") => {
    const id = uid(n);
    await tx`INSERT INTO auth.users (id, email) VALUES (${id}, ${`fresh5_user${n}@vitapstudent.ac.in`})`;
    await tx`
      INSERT INTO public.profiles (id, display_name, gender, reg_no)
      VALUES (${id}, ${"Fresh5 User " + n}, ${gender}, ${"24MIC" + String(5000 + n)})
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
    await tx`SELECT set_config('request.path', '', true)`;
  };
  const makeLoop = async (
    tx: Tx,
    creator: string,
    opts: { limit?: number; femaleOnly?: boolean } = {}
  ) => {
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO public.loops
        (creator_id, start_point, destination, participants_limit, status,
         departure_time, expires_at, is_female_only)
      VALUES (${creator}, 'Campus', 'Station', ${opts.limit ?? 10}, 'open',
              now() + interval '3 hours', now() + interval '8 hours',
              ${opts.femaleOnly ?? false})
      RETURNING id
    `;
    return row.id;
  };

  it("6: female-only cannot switch on with male members, nor be created by a male host", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 1, "female");
      const male = await makeUser(tx, 2, "male");
      const female = await makeUser(tx, 3, "female");

      // Multi-step: open ride -> male joins -> host flips female-only ON.
      const ride = await makeLoop(tx, host);
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride}, ${male})`;
      await impersonate(tx, host);
      await expectReject(
        tx,
        (sp) => sp`UPDATE public.loops SET is_female_only = true WHERE id = ${ride}`,
        /Cannot switch this ride to female-only/i
      );
      await clearAuth(tx);

      // All-female roster: the flip is allowed...
      const ride2 = await makeLoop(tx, host);
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride2}, ${female})`;
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET is_female_only = true WHERE id = ${ride2}`;
      await clearAuth(tx);
      // ...and a male join after the flip is refused by the capacity
      // trigger's post-lock re-check even bypassing RLS (race twin).
      await expectReject(
        tx,
        (sp) =>
          sp`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride2}, ${male})`,
        /female-only/i
      );

      // A male host cannot create a female-only ride at all.
      await expectReject(
        tx,
        (sp) => makeLoop(sp as Tx, male, { femaleOnly: true }),
        /Only a host who has self-reported as female/i
      );
    });
  }, DB_TIMEOUT_MS);

  it("7: block/phone helpers answer only about the caller and refuse direct RPC probes", async () => {
    await rollback(async (tx) => {
      const a = await makeUser(tx, 11);
      const b = await makeUser(tx, 12);
      const c = await makeUser(tx, 13);
      await tx`INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES (${a}, ${b})`;
      await tx`INSERT INTO public.profile_contacts (user_id, phone_number)
               VALUES (${b}, '9812345670')`;

      // A third student cannot test the A-B pair or B's phone presence.
      await impersonate(tx, c);
      const [probe] = await tx<{ pair: boolean; phone: boolean }[]>`
        SELECT loop_private.block_pair_exists(${a}, ${b}) AS pair,
               loop_private.has_own_phone(${b}) AS phone`;
      expect(probe.pair).toBe(false);
      expect(probe.phone).toBe(false);

      // Even the blocked person probing directly (PostgREST RPC path)
      // gets a flat false; internal policy evaluation still sees it.
      await clearAuth(tx);
      await impersonate(tx, b);
      await tx`SELECT set_config('request.path', '/rpc/caller_blocked_with', true)`;
      const [direct] = await tx<{ v: boolean }[]>`
        SELECT loop_private.caller_blocked_with(${a}) AS v`;
      expect(direct.v).toBe(false);
      await tx`SELECT set_config('request.path', '/rpc/block_pair_exists', true)`;
      const [directPair] = await tx<{ v: boolean }[]>`
        SELECT loop_private.block_pair_exists(${b}, ${a}) AS v`;
      expect(directPair.v).toBe(false);
      await tx`SELECT set_config('request.path', '/rpc/has_own_phone', true)`;
      const [directPhone] = await tx<{ v: boolean }[]>`
        SELECT loop_private.has_own_phone(${b}) AS v`;
      expect(directPhone.v).toBe(false);
      // Table-query path (policy evaluation): the block still applies.
      await tx`SELECT set_config('request.path', '/loops', true)`;
      const [internal] = await tx<{ v: boolean }[]>`
        SELECT loop_private.caller_blocked_with(${a}) AS v`;
      expect(internal.v).toBe(true);
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("7b: waitlist promotion still honours blocks between other people", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 21);
      const member = await makeUser(tx, 22);
      const waiter = await makeUser(tx, 23);
      const ride = await makeLoop(tx, host, { limit: 2 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride}, ${member})`;
      await tx`INSERT INTO public.ride_waitlist (loop_id, user_id, status)
               VALUES (${ride}, ${waiter}, 'waiting')`;
      // Host blocks the waiter, then frees a seat by raising capacity:
      // promotion (triggered by the host, who is not part of every
      // checked pair) must not offer the seat across the block.
      await tx`INSERT INTO public.user_blocks (blocker_id, blocked_id)
               VALUES (${host}, ${waiter})`;
      await impersonate(tx, host);
      await tx`UPDATE public.loops SET participants_limit = 3 WHERE id = ${ride}`;
      await clearAuth(tx);
      const [row] = await tx<{ status: string }[]>`
        SELECT status FROM public.ride_waitlist
        WHERE loop_id = ${ride} AND user_id = ${waiter}`;
      expect(row.status).not.toBe("offered");
    });
  }, DB_TIMEOUT_MS);

  it("8: phone claims need a plausible mobile, one account per number", async () => {
    await rollback(async (tx) => {
      const a = await makeUser(tx, 31);
      const b = await makeUser(tx, 32);
      for (const fake of ["1234567890", "9999999999", "12345", "abcdefghij", "5876543210"]) {
        await expectReject(
          tx,
          (sp) =>
            sp`INSERT INTO public.profile_contacts (user_id, phone_number)
               VALUES (${a}, ${fake})`,
          /valid 10-digit Indian mobile/i
        );
      }
      // Messy real-looking input normalizes to 10 digits.
      await impersonate(tx, a);
      await tx`INSERT INTO public.profile_contacts (user_id, phone_number)
               VALUES (${a}, '+91 98123 45671')`;
      await clearAuth(tx);
      const [stored] = await tx<{ phone_number: string }[]>`
        SELECT phone_number FROM public.profile_contacts WHERE user_id = ${a}`;
      expect(stored.phone_number).toBe("9812345671");

      // The same number cannot be claimed by a second account.
      await impersonate(tx, b);
      await expectReject(
        tx,
        (sp) =>
          sp`INSERT INTO public.profile_contacts (user_id, phone_number)
             VALUES (${b}, '9812345671')`,
        /duplicate key|unique|recently used by another Loop account/i
      );
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("8b: reuse cooldown across accounts and per-account change cap", async () => {
    await rollback(async (tx) => {
      const a = await makeUser(tx, 41);
      const b = await makeUser(tx, 42);
      await impersonate(tx, a);
      await tx`INSERT INTO public.profile_contacts (user_id, phone_number)
               VALUES (${a}, '9812345672')`;
      // Re-saving the same number is fine (upsert path).
      await tx`UPDATE public.profile_contacts SET phone_number = '9812345672'
               WHERE user_id = ${a}`;
      await tx`DELETE FROM public.profile_contacts WHERE user_id = ${a}`;
      await clearAuth(tx);

      // B cannot immediately claim the number A just dropped.
      await impersonate(tx, b);
      await expectReject(
        tx,
        (sp) =>
          sp`INSERT INTO public.profile_contacts (user_id, phone_number)
             VALUES (${b}, '9812345672')`,
        /recently used by another Loop account/i
      );
      await clearAuth(tx);

      // A rotating through numbers: 3 distinct claims in 30 days max.
      await impersonate(tx, a);
      await tx`INSERT INTO public.profile_contacts (user_id, phone_number)
               VALUES (${a}, '9812345673')`;
      await tx`UPDATE public.profile_contacts SET phone_number = '9812345674'
               WHERE user_id = ${a}`;
      await expectReject(
        tx,
        (sp) =>
          sp`UPDATE public.profile_contacts SET phone_number = '9812345675'
             WHERE user_id = ${a}`,
        /Too many different phone numbers/i
      );
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);
});
