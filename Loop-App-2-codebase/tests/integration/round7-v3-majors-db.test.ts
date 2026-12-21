import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { createHash } from "node:crypto";

/**
 * Live-database bypass tests for 20261125 (V3 majors M1-M3) and
 * 20261126 (Ride Wanted removal):
 *
 *   M1. The full exploit sequence: members share phone numbers for a
 *       ride departing in 30 days, the host moves departure earlier by
 *       direct table update (impersonated, not via the UI), consent is
 *       reset for everyone and numbers stay hidden even inside the 2h
 *       window until members re-opt-in. Also: stretching expires_at
 *       resets consent, moving departure later does not, creating or
 *       editing a live ride into the past is rejected for clients, and
 *       expires_at beyond departure + 24h is rejected for clients.
 *   M2. (Superseded by 20261127: first report hides the listing and the
 *       adder CAN delete reported/hidden listings — covered in
 *       fresh-security.test.ts. Here: can_delete/is_hidden reflect that,
 *       non-adders still cannot delete, and a report survives the
 *       reporter's account deletion anonymised.)
 *   M3. Vote + report + exhaust a shared-driver cap, delete the
 *       account, re-register the same email: vote and report are
 *       restored (second vote/report blocked by PK/unique), the cap
 *       consumption is restored, and the tombstone is consumed.
 *   Wants: ride_intents table and its RPCs/helpers are gone. Counts
 *       below are the current schema after 20261127-20261129:
 *       29 public tables, 62 policies (after 20261133-20261135).
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("V3 majors DB fixes (20261125/20261126)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d2510000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  it("M1: earlier departure resets phone consent; past/bounds rejected", async () => {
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
            VALUES (${id}, ${"r7_user" + n + "@vitapstudent.ac.in"})
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"R7 User " + n}, 'male')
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

        const host = await makeUser(1);
        const rider = await makeUser(2);

        // Ride departing in 30 days; both members share expecting the
        // reveal 2h before THAT departure.
        const [loop] = await tx<{ id: string }[]>` 
          INSERT INTO public.loops
            (creator_id, destination, participants_limit, status, departure_time, expires_at)
          VALUES (${host}, 'Station', 10, 'open',
                  now() + interval '30 days',
                  now() + interval '30 days' + interval '5 hours')
          RETURNING id
        `;
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${loop.id}, ${rider})
        `;
        await tx`
          INSERT INTO public.profile_contacts (user_id, phone_number) VALUES
            (${host}, '9876543210'), (${rider}, '9876543211')
        `;
        await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${loop.id}
        `;

        // Exploit: host PATCHes departure to 1h from now via direct
        // update as the authenticated host (no UI involved).
        await impersonate(host);
        await tx`
          UPDATE public.loops
          SET departure_time = now() + interval '1 hour',
              expires_at = now() + interval '6 hours'
          WHERE id = ${loop.id}
        `;
        await clearAuth();

        // Consent reset for ALL members, host included.
        const flags = await tx<{ user_id: string; phone_shared: boolean }[]>`
          SELECT user_id, phone_shared FROM public.loop_members
          WHERE loop_id = ${loop.id}
        `;
        expect(flags).toHaveLength(2);
        expect(flags.every((f) => f.phone_shared === false)).toBe(true);

        // Inside the 2h window, but numbers stay hidden: the host gets
        // zero contacts and direct reads expose only their own row.
        await impersonate(host);
        const hostContacts = await tx`
          SELECT user_id FROM public.get_loop_contacts(${loop.id})
        `;
        expect(hostContacts).toHaveLength(0);
        const hostDirect = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.profile_contacts
          WHERE user_id IN (${host}, ${rider})
        `;
        expect(hostDirect.map((r) => r.user_id)).toEqual([host]);
        await clearAuth();

        // Re-opting in against the new time restores mutual reveal.
        await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${loop.id}
        `;
        await impersonate(host);
        const afterReconsent = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.get_loop_contacts(${loop.id})
        `;
        expect(afterReconsent.map((r) => r.user_id).sort()).toEqual(
          [host, rider].sort()
        );
        await clearAuth();

        // Moving departure LATER (expires follows, same gap) keeps consent.
        await impersonate(host);
        await tx`
          UPDATE public.loops
          SET departure_time = now() + interval '2 days',
              expires_at = now() + interval '2 days' + interval '5 hours'
          WHERE id = ${loop.id}
        `;
        await clearAuth();
        const laterFlags = await tx<{ phone_shared: boolean }[]>`
          SELECT phone_shared FROM public.loop_members
          WHERE loop_id = ${loop.id}
        `;
        expect(laterFlags.every((f) => f.phone_shared === true)).toBe(true);

        // Stretching expires alone (gap grows) resets consent again.
        await impersonate(host);
        await tx`
          UPDATE public.loops
          SET expires_at = departure_time + interval '24 hours'
          WHERE id = ${loop.id}
        `;
        await clearAuth();
        const stretchedFlags = await tx<{ phone_shared: boolean }[]>`
          SELECT phone_shared FROM public.loop_members
          WHERE loop_id = ${loop.id}
        `;
        expect(stretchedFlags.every((f) => f.phone_shared === false)).toBe(true);

        // Past departure: client create and client edit both rejected.
        await impersonate(host);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${host}, 'Already Gone', 10, 'open',
                    now() - interval '1 hour', now() + interval '4 hours')
          `,
          /departure time is in the past/i
        );
        await expectReject(
          (sp) => sp`
            UPDATE public.loops
            SET departure_time = now() - interval '1 hour',
                expires_at = now() + interval '4 hours'
            WHERE id = ${loop.id}
          `,
          /departure time is in the past/i
        );
        // Expires bound: departure + 48h rejected for clients (the old
        // CHECK alone allowed it).
        await expectReject(
          (sp) => sp`
            UPDATE public.loops
            SET expires_at = departure_time + interval '48 hours'
            WHERE id = ${loop.id}
          `,
          /expiry must be after departure and within 24 hours/i
        );
        await clearAuth();

        // Non-schedule edit on a ride whose departure has passed still
        // works (existing rides are not broken): simulate time passing
        // as owner, then the host edits only the destination.
        await tx`
          UPDATE public.loops
          SET departure_time = now() - interval '30 minutes',
              expires_at = now() + interval '4 hours'
          WHERE id = ${loop.id}
        `;
        await impersonate(host);
        const renamed = await tx`
          UPDATE public.loops SET destination = 'Station (Gate 2)'
          WHERE id = ${loop.id} RETURNING id
        `;
        expect(renamed).toHaveLength(1);
        await clearAuth();

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);

  it("M2/M3: reported/hidden adder-delete allowed (20261127); tombstone carries votes/caps", async () => {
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

        const makeUser = async (n: number, email?: string) => {
          const id = uid(100 + n);
          await tx`
            INSERT INTO auth.users (id, email)
            VALUES (${id}, ${email ?? "r7_driver" + n + "@vitapstudent.ac.in"})
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"R7 Driver User " + n}, 'male')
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

        const adder = await makeUser(1);
        const reporter = await makeUser(2);

        const addDriver = async (phone: string) => {
          await impersonate(adder);
          const [added] = await tx<{ id: string; created: boolean }[]>`
            SELECT * FROM public.add_shared_trusted_driver('Auto Kumar', 'auto', ${phone})
          `;
          await clearAuth();
          expect(added.created).toBe(true);
          return added.id;
        };

        // --- M2: reported driver is hidden; adder may delete it -------
        const reportedId = await addDriver("9876501111");
        await impersonate(reporter);
        await tx`
          INSERT INTO public.shared_driver_reports (driver_id, reporter_id, reason)
          VALUES (${reportedId}, ${reporter}, 'charged double')
        `;
        await clearAuth();

        // First report hid it; the adder sees it as hidden + deletable.
        await impersonate(adder);
        const [dirRow] = await tx<{ can_delete: boolean; is_mine: boolean; is_hidden: boolean }[]>`
          SELECT can_delete, is_mine, is_hidden FROM public.get_shared_trusted_drivers()
          WHERE id = ${reportedId}
        `;
        expect(dirRow.is_mine).toBe(true);
        expect(dirRow.can_delete).toBe(true);
        expect(dirRow.is_hidden).toBe(true);

        // A non-adder still cannot delete it (zero rows). The adder's
        // own delete is covered in fresh-security.test.ts; this listing
        // stays for the tombstone flow below.
        await impersonate(reporter);
        const nonAdderDelete = await tx`
          DELETE FROM public.shared_trusted_drivers WHERE id = ${reportedId}
          RETURNING id
        `;
        expect(nonAdderDelete).toHaveLength(0);
        await clearAuth();
        const [stillThere] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.shared_trusted_drivers
          WHERE id = ${reportedId}
        `;
        expect(stillThere.n).toBe(1);
        const [reportsKept] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.shared_driver_reports
          WHERE driver_id = ${reportedId}
        `;
        expect(reportsKept.n).toBe(1);

        // --- M2: hidden driver is adder-deletable, not others' --------
        const hiddenId = await addDriver("9876502222");
        await tx`
          UPDATE public.shared_trusted_drivers SET is_hidden = true
          WHERE id = ${hiddenId}
        `;
        await impersonate(reporter);
        const hiddenDelete = await tx`
          DELETE FROM public.shared_trusted_drivers WHERE id = ${hiddenId}
          RETURNING id
        `;
        expect(hiddenDelete).toHaveLength(0);
        await impersonate(adder);
        const [hiddenRow] = await tx<{ can_delete: boolean; is_hidden: boolean }[]>`
          SELECT can_delete, is_hidden FROM public.get_shared_trusted_drivers()
          WHERE id = ${hiddenId}
        `;
        expect(hiddenRow.can_delete).toBe(true);
        expect(hiddenRow.is_hidden).toBe(true);
        await clearAuth();
        const [hiddenKept] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.shared_trusted_drivers
          WHERE id = ${hiddenId}
        `;
        expect(hiddenKept.n).toBe(1);

        // --- M2: unreported, unhidden driver still deletes ------------
        const cleanId = await addDriver("9876503333");
        await impersonate(adder);
        const [cleanRow] = await tx<{ can_delete: boolean }[]>`
          SELECT can_delete FROM public.get_shared_trusted_drivers()
          WHERE id = ${cleanId}
        `;
        expect(cleanRow.can_delete).toBe(true);
        const cleanDelete = await tx`
          DELETE FROM public.shared_trusted_drivers WHERE id = ${cleanId}
          RETURNING id
        `;
        expect(cleanDelete).toHaveLength(1);
        await clearAuth();

        // --- M2: report survives reporter account deletion ------------
        // (anonymised: reporter and reason gone). The tombstone also
        // captures the reported driver id (M3).
        await tx`DELETE FROM public.profiles WHERE id = ${reporter}`;
        await tx`DELETE FROM auth.users WHERE id = ${reporter}`;
        const anonReports = await tx<
          { reporter_id: string | null; reason: string | null }[]
        >`
          SELECT reporter_id, reason FROM public.shared_driver_reports
          WHERE driver_id = ${reportedId}
        `;
        expect(anonReports).toHaveLength(1);
        expect(anonReports[0].reporter_id).toBeNull();
        expect(anonReports[0].reason).toBeNull();

        // Adder could delete it now (20261127); kept for the flow below.
        await impersonate(adder);
        const [stillMine] = await tx<{ can_delete: boolean }[]>`
          SELECT can_delete FROM public.get_shared_trusted_drivers()
          WHERE id = ${reportedId}
        `;
        expect(stillMine.can_delete).toBe(true);
        await clearAuth();

        // --- M3: vote + report + cap survive delete+recreate ----------
        const voterEmail = "r7_voter@vitapstudent.ac.in";
        const voter = await makeUser(3, voterEmail);
        const votedId = await addDriver("9876504444");

        await impersonate(voter);
        await tx`
          INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
          VALUES (${votedId}, ${voter}, 1)
        `;
        await tx`
          INSERT INTO public.shared_driver_reports (driver_id, reporter_id, reason)
          VALUES (${votedId}, ${voter}, 'rude')
        `;
        await clearAuth();
        // Nearly-exhausted add cap on top of the vote/report caps the
        // inserts above consumed.
        await tx`
          INSERT INTO public.rate_limits (key, count, reset_at)
          VALUES (${"dbcap:shared_driver:" + voter}, 5,
                  now() + interval '12 hours')
          ON CONFLICT (key) DO UPDATE SET count = 5
        `;

        // Delete the account (app order: profile, then auth).
        await tx`DELETE FROM public.profiles WHERE id = ${voter}`;
        await tx`DELETE FROM auth.users WHERE id = ${voter}`;

        // Vote row is gone with the account; the tombstone carries it.
        const [votesGone] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.shared_driver_votes
          WHERE driver_id = ${votedId}
        `;
        expect(votesGone.n).toBe(0);
        const voterHash = createHash("sha256").update(voterEmail).digest("hex");
        const [tombstone] = await tx<
          {
            shared_driver_votes: { driver_id: string; vote: number }[];
            shared_driver_report_ids: string[];
            expires_at: Date;
          }[]
        >`
          SELECT shared_driver_votes, shared_driver_report_ids, expires_at
          FROM public.account_tombstones
          WHERE email_hash = ${voterHash}
        `;
        expect(tombstone.shared_driver_votes).toEqual([
          { driver_id: votedId, vote: 1 },
        ]);
        expect(tombstone.shared_driver_report_ids).toEqual([votedId]);
        // Honest expiry: carried votes/reports bound the tombstone to
        // the 62-day hard cap, no longer.
        expect(new Date(tombstone.expires_at).getTime()).toBeLessThanOrEqual(
          Date.now() + 62 * 24 * 60 * 60 * 1000 + 60_000
        );

        // Re-register the same email under a new uuid.
        const voter2 = await makeUser(4, voterEmail);

        // Tombstone consumed; vote and report restored under the new id.
        const tombstoneAfter = await tx`
          SELECT email_hash FROM public.account_tombstones
          WHERE email_hash = ${voterHash}
        `;
        expect(tombstoneAfter).toHaveLength(0);
        const restoredVotes = await tx<{ vote: number }[]>`
          SELECT vote FROM public.shared_driver_votes
          WHERE driver_id = ${votedId} AND voter_id = ${voter2}
        `;
        expect(restoredVotes.map((r) => r.vote)).toEqual([1]);
        const restoredReports = await tx<{ reason: string | null }[]>`
          SELECT reason FROM public.shared_driver_reports
          WHERE driver_id = ${votedId} AND reporter_id = ${voter2}
        `;
        expect(restoredReports).toHaveLength(1);
        expect(restoredReports[0].reason).toBeNull();

        // Re-vote and re-report are blocked, so the rating cannot be
        // manufactured by cycling accounts. The listing is hidden after
        // the report (20261127), so a fresh vote insert is RLS-rejected;
        // the restored vote above already counts. Re-report hits the
        // one-report unique constraint.
        await impersonate(voter2);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
            VALUES (${votedId}, ${voter2}, 1)
          `,
          /row-level security/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_reports (driver_id, reporter_id, reason)
            VALUES (${votedId}, ${voter2}, 'again')
          `,
          /duplicate key|unique/i
        );
        // The exhausted add cap came back too: no fresh 5/day budget.
        await expectReject(
          (sp) => sp`
            SELECT * FROM public.add_shared_trusted_driver(
              'New Driver', 'auto', '9876505555')
          `,
          /too many drivers added/i
        );
        await clearAuth();

        // Exactly one vote exists for the driver after the whole cycle.
        const [voteTotal] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.shared_driver_votes
          WHERE driver_id = ${votedId}
        `;
        expect(voteTotal.n).toBe(1);

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);

  it("Ride Wanted is gone: table, RPCs and helpers dropped, 29 tables / 62 policies", async () => {
    const [counts] = await sql<{ tables: number; policies: number }[]>`
      SELECT
        (SELECT count(*)::int FROM pg_tables
          WHERE schemaname = 'public') AS tables,
        (SELECT count(*)::int FROM pg_policies
          WHERE schemaname = 'public') AS policies
    `;
    expect(counts.tables).toBe(29);
    expect(counts.policies).toBe(62);

    const [gone] = await sql<
      { tbl: string | null; fns: number }[]
    >`
      SELECT
        to_regclass('public.ride_intents')::text AS tbl,
        (SELECT count(*)::int FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN (
              'get_ride_intent_board', 'post_ride_intent',
              'undo_ride_intent', 'guard_ride_intent_bounds',
              'guard_ride_intent_creator_delete',
              'ride_intent_creator_delete_blocked')) AS fns
    `;
    expect(gone.tbl).toBeNull();
    expect(gone.fns).toBe(0);
  }, DB_TIMEOUT_MS);
});
