import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Bypass regression tests for FRESH4 majors 1, 2, 6, 7, 8 (20261136):
 * five-friends fake warning, undo/resubmit and no-show re-mark warning
 * re-spam, delete + re-register report resurrection, reg-no squatting,
 * driver delete + re-add history scrub + fresh-account rating brigade,
 * sanction expiry/lift. All mutations roll back.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("fresh4 trust bypasses (20261136)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;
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
  const makeUser = async (tx: Tx, n: number, email?: string) => {
    const id = uid(n);
    await tx`INSERT INTO auth.users (id, email) VALUES (${id}, ${email ?? `fresh4_user${n}@vitapstudent.ac.in`})`;
    await tx`
      INSERT INTO public.profiles (id, display_name, gender, reg_no)
      VALUES (${id}, ${"Fresh4 User " + n}, 'male', ${"24MIC" + String(4000 + n)})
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
    opts: { depHours?: number; status?: string } = {}
  ) => {
    const dep = opts.depHours ?? -2;
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO public.loops
        (creator_id, destination, participants_limit, status, departure_time, expires_at)
      VALUES (${creator}, 'Station', 10, ${opts.status ?? "ended"},
              now() + make_interval(mins => ${Math.round(dep * 60)}),
              now() + make_interval(mins => ${Math.round((dep + 5) * 60)}))
      RETURNING id
    `;
    return row.id;
  };
  const pastParticipation = async (
    tx: Tx,
    loopId: string,
    userId: string,
    role = "member",
    depHours = -2
  ) => {
    await tx`
      INSERT INTO public.ride_participation (loop_id, user_id, role, departure_time, joined_at)
      VALUES (${loopId}, ${userId}, ${role},
              now() + make_interval(mins => ${Math.round(depHours * 60)}),
              now() + make_interval(mins => ${Math.round((depHours - 1) * 60)}))
      ON CONFLICT DO NOTHING
    `;
    await tx`
      UPDATE public.ride_participation
      SET departure_time = now() + make_interval(mins => ${Math.round(depHours * 60)}),
          joined_at = now() + make_interval(mins => ${Math.round((depHours - 1) * 60)}),
          left_at = NULL
      WHERE loop_id = ${loopId} AND user_id = ${userId}
    `;
  };
  const report = async (tx: Tx, reporter: string, target: string, ride: string) => {
    await impersonate(tx, reporter);
    const [row] = await tx<{ id: string }[]>`
      SELECT public.submit_report(${target}, 'unsafe', NULL, ${ride}) AS id`;
    await clearAuth(tx);
    return row.id;
  };
  const warningCount = async (tx: Tx, target: string) => {
    const [row] = await tx<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.trust_warnings
      WHERE subject_id = ${target}`;
    return row.c;
  };
  // Target + host + 3 past rides the target took; returns ride ids.
  const threeRides = async (tx: Tx, host: string, target: string) => {
    const rides: string[] = [];
    for (let i = 0; i < 3; i++) {
      const ride = await makeLoop(tx, host);
      await pastParticipation(tx, ride, host, "host");
      await pastParticipation(tx, ride, target);
      rides.push(ride);
    }
    return rides;
  };

  it("major 1: five friends on one ride cannot manufacture a warning; 3 rides can", async () => {
    await rollback(async (tx) => {
      const target = await makeUser(tx, 1);
      const host = await makeUser(tx, 2);
      const rides = await threeRides(tx, host, target);
      const friends: string[] = [];
      for (let n = 10; n < 15; n++) friends.push(await makeUser(tx, n));

      // All five join the victim's one ride and report: no warning.
      for (const friend of friends) {
        await pastParticipation(tx, rides[0], friend);
        await report(tx, friend, target, rides[0]);
      }
      expect(await warningCount(tx, target)).toBe(0);

      // Same five across two more rides (2 + 2 + 1 counted): warning.
      await pastParticipation(tx, rides[1], friends[2]);
      await pastParticipation(tx, rides[1], friends[3]);
      await pastParticipation(tx, rides[2], friends[4]);
      await report(tx, friends[2], target, rides[1]);
      await report(tx, friends[3], target, rides[1]);
      expect(await warningCount(tx, target)).toBe(0);
      await report(tx, friends[4], target, rides[2]);
      expect(await warningCount(tx, target)).toBe(1);
    });
  }, DB_TIMEOUT_MS);

  it("major 1: report needs ride-happened evidence and no no-show mark", async () => {
    await rollback(async (tx) => {
      const target = await makeUser(tx, 20);
      const host = await makeUser(tx, 21);
      const member = await makeUser(tx, 22);

      // Departed 30 minutes ago, ride still open: too early.
      const recent = await makeLoop(tx, host, { depHours: -0.5, status: "open" });
      await pastParticipation(tx, recent, host, "host", -0.5);
      await pastParticipation(tx, recent, target, "member", -0.5);
      await pastParticipation(tx, recent, member, "member", -0.5);
      await impersonate(tx, member);
      await expectReject(tx, (sp) => sp`
        SELECT public.submit_report(${target}, 'unsafe', NULL, ${recent})`,
        /after the ride departs/i);
      await clearAuth(tx);
      // Ride ended: evidence enough even inside the 2-hour window.
      await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${recent}`;
      await report(tx, member, target, recent);

      // No-show interplay both ways.
      const ride = await makeLoop(tx, host);
      await pastParticipation(tx, ride, host, "host");
      await pastParticipation(tx, ride, target);
      await pastParticipation(tx, ride, member);
      await impersonate(tx, host);
      await tx`SELECT public.mark_no_show(${ride}, ${target})`;
      await clearAuth(tx);
      await impersonate(tx, member);
      await expectReject(tx, (sp) => sp`
        SELECT public.submit_report(${target}, 'unsafe', NULL, ${ride})`,
        /only report a co-rider/i);
      await clearAuth(tx);
      await impersonate(tx, target);
      await expectReject(tx, (sp) => sp`
        SELECT public.submit_report(${host}, 'unsafe', NULL, ${ride})`,
        /only report a co-rider/i);
      await clearAuth(tx);

      // Moving departure earlier cannot make a departed friend present.
      const future = await makeLoop(tx, host, { depHours: 5, status: "open" });
      await pastParticipation(tx, future, host, "host", 5);
      await pastParticipation(tx, future, target, "member", 5);
      await pastParticipation(tx, future, member, "member", 5);
      await tx`UPDATE public.ride_participation
               SET joined_at = now() - interval '3 hours',
                   left_at = now() - interval '1 hour'
               WHERE loop_id = ${future} AND user_id = ${member}`;
      await tx`UPDATE public.loops
               SET departure_time = now() - interval '3 hours',
                   expires_at = now() + interval '2 hours'
               WHERE id = ${future}`;
      await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${future}`;
      await impersonate(tx, member);
      await expectReject(tx, (sp) => sp`
        SELECT public.submit_report(${target}, 'unsafe', NULL, ${future})`,
        /only report a co-rider/i);
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("major 1: undo/resubmit and no-show unmark/re-mark cannot re-spam warnings", async () => {
    await rollback(async (tx) => {
      const target = await makeUser(tx, 30);
      const host = await makeUser(tx, 31);
      const rides = await threeRides(tx, host, target);
      const reporters: string[] = [];
      for (let n = 32; n < 37; n++) reporters.push(await makeUser(tx, n));
      const plan = [0, 0, 1, 1, 2];
      const reportIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        await pastParticipation(tx, rides[plan[i]], reporters[i]);
        reportIds.push(await report(tx, reporters[i], target, rides[plan[i]]));
      }
      expect(await warningCount(tx, target)).toBe(1);

      // Undo a counted report, resubmit it: still exactly one warning,
      // and the other four stay counted (not resurrected).
      await impersonate(tx, reporters[0]);
      await tx`SELECT public.undo_report(${reportIds[0]})`;
      await clearAuth(tx);
      await report(tx, reporters[0], target, rides[0]);
      expect(await warningCount(tx, target)).toBe(1);
      const [counted] = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.user_reports
        WHERE reported_id = ${target} AND counted_at IS NOT NULL
          AND withdrawn_at IS NULL`;
      expect(counted.c).toBe(4); // resubmitted report does not re-count

      // No-show points consumed by a warning cannot be re-earned.
      const target2 = await makeUser(tx, 40);
      for (let n = 41; n < 44; n++) {
        const h = await makeUser(tx, n);
        const ride = await makeLoop(tx, h);
        await pastParticipation(tx, ride, h, "host");
        await pastParticipation(tx, ride, target2);
        await impersonate(tx, h);
        await tx`SELECT public.mark_no_show(${ride}, ${target2})`;
        await clearAuth(tx);
        if (n === 41) {
          // Unmark + re-mark before consumption: still one point.
          await impersonate(tx, h);
          await tx`SELECT public.unmark_no_show(${ride}, ${target2})`;
          await tx`SELECT public.mark_no_show(${ride}, ${target2})`;
          await clearAuth(tx);
        }
      }
      expect(await warningCount(tx, target2)).toBe(1);
      const [host1Ride] = await tx<{ loop_id: string }[]>`
        SELECT loop_id FROM public.trust_events
        WHERE subject_id = ${target2} AND kind = 'no_show'
        ORDER BY created_at ASC LIMIT 1`;
      await impersonate(tx, uid(41));
      await tx`SELECT public.unmark_no_show(${host1Ride.loop_id}, ${target2})`;
      await tx`SELECT public.mark_no_show(${host1Ride.loop_id}, ${target2})`;
      await clearAuth(tx);
      expect(await warningCount(tx, target2)).toBe(1);
      const [points] = await tx<{ c: number }[]>`
        SELECT coalesce(sum(points), 0)::int AS c FROM public.trust_events
        WHERE subject_id = ${target2} AND consumed_at IS NULL
          AND retracted_at IS NULL AND expires_at > now()`;
      expect(points.c).toBe(0);
    });
  }, DB_TIMEOUT_MS);

  it("major 2: delete + re-register preserves withdrawn/counted/dismissed state", async () => {
    await rollback(async (tx) => {
      const email = "fresh4_evader@vitapstudent.ac.in";
      const target = await makeUser(tx, 50, email);
      const host = await makeUser(tx, 51);
      const rides = await threeRides(tx, host, target);
      const reporters: string[] = [];
      for (let n = 52; n < 57; n++) reporters.push(await makeUser(tx, n));
      const plan = [0, 0, 1, 1, 2];
      for (let i = 0; i < 5; i++) {
        await pastParticipation(tx, rides[plan[i]], reporters[i]);
        await report(tx, reporters[i], target, rides[plan[i]]);
      }
      expect(await warningCount(tx, target)).toBe(1);

      // One withdrawn, one dismissed, one active no-show point.
      const withdrawer = await makeUser(tx, 57);
      await pastParticipation(tx, rides[0], withdrawer);
      const withdrawnId = await report(tx, withdrawer, target, rides[0]);
      await impersonate(tx, withdrawer);
      await tx`SELECT public.undo_report(${withdrawnId})`;
      await clearAuth(tx);
      const dismisser = await makeUser(tx, 58);
      await pastParticipation(tx, rides[1], dismisser);
      const dismissedId = await report(tx, dismisser, target, rides[1]);
      await tx`SELECT public.admin_resolve_user_report(${dismissedId}, 'dismissed')`;
      await impersonate(tx, host);
      await tx`SELECT public.mark_no_show(${rides[0]}, ${target})`;
      await clearAuth(tx);

      // Delete the account (tombstone capture, then cascade), re-register.
      await tx`SELECT public.capture_account_tombstone(${target}, ${email})`;
      await tx`DELETE FROM public.profiles WHERE id = ${target}`;
      await tx`DELETE FROM auth.users WHERE id = ${target}`;
      const newId = uid(59);
      await tx`INSERT INTO auth.users (id, email) VALUES (${newId}, ${email})`;
      await tx`
        INSERT INTO public.profiles (id, display_name, gender, reg_no)
        VALUES (${newId}, 'Fresh4 Evader', 'male', '24MIC4059')`;

      // State preserved: 5 counted, 1 withdrawn, 1 dismissed, 1 warning,
      // 1 active no-show point, cluster event still consumed.
      const [state] = await tx<{
        counted: number; withdrawn: number; dismissed: number;
      }[]>`
        SELECT
          count(*) FILTER (WHERE counted_at IS NOT NULL
                             AND withdrawn_at IS NULL)::int AS counted,
          count(*) FILTER (WHERE withdrawn_at IS NOT NULL)::int AS withdrawn,
          count(*) FILTER (WHERE resolution = 'dismissed')::int AS dismissed
        FROM public.user_reports WHERE reported_id = ${newId}`;
      expect(state).toEqual({ counted: 5, withdrawn: 1, dismissed: 1 });
      expect(await warningCount(tx, newId)).toBe(1);
      const [events] = await tx<{ consumed: number; active_points: number }[]>`
        SELECT
          count(*) FILTER (WHERE kind = 'report_cluster'
                             AND consumed_at IS NOT NULL)::int AS consumed,
          coalesce(sum(points) FILTER (WHERE consumed_at IS NULL
                             AND retracted_at IS NULL
                             AND expires_at > now()), 0)::int AS active_points
        FROM public.trust_events WHERE subject_id = ${newId}`;
      expect(events).toEqual({ consumed: 1, active_points: 1 });

      // A fresh report after re-register cannot re-warn from old reports.
      const newRide = await makeLoop(tx, host);
      await pastParticipation(tx, newRide, host, "host");
      await pastParticipation(tx, newRide, newId);
      const fresh = await makeUser(tx, 60);
      await pastParticipation(tx, newRide, fresh);
      await report(tx, fresh, newId, newRide);
      expect(await warningCount(tx, newId)).toBe(1);

      // No-show pair dedupe did not reset: same host cannot score again.
      await impersonate(tx, host);
      await expectReject(tx, (sp) => sp`
        SELECT public.mark_no_show(${newRide}, ${newId})`,
        /already marked this person/i);
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("major 6: reg-no is bound to the student email; faculty exempt", async () => {
    await rollback(async (tx) => {
      // Mismatched reg-no rejected at insert (direct API path).
      const student = uid(70);
      await tx`INSERT INTO auth.users (id, email)
               VALUES (${student}, 'asha.24mic7119@vitapstudent.ac.in')`;
      await expectReject(tx, (sp) => sp`
        INSERT INTO public.profiles (id, display_name, gender, reg_no)
        VALUES (${student}, 'Asha', 'female', '24MIC9999')`,
        /must match your college email/i);
      // Unset reg-no auto-fills from the email.
      await tx`INSERT INTO public.profiles (id, display_name, gender)
               VALUES (${student}, 'Asha', 'female')`;
      const [filled] = await tx<{ reg_no: string }[]>`
        SELECT reg_no FROM public.profiles WHERE id = ${student}`;
      expect(filled.reg_no).toBe("24MIC7119");
      // Squatting someone else's bound reg-no fails the unique index,
      // and a bound student cannot take a different one at all.
      const squatter = await makeUser(tx, 71);
      await expectReject(tx, (sp) => sp`
        UPDATE public.profiles SET reg_no = '24MIC7119' WHERE id = ${squatter}`,
        /profiles_reg_no_lower_key|registration numbers cannot/i);

      // Faculty address: no binding, reg-no free (still unique/locked).
      const faculty = uid(72);
      await tx`INSERT INTO auth.users (id, email)
               VALUES (${faculty}, 'prof@vitap.ac.in')`;
      await tx`INSERT INTO public.profiles (id, display_name, gender, reg_no)
               VALUES (${faculty}, 'Prof', 'male', 'FAC100')`;
      const [fac] = await tx<{ reg_no: string }[]>`
        SELECT reg_no FROM public.profiles WHERE id = ${faculty}`;
      expect(fac.reg_no).toBe("FAC100");
    });
  }, DB_TIMEOUT_MS);

  it("major 7: driver delete + re-add restores hidden state, reports and votes", async () => {
    await rollback(async (tx) => {
      const adder = await makeUser(tx, 80);
      const reporter = await makeUser(tx, 81);
      const voter = await makeUser(tx, 82);
      const readder = await makeUser(tx, 83);

      await impersonate(tx, adder);
      const [added] = await tx<{ id: string; created: boolean }[]>`
        SELECT id, created FROM public.add_shared_trusted_driver(
          'Driver One', 'auto', '9876543210')`;
      await clearAuth(tx);
      expect(added.created).toBe(true);

      await impersonate(tx, voter);
      await tx`INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
               VALUES (${added.id}, ${voter}, 1)`;
      await clearAuth(tx);
      await impersonate(tx, reporter);
      await tx`INSERT INTO public.shared_driver_reports (driver_id, reporter_id, reason)
               VALUES (${added.id}, ${reporter}, 'unsafe driving')`;
      await clearAuth(tx);
      const [hidden] = await tx<{ is_hidden: boolean }[]>`
        SELECT is_hidden FROM public.shared_trusted_drivers WHERE id = ${added.id}`;
      expect(hidden.is_hidden).toBe(true);

      // Adder deletes the reported listing, someone else re-adds the
      // same number in +91 format: history comes back, still hidden.
      await impersonate(tx, adder);
      await tx`DELETE FROM public.shared_trusted_drivers WHERE id = ${added.id}`;
      await clearAuth(tx);
      await impersonate(tx, readder);
      const [readded] = await tx<{ id: string; created: boolean }[]>`
        SELECT id, created FROM public.add_shared_trusted_driver(
          'Driver Uno', 'auto', '+91 98765 43210')`;
      const directory = await tx<{ id: string; is_hidden: boolean }[]>`
        SELECT id, is_hidden FROM public.get_shared_trusted_drivers()`;
      await clearAuth(tx);
      expect(readded.created).toBe(true);
      expect(readded.id).not.toBe(added.id);
      expect(directory.find((d) => d.id === readded.id)?.is_hidden).toBe(true);
      const [restored] = await tx<{ votes: number; reports: number }[]>`
        SELECT
          (SELECT count(*)::int FROM public.shared_driver_votes
           WHERE driver_id = ${readded.id}) AS votes,
          (SELECT count(*)::int FROM public.shared_driver_reports
           WHERE driver_id = ${readded.id}) AS reports`;
      expect(restored).toEqual({ votes: 1, reports: 1 });
      // The original reporter cannot report the same driver twice.
      await impersonate(tx, reporter);
      await expectReject(tx, (sp) => sp`
        INSERT INTO public.shared_driver_reports (driver_id, reporter_id)
        VALUES (${readded.id}, ${reporter})`,
        /unique|duplicate/i);
      await clearAuth(tx);
    });
  }, DB_TIMEOUT_MS);

  it("major 7: fresh-account votes do not reveal a rating until accounts age", async () => {
    await rollback(async (tx) => {
      const adder = await makeUser(tx, 90);
      await impersonate(tx, adder);
      const [added] = await tx<{ id: string }[]>`
        SELECT id FROM public.add_shared_trusted_driver(
          'Driver Two', 'car', '9876543211')`;
      await clearAuth(tx);

      const voters: string[] = [];
      for (let n = 91; n < 96; n++) {
        const voter = await makeUser(tx, n);
        voters.push(voter);
        await impersonate(tx, voter);
        await tx`INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
                 VALUES (${added.id}, ${voter}, 1)`;
        await clearAuth(tx);
      }
      // Five coordinated fresh accounts: rating still hidden.
      await impersonate(tx, adder);
      let [row] = await tx<{ vote_count: number | null; rating_percent: number | null }[]>`
        SELECT vote_count, rating_percent FROM public.get_shared_trusted_drivers()
        WHERE id = ${added.id}`;
      await clearAuth(tx);
      expect(row.vote_count).toBeNull();
      expect(row.rating_percent).toBeNull();

      // Once the voter accounts are 7+ days old the same votes count.
      await tx`UPDATE auth.users SET created_at = now() - interval '8 days'
               WHERE id = ANY (${voters})`;
      await impersonate(tx, adder);
      [row] = await tx<{ vote_count: number | null; rating_percent: number | null }[]>`
        SELECT vote_count, rating_percent FROM public.get_shared_trusted_drivers()
        WHERE id = ${added.id}`;
      await clearAuth(tx);
      expect(row.vote_count).toBe(5);
      expect(row.rating_percent).toBe(100);
    });
  }, DB_TIMEOUT_MS);

  it("major 8 (DB side): expired sanction lifts cleanly, freeze ends", async () => {
    await rollback(async (tx) => {
      const user = await makeUser(tx, 100);
      await tx`SELECT public.admin_ban_user(${user}, 'timed', 1)`;
      await impersonate(tx, user);
      let [status] = await tx<{ sanctioned: boolean }[]>`
        SELECT sanctioned FROM public.my_trust_status()`;
      await clearAuth(tx);
      expect(status.sanctioned).toBe(true);

      // Expiry alone ends the DB freeze; admin lift then records it.
      await tx`UPDATE public.user_sanctions
               SET expires_at = now() - interval '1 hour'
               WHERE user_id = ${user} AND lifted_at IS NULL`;
      await impersonate(tx, user);
      [status] = await tx<{ sanctioned: boolean }[]>`
        SELECT sanctioned FROM public.my_trust_status()`;
      await clearAuth(tx);
      expect(status.sanctioned).toBe(false);
      const [lifted] = await tx<{ ok: boolean }[]>`
        SELECT public.admin_lift_ban(${user}) AS ok`;
      expect(lifted.ok).toBe(true);
      const [remaining] = await tx<{ c: number }[]>`
        SELECT count(*)::int AS c FROM public.user_sanctions
        WHERE user_id = ${user} AND lifted_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())`;
      expect(remaining.c).toBe(0);
    });
  }, DB_TIMEOUT_MS);
});
