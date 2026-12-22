import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Bypass tests for the tomorrow round (20261133-20261135):
 * profile harvesting, name/bio PII, tick forgery, co-rider reports +
 * 5-reporter warning + undo, no-show points, late-cancel evasion,
 * waitlist reservation/promotion, chat window, sanction freeze,
 * fare-board block filtering. All mutations roll back.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("tomorrow round bypasses (20261133-20261135)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;
  const uid = (n: number) =>
    `d3330000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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
  const makeUser = async (tx: Tx, n: number, email?: string) => {
    const id = uid(n);
    await tx`INSERT INTO auth.users (id, email) VALUES (${id}, ${email ?? `tom_user${n}@vitapstudent.ac.in`})`;
    await tx`
      INSERT INTO public.profiles (id, display_name, gender, reg_no, bio)
      VALUES (${id}, ${"Tom User " + n}, 'male', ${"24MIC" + String(3000 + n)}, 'hello bio')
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
    opts: { depHours?: number; limit?: number; status?: string } = {}
  ) => {
    const dep = opts.depHours ?? 5;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO public.loops
        (creator_id, destination, participants_limit, status, departure_time, expires_at)
      VALUES (${creator}, 'Station', ${opts.limit ?? 10}, ${opts.status ?? "open"},
              now() + make_interval(hours => ${dep}),
              now() + make_interval(hours => ${dep + 5}))
      RETURNING id
    `;
    return row.id;
  };
  const pastParticipation = async (tx: Tx, loopId: string, userId: string, role = "member") => {
    await tx`
      INSERT INTO public.ride_participation (loop_id, user_id, role, departure_time, joined_at)
      VALUES (${loopId}, ${userId}, ${role}, now() - interval '2 hours', now() - interval '3 hours')
      ON CONFLICT DO NOTHING
    `;
    await tx`
      UPDATE public.ride_participation
      SET departure_time = now() - interval '2 hours', joined_at = now() - interval '3 hours'
      WHERE loop_id = ${loopId} AND user_id = ${userId}
    `;
  };

  it("profile harvesting: direct reads self-only, roster window, PII + tick", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 1);
      const rider = await makeUser(tx, 2);
      await tx`INSERT INTO public.allowed_external_emails (email) VALUES ('outsider@example.com')`;
      const external = await makeUser(tx, 3, "outsider@example.com");

      const far = await makeLoop(tx, host, { depHours: 24 * 10 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${far}, ${rider})`;
      await impersonate(tx, rider);
      const direct = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.profiles WHERE id = ${host}`;
      expect(direct[0].c).toBe(0);
      let roster = await tx<{ user_id: string; reg_no: string | null; bio: string | null }[]>`
        SELECT user_id, reg_no, bio FROM public.get_loop_roster(${far})`;
      expect(roster.find((r) => r.user_id === host)?.reg_no).toBeNull();
      expect(roster.find((r) => r.user_id === rider)?.reg_no).not.toBeNull(); // own row full
      await clearAuth(tx);

      const near = await makeLoop(tx, host, { depHours: 24 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${near}, ${rider})`;
      await impersonate(tx, rider);
      roster = await tx<{ user_id: string; reg_no: string | null; bio: string | null }[]>`
        SELECT user_id, reg_no, bio FROM public.get_loop_roster(${near})`;
      expect(roster.find((r) => r.user_id === host)?.reg_no).toBe("24MIC3001");
      // Name/bio cannot carry phone/email.
      await expectReject(tx, (sp) => sp`
        UPDATE public.profiles SET display_name = 'call 9876543210' WHERE id = ${rider}`,
        /check_profiles_name_bio_no_pii/i);
      await expectReject(tx, (sp) => sp`
        UPDATE public.profiles SET bio = 'mail me a@b.com' WHERE id = ${rider}`,
        /check_profiles_name_bio_no_pii/i);
      await clearAuth(tx);

      // Tick is server-computed from the account domain, both ways.
      await impersonate(tx, external);
      await tx`UPDATE public.profiles SET is_student_verified = true WHERE id = ${external}`;
      let [tick] = await tx<{ v: boolean }[]>`
        SELECT is_student_verified AS v FROM public.profiles WHERE id = ${external}`;
      expect(tick.v).toBe(false);
      await clearAuth(tx);
      await impersonate(tx, rider);
      await tx`UPDATE public.profiles SET is_student_verified = false WHERE id = ${rider}`;
      [tick] = await tx<{ v: boolean }[]>`
        SELECT is_student_verified AS v FROM public.profiles WHERE id = ${rider}`;
      expect(tick.v).toBe(true);
      await clearAuth(tx);

      // Fare board hides block-pair posters.
      await tx`
        INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare)
        VALUES (${host}, 'Campus', 'Station', 200)`;
      await tx`INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES (${rider}, ${host})`;
      await impersonate(tx, rider);
      const fares = await tx<{ user_id: string | null }[]>`SELECT user_id FROM public.get_expected_fares()`;
      expect(fares).toHaveLength(0);
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("reports: co-rider only, 5 distinct = warning, undo, ban freeze", async () => {
    await rollback(async (tx) => {
      const target = await makeUser(tx, 10);
      const stranger = await makeUser(tx, 11);
      const host = await makeUser(tx, 12);
      const ride = await makeLoop(tx, host, { depHours: -2, status: "ended" });
      await pastParticipation(tx, ride, host, "host");
      await pastParticipation(tx, ride, target);

      await impersonate(tx, stranger);
      await expectReject(tx, (sp) => sp`
        SELECT public.submit_report(${target}, 'unsafe', NULL, ${ride})`,
        /only report a co-rider/i);
      await clearAuth(tx);

      // FRESH4 anti-brigade: at most 2 counted reports per ride, so the
      // 5 reporters span 3 rides (2 + 2 + 1) to form a warning cluster.
      const ride2 = await makeLoop(tx, host, { depHours: -2, status: "ended" });
      const ride3 = await makeLoop(tx, host, { depHours: -2, status: "ended" });
      await pastParticipation(tx, ride2, host, "host");
      await pastParticipation(tx, ride2, target);
      await pastParticipation(tx, ride3, host, "host");
      await pastParticipation(tx, ride3, target);
      const reportRides = [ride, ride, ride2, ride2, ride3];
      const reportIds: string[] = [];
      for (let n = 20; n < 25; n++) {
        const reporter = await makeUser(tx, n);
        const reportRide = reportRides[n - 20];
        await pastParticipation(tx, reportRide, reporter);
        await impersonate(tx, reporter);
        const [row] = await tx<{ id: string }[]>`
          SELECT public.submit_report(${target}, 'unsafe', NULL, ${reportRide}) AS id`;
        reportIds.push(row.id);
        await clearAuth(tx);
        const warnings = await tx<{ c: number }[]>`
          SELECT count(*)::int AS c FROM public.trust_warnings WHERE subject_id = ${target}`;
        expect(warnings[0].c).toBe(n < 24 ? 0 : 1);
      }
      const notes = await tx<{ kind: string; c: number }[]>`
        SELECT kind, count(*)::int AS c FROM public.user_notifications
        GROUP BY kind ORDER BY kind`;
      expect(notes.find((r) => r.kind === "warning")?.c).toBe(1);
      expect(notes.find((r) => r.kind === "report_outcome")?.c).toBe(5);

      // Undo after cluster: report withdrawn, issued warning stays.
      const reporter0 = uid(20);
      await impersonate(tx, reporter0);
      const [undone] = await tx<{ ok: boolean }[]>`
        SELECT public.undo_report(${reportIds[0]}) AS ok`;
      expect(undone.ok).toBe(true);
      await clearAuth(tx);

      // Owner ban freezes participation writes; lift restores.
      const ownRide = await makeLoop(tx, target, { depHours: 5 });
      await tx`SELECT public.admin_ban_user(${target}, 'test ban', NULL)`;
      await impersonate(tx, target);
      await expectReject(tx, (sp) => sp`
        INSERT INTO public.loops (creator_id, destination, participants_limit, status, departure_time, expires_at)
        VALUES (${target}, 'Elsewhere', 4, 'open', now() + interval '5 hours', now() + interval '10 hours')`,
        /suspended/i);
      // Cancelling own ride while suspended is allowed.
      await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${ownRide}`;
      await clearAuth(tx);
      await tx`SELECT public.admin_lift_ban(${target})`;
      const sanctions = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.user_sanctions
        WHERE user_id = ${target} AND lifted_at IS NULL`;
      expect(sanctions[0].c).toBe(0);
    });
  }, DB_TIMEOUT_MS);

  it("no-show points and late-cancel evasion guards", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 30);
      const member = await makeUser(tx, 31);
      const past = await makeLoop(tx, host, { depHours: -2, status: "ended" });
      await pastParticipation(tx, past, host, "host");
      await pastParticipation(tx, past, member);

      await impersonate(tx, member);
      await expectReject(tx, (sp) => sp`
        SELECT public.mark_no_show(${past}, ${host})`, /host/i);
      await clearAuth(tx);
      await impersonate(tx, host);
      const [marked] = await tx<{ ok: boolean }[]>`
        SELECT public.mark_no_show(${past}, ${member}) AS ok`;
      expect(marked.ok).toBe(true);
      const [again] = await tx<{ ok: boolean }[]>`
        SELECT public.mark_no_show(${past}, ${member}) AS ok`;
      expect(again.ok).toBe(false);
      await clearAuth(tx);
      let points = await tx<{ c: number }[]>`
        SELECT coalesce(sum(points),0)::int AS c FROM public.trust_events
        WHERE subject_id = ${member} AND retracted_at IS NULL AND consumed_at IS NULL`;
      expect(points[0].c).toBe(1);
      await impersonate(tx, host);
      await tx`SELECT public.unmark_no_show(${past}, ${member})`;
      await clearAuth(tx);
      points = await tx<{ c: number }[]>`
        SELECT coalesce(sum(points),0)::int AS c FROM public.trust_events
        WHERE subject_id = ${member} AND retracted_at IS NULL AND consumed_at IS NULL`;
      expect(points[0].c).toBe(0);

      // Late cancel with members = 1 point, even after moving departure.
      const ride = await makeLoop(tx, host, { depHours: 1 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride}, ${member})`;
      await tx`UPDATE public.loops SET departure_time = now() + interval '10 hours',
               expires_at = now() + interval '15 hours' WHERE id = ${ride}`;
      await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${ride}`;
      const late = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.trust_events
        WHERE subject_id = ${host} AND kind = 'late_cancel'`;
      expect(late[0].c).toBe(1);

      // Solo late cancel: no point.
      const solo = await makeLoop(tx, host, { depHours: 1 });
      await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${solo}`;
      const late2 = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.trust_events
        WHERE subject_id = ${host} AND kind = 'late_cancel'`;
      expect(late2[0].c).toBe(1);
    });
  }, DB_TIMEOUT_MS);

  it("waitlist: full-only, reserved seat, claim, expiry promotion", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 40);
      const member = await makeUser(tx, 41);
      const waiter1 = await makeUser(tx, 42);
      const waiter2 = await makeUser(tx, 43);
      const ride = await makeLoop(tx, host, { depHours: 5, limit: 2 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride}, ${member})`;

      await impersonate(tx, waiter1);
      const [w1] = await tx<{ status: string; queue_position: number }[]>`
        SELECT status, queue_position FROM public.join_waitlist(${ride})`;
      expect(w1.status).toBe("waiting");
      expect(w1.queue_position).toBe(1);
      await clearAuth(tx);
      await impersonate(tx, waiter2);
      const [w2] = await tx<{ queue_position: number }[]>`
        SELECT queue_position FROM public.join_waitlist(${ride})`;
      expect(w2.queue_position).toBe(2);
      await clearAuth(tx);

      // Seat opens: first waiter offered, seat reserved against direct join.
      await tx`DELETE FROM public.loop_members WHERE loop_id = ${ride} AND user_id = ${member}`;
      await impersonate(tx, waiter2);
      await expectReject(tx, (sp) => sp`
        INSERT INTO public.loop_members (loop_id, user_id) VALUES (${ride}, ${waiter2})`,
        /full/i);
      const [st2] = await tx<{ my_status: string; queue_count: number | null }[]>`
        SELECT my_status, queue_count FROM public.get_waitlist_status(${ride})`;
      expect(st2.my_status).toBe("waiting");
      expect(st2.queue_count).toBeNull();
      await clearAuth(tx);
      await impersonate(tx, host);
      const [hostSt] = await tx<{ queue_count: number | null }[]>`
        SELECT queue_count FROM public.get_waitlist_status(${ride})`;
      expect(hostSt.queue_count).toBe(2);
      await clearAuth(tx);

      // Offer expires: next waiter promoted on touch, expired cannot claim.
      await tx`UPDATE public.ride_waitlist SET offer_expires_at = now() - interval '1 minute'
               WHERE loop_id = ${ride} AND user_id = ${waiter1}`;
      await impersonate(tx, waiter2);
      const [st2b] = await tx<{ my_status: string }[]>`
        SELECT my_status FROM public.get_waitlist_status(${ride})`;
      expect(st2b.my_status).toBe("offered");
      await clearAuth(tx);
      await impersonate(tx, waiter1);
      await expectReject(tx, (sp) => sp`
        SELECT public.claim_waitlist_seat(${ride})`, /no active seat offer|expired/i);
      await clearAuth(tx);
      await impersonate(tx, waiter2);
      await tx`SELECT public.claim_waitlist_seat(${ride})`;
      await clearAuth(tx);
      const joined = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.loop_members
        WHERE loop_id = ${ride} AND user_id = ${waiter2}`;
      expect(joined[0].c).toBe(1);

      // Non-full ride rejects waitlist joins.
      const open = await makeLoop(tx, host, { depHours: 6, limit: 10 });
      await impersonate(tx, waiter1);
      await expectReject(tx, (sp) => sp`
        SELECT * FROM public.join_waitlist(${open})`, /not full|seat.*open|join/i);
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("chat window: open until departure+24h, cancelled closed, delete allowed", async () => {
    await rollback(async (tx) => {
      const host = await makeUser(tx, 50);
      const member = await makeUser(tx, 51);
      const live = await makeLoop(tx, host, { depHours: 5 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${live}, ${member})`;
      await impersonate(tx, member);
      await tx`INSERT INTO public.messages (loop_id, user_id, content)
               VALUES (${live}, ${member}, 'before departure')`;
      await clearAuth(tx);
      // Departure passes (service update), chat still open within 24h.
      await tx`UPDATE public.loops SET departure_time = now() - interval '2 hours',
               expires_at = now() + interval '3 hours' WHERE id = ${live}`;
      await impersonate(tx, member);
      const [msg] = await tx<{ id: string }[]>`
        INSERT INTO public.messages (loop_id, user_id, content)
        VALUES (${live}, ${member}, 'after departure') RETURNING id`;
      await clearAuth(tx);
      // Past departure+24h: insert/edit rejected, delete own allowed.
      await tx`UPDATE public.loops SET departure_time = now() - interval '25 hours',
               expires_at = now() - interval '20 hours' WHERE id = ${live}`;
      await impersonate(tx, member);
      await expectReject(tx, (sp) => sp`
        INSERT INTO public.messages (loop_id, user_id, content)
        VALUES (${live}, ${member}, 'too late')`, /chat is closed|row-level security/i);
      // Edit is filtered by RLS (0 rows) or rejected; content unchanged.
      await tx`UPDATE public.messages SET content = 'edited' WHERE id = ${msg.id}`
        .catch(() => {});
      const [still] = await tx<{ content: string }[]>`
        SELECT content FROM public.messages WHERE id = ${msg.id}`;
      expect(still.content).toBe("after departure");
      await tx`DELETE FROM public.messages WHERE id = ${msg.id}`;
      const history = await tx`SELECT id FROM public.messages WHERE loop_id = ${live}`;
      expect(history.length).toBeGreaterThan(0);
      await clearAuth(tx);

      // Cancelled closes immediately.
      const cancelled = await makeLoop(tx, host, { depHours: 5 });
      await tx`INSERT INTO public.loop_members (loop_id, user_id) VALUES (${cancelled}, ${member})`;
      await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${cancelled}`;
      await impersonate(tx, member);
      await expectReject(tx, (sp) => sp`
        INSERT INTO public.messages (loop_id, user_id, content)
        VALUES (${cancelled}, ${member}, 'hello?')`, /chat is closed|row-level security/i);
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);
});
