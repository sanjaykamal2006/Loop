import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261121 round-5 decisions:
 *
 *   1. Phone mutual consent: per-ride loop_members.phone_shared (default
 *      false, host same rule); reveal only when viewer AND target share,
 *      same live unexpired ride, now() >= departure - 2h. Both paths
 *      (get_loop_contacts + direct profile_contacts reads). Own-flag
 *      toggle works; toggling another member's flag, moving a membership
 *      to another ride, and consenting as a non-member are all blocked.
 *   3. Shared trusted-driver directory (phone identity since 20261122):
 *      normalized-phone dedupe across +91/0/spaces variants with votes
 *      preserved, bad formats rejected, direct-write bypass blocked by
 *      the unique index + CHECK, no phone smuggled into the name, one vote per
 *      student (double vote blocked, change works, vote-as-another and
 *      vote-moving blocked), rating_percent NULL below 5 votes, reports
 *      insert/read own only, add cap, hidden drivers excluded.
 *   4. Ride links: non-member reads a live ride but not a cancelled one;
 *      a member still reads the cancelled ride (honest landing states).
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("Round-5 decisions (20261121)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d2150000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  it("phone mutual consent, shared driver directory, ride-link states", async () => {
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
            VALUES (${id}, ${"r5_user" + n + "@vitapstudent.ac.in"})
            ON CONFLICT (id) DO NOTHING
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"R5 User " + n}, 'male')
            ON CONFLICT (id) DO NOTHING
          `;
          await tx`
            INSERT INTO public.profile_contacts (user_id, phone_number)
            VALUES (${id}, ${"98765" + String(10000 + n)})
            ON CONFLICT (user_id) DO NOTHING
          `;
          return id;
        };

        const makeLoop = async (creator: string, departureHours = 1) => {
          const [row] = await tx<{ id: string }[]>`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${creator}, 'Station', 10, 'open',
                    now() + make_interval(hours => ${departureHours}),
                    now() + make_interval(hours => ${departureHours + 5}))
            RETURNING id
          `;
          return row.id;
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
        const contactsAs = async (viewer: string, loop: string) => {
          await impersonate(viewer);
          const rows = await tx<{ user_id: string }[]>`
            SELECT user_id FROM public.get_loop_contacts(${loop}) ORDER BY user_id
          `;
          await clearAuth();
          return rows.map((r) => r.user_id);
        };

        // --- 1a: mutual consent inside the 2h window --------------------
        const host = await makeUser(1);
        const sharer = await makeUser(2);
        const quiet = await makeUser(3);
        const outsider = await makeUser(4);
        const ride = await makeLoop(host, 1);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id) VALUES
            (${ride}, ${sharer}), (${ride}, ${quiet})
        `;

        // Default false: nobody sees anybody, host included.
        expect(await contactsAs(host, ride)).toEqual([]);
        expect(await contactsAs(sharer, ride)).toEqual([]);

        // Own-flag toggle via direct UPDATE (app contract) works.
        await impersonate(host);
        const hostToggle = await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${ride} AND user_id = ${host}
          RETURNING phone_shared
        `;
        expect(hostToggle.length).toBe(1);
        await clearAuth();
        // Host sharing alone reveals nothing to/from non-sharers.
        expect(await contactsAs(host, ride)).toEqual([host]);
        expect(await contactsAs(sharer, ride)).toEqual([]);

        // Toggle via RPC for the sharer.
        await impersonate(sharer);
        const [rpcRow] = await tx<{ v: boolean }[]>`
          SELECT public.set_loop_phone_sharing(${ride}, true) AS v
        `;
        expect(rpcRow.v).toBe(true);
        await clearAuth();

        // Mutual sharers see each other; the quiet member is invisible
        // and sees nobody.
        expect((await contactsAs(host, ride)).sort()).toEqual(
          [host, sharer].sort()
        );
        expect((await contactsAs(sharer, ride)).sort()).toEqual(
          [host, sharer].sort()
        );
        expect(await contactsAs(quiet, ride)).toEqual([]);
        expect(await contactsAs(outsider, ride)).toEqual([]);

        // Direct profile_contacts reads mirror the rule: sharer reads
        // host+self, quiet reads only own row, outsider only own row.
        await impersonate(sharer);
        const directSharer = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.profile_contacts
          WHERE user_id IN (${host}, ${sharer}, ${quiet})
        `;
        expect(directSharer.map((r) => r.user_id).sort()).toEqual(
          [host, sharer].sort()
        );
        await impersonate(quiet);
        const directQuiet = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.profile_contacts
          WHERE user_id IN (${host}, ${sharer}, ${quiet})
        `;
        expect(directQuiet.map((r) => r.user_id)).toEqual([quiet]);
        await clearAuth();

        // --- 1b: direct-write bypasses ----------------------------------
        // Toggling another member's flag: RLS filters the row (0 rows),
        // and the flag is unchanged.
        await impersonate(quiet);
        const forgedToggle = await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${ride} AND user_id = ${quiet}
          RETURNING phone_shared
        `;
        expect(forgedToggle.length).toBe(1); // own row: allowed, undo below
        const otherToggle = await tx`
          UPDATE public.loop_members SET phone_shared = false
          WHERE loop_id = ${ride} AND user_id = ${sharer}
          RETURNING phone_shared
        `;
        expect(otherToggle.length).toBe(0);
        await tx`
          UPDATE public.loop_members SET phone_shared = false
          WHERE loop_id = ${ride} AND user_id = ${quiet}
        `;
        // Moving own membership to another ride is rejected by trigger.
        await clearAuth();
        const targetRide = await makeLoop(host, 1);
        await impersonate(quiet);
        await expectReject(
          (sp) => sp`
            UPDATE public.loop_members SET loop_id = ${targetRide}
            WHERE loop_id = ${ride} AND user_id = ${quiet}
          `,
          /cannot be moved or transferred/i
        );
        // Consenting as a non-member via RPC is rejected.
        await impersonate(outsider);
        await expectReject(
          (sp) => sp`SELECT public.set_loop_phone_sharing(${ride}, true)`,
          /not a member/i
        );
        await clearAuth();

        // Revoking consent immediately hides the number both ways.
        await impersonate(sharer);
        await tx`SELECT public.set_loop_phone_sharing(${ride}, false)`;
        await clearAuth();
        expect(await contactsAs(sharer, ride)).toEqual([]);
        expect(await contactsAs(host, ride)).toEqual([host]);

        // --- 1c: before the 2h window, consent alone reveals nothing ----
        const earlyRide = await makeLoop(host, 5);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id, phone_shared)
          VALUES (${earlyRide}, ${sharer}, true)
        `;
        await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${earlyRide} AND user_id = ${host}
        `;
        expect(await contactsAs(host, earlyRide)).toEqual([]);
        expect(await contactsAs(sharer, earlyRide)).toEqual([]);
        await impersonate(sharer);
        const directEarly = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.profile_contacts
          WHERE user_id IN (${host}, ${sharer})
        `;
        expect(directEarly.map((r) => r.user_id)).toEqual([sharer]);
        await clearAuth();

        // --- 1d: cancelled ride confers nothing, even with consent ------
        const deadRide = await makeLoop(host, 1);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id, phone_shared)
          VALUES (${deadRide}, ${sharer}, true)
        `;
        await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${deadRide} AND user_id = ${host}
        `;
        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${deadRide}`;
        expect(await contactsAs(host, deadRide)).toEqual([]);
        expect(await contactsAs(sharer, deadRide)).toEqual([]);

        // --- 4: ride-link readable states -------------------------------
        await impersonate(outsider);
        const liveSeen = await tx`
          SELECT id FROM public.loops WHERE id = ${ride}
        `;
        expect(liveSeen.length).toBe(1);
        const deadSeen = await tx`
          SELECT id FROM public.loops WHERE id = ${deadRide}
        `;
        expect(deadSeen.length).toBe(0);
        await impersonate(sharer);
        const memberDeadSeen = await tx<{ status: string }[]>`
          SELECT status FROM public.loops WHERE id = ${deadRide}
        `;
        expect(memberDeadSeen[0]?.status).toBe("cancelled");
        await clearAuth();

        // --- 3a: directory add + normalized-phone dedupe ----------------
        const adder = await makeUser(10);
        await impersonate(adder);
        const [added] = await tx<{ id: string; created: boolean }[]>`
          SELECT * FROM public.add_shared_trusted_driver(
            'Ravi Kumar', 'auto', '+91 98765 43210')
        `;
        expect(added.created).toBe(true);
        const driverId = added.id;
        // Same number in 0-prefixed and bare forms dedupes to the same row.
        for (const variant of ["09876543210", "98765 43210", "91-98765-43210"]) {
          const [dupe] = await tx<{ id: string; created: boolean }[]>`
            SELECT * FROM public.add_shared_trusted_driver(
              'Ravi K', 'auto', ${variant})
          `;
          expect(dupe).toEqual({ id: driverId, created: false });
        }
        // Direct inserts are revoked (20261127): the add RPC is the only
        // client write path, so bypassing it cannot create a listing.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_trusted_drivers
              (driver_name, vehicle_type, phone_number, added_by)
            VALUES ('Copy Cat', 'bike', '+91 98765 43210', ${adder})
          `,
          /permission denied/i
        );
        // Bad formats are rejected by the RPC and by direct writes alike.
        await expectReject(
          (sp) => sp`
            SELECT * FROM public.add_shared_trusted_driver(
              'Short Number', 'auto', '98765')
          `,
          /valid 10-digit mobile/i
        );
        await expectReject(
          (sp) => sp`
            SELECT * FROM public.add_shared_trusted_driver(
              'Landline-ish', 'auto', '1234567890')
          `,
          /valid 10-digit mobile/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_trusted_drivers
              (driver_name, vehicle_type, phone_number, added_by)
            VALUES ('Bad Format', 'auto', '12345', ${adder})
          `,
          /permission denied/i
        );
        // added_by forgery and phone-in-name are rejected.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_trusted_drivers
              (driver_name, vehicle_type, phone_number, added_by)
            VALUES ('Forged', 'auto', '8765432109', ${host})
          `,
          /permission denied/i
        );
        await expectReject(
          (sp) => sp`
            SELECT * FROM public.add_shared_trusted_driver(
              'Call 98765 43210', 'auto', '8765432108')
          `,
          /check_shared_drivers_name_len/i
        );
        await clearAuth();

        // Plate columns are gone; phone is the identity (20261122).
        const plateCols = await tx<{ c: number }[]>`
          SELECT count(*)::int AS c FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'shared_trusted_drivers'
            AND column_name LIKE '%plate%'
        `;
        expect(plateCols[0].c).toBe(0);

        // --- 3b: votes: one per student, changeable, own-only -----------
        const voters = [
          await makeUser(11),
          await makeUser(12),
          await makeUser(13),
          await makeUser(14),
          await makeUser(15),
        ];
        // FRESH4: votes count toward the rating only from accounts at
        // least 7 days old; these voters are established students.
        await clearAuth();
        await tx`UPDATE auth.users
                 SET created_at = now() - interval '30 days'
                 WHERE id = ANY (${voters})`;
        await impersonate(voters[0]);
        await tx`
          INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
          VALUES (${driverId}, ${voters[0]}, 1)
        `;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
            VALUES (${driverId}, ${voters[0]}, 1)
          `,
          /duplicate key|unique/i
        );
        // Vote as another student is rejected by RLS.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
            VALUES (${driverId}, ${voters[1]}, 1)
          `,
          /row-level security/i
        );
        // Changing own vote works.
        await tx`
          UPDATE public.shared_driver_votes SET vote = -1
          WHERE driver_id = ${driverId} AND voter_id = ${voters[0]}
        `;
        await clearAuth();
        for (const voter of voters.slice(1, 4)) {
          await impersonate(voter);
          await tx`
            INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
            VALUES (${driverId}, ${voter}, 1)
          `;
          await clearAuth();
        }

        // 4 votes (3 up, 1 down): counts AND rating hidden server-side.
        await impersonate(voters[0]);
        const [below] = await tx<
          {
            upvotes: number | null;
            downvotes: number | null;
            vote_count: number | null;
            rating_percent: number | null;
            my_vote: number | null;
          }[]
        >`
          SELECT upvotes, downvotes, vote_count, rating_percent, my_vote
          FROM public.get_shared_trusted_drivers() WHERE id = ${driverId}
        `;
        expect(below).toMatchObject({
          upvotes: null,
          downvotes: null,
          vote_count: null,
          rating_percent: null,
          my_vote: -1,
        });
        // Individual vote rows: only own is readable.
        const visibleVotes = await tx`
          SELECT voter_id FROM public.shared_driver_votes
          WHERE driver_id = ${driverId}
        `;
        expect(visibleVotes.length).toBe(1);
        // Updating another student's vote touches 0 rows.
        const otherVote = await tx`
          UPDATE public.shared_driver_votes SET vote = 1
          WHERE driver_id = ${driverId} AND voter_id = ${voters[1]}
          RETURNING vote
        `;
        expect(otherVote.length).toBe(0);
        await clearAuth();

        // 5th vote reveals the rating: 4 up / 5 total = 80%.
        await impersonate(voters[4]);
        await tx`
          INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
          VALUES (${driverId}, ${voters[4]}, 1)
        `;
        const [above] = await tx<
          { vote_count: number; rating_percent: number | null }[]
        >`
          SELECT vote_count, rating_percent
          FROM public.get_shared_trusted_drivers() WHERE id = ${driverId}
        `;
        expect(above).toMatchObject({ vote_count: 5, rating_percent: 80 });
        // Directory output carries the canonical phone for signed-in
        // students to call, and no plate field.
        const [dirRow] = await tx<Record<string, unknown>[]>`
          SELECT * FROM public.get_shared_trusted_drivers()
          WHERE id = ${driverId}
        `;
        expect(dirRow.phone_number).toBe("9876543210");
        expect(Object.keys(dirRow).some((k) => k.includes("plate"))).toBe(
          false
        );
        await clearAuth();

        // Re-adding the same number (another format) after votes exist
        // returns the same driver and preserves its votes.
        await impersonate(adder);
        const [reAdded] = await tx<{ id: string; created: boolean }[]>`
          SELECT * FROM public.add_shared_trusted_driver(
            'Ravi Kumar', 'auto', '098765 43210')
        `;
        expect(reAdded).toEqual({ id: driverId, created: false });
        const [afterReAdd] = await tx<{ vote_count: number }[]>`
          SELECT vote_count FROM public.get_shared_trusted_drivers()
          WHERE id = ${driverId}
        `;
        expect(afterReAdd.vote_count).toBe(5);
        await clearAuth();

        // Moving a vote to another driver is rejected by the guard.
        await impersonate(adder);
        const [second] = await tx<{ id: string; created: boolean }[]>`
          SELECT * FROM public.add_shared_trusted_driver(
            'Suresh', 'share_auto', '7654321098')
        `;
        await clearAuth();
        await impersonate(voters[0]);
        await expectReject(
          (sp) => sp`
            UPDATE public.shared_driver_votes SET driver_id = ${second.id}
            WHERE driver_id = ${driverId} AND voter_id = ${voters[0]}
          `,
          /cannot be moved/i
        );
        await clearAuth();

        // --- 3c: reports insert/read own only ---------------------------
        await impersonate(voters[1]);
        await tx`
          INSERT INTO public.shared_driver_reports
            (driver_id, reporter_id, reason)
          VALUES (${driverId}, ${voters[1]}, 'Overcharged')
        `;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_reports
              (driver_id, reporter_id, reason)
            VALUES (${driverId}, ${voters[1]}, 'Again')
          `,
          /duplicate key|unique/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_reports
              (driver_id, reporter_id, reason)
            VALUES (${driverId}, ${voters[2]}, 'Forged report')
          `,
          /row-level security/i
        );
        await impersonate(voters[2]);
        const othersReports = await tx`
          SELECT id FROM public.shared_driver_reports
          WHERE driver_id = ${driverId}
        `;
        expect(othersReports.length).toBe(0);
        await clearAuth();

        // --- 3d: add cap (5/24h) + dedupe stays free -------------------
        const spammer = await makeUser(20);
        await impersonate(spammer);
        for (let i = 0; i < 5; i++) {
          await tx`
            SELECT * FROM public.add_shared_trusted_driver(
              ${"Driver " + i}, 'auto', ${"900000000" + i})
          `;
        }
        await expectReject(
          (sp) => sp`
            SELECT * FROM public.add_shared_trusted_driver(
              'Driver Six', 'auto', '9000000009')
          `,
          /Too many drivers added/i
        );
        // Dedupe still answers (probe cap is separate from the add cap),
        // but the listing was reported+hidden above and this caller is
        // not its adder, so no id leaks (20261127 oracle bound).
        const [stillDedupe] = await tx<{ id: string | null; created: boolean }[]>`
          SELECT * FROM public.add_shared_trusted_driver(
            'Ravi Kumar', 'auto', '+919876543210')
        `;
        expect(stillDedupe).toEqual({ id: null, created: false });
        await clearAuth();

        // --- 3e: hidden (moderated) driver leaves the directory ---------
        await tx`
          UPDATE public.shared_trusted_drivers SET is_hidden = true
          WHERE id = ${second.id}
        `;
        await impersonate(voters[0]);
        const dirAfterHide = await tx`
          SELECT id FROM public.get_shared_trusted_drivers()
          WHERE id = ${second.id}
        `;
        expect(dirAfterHide.length).toBe(0);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
            VALUES (${second.id}, ${voters[0]}, 1)
          `,
          /row-level security/i
        );
        await clearAuth();

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
