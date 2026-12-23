import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261118 round-3 DB/security majors:
 *
 *   1. Service-role system notice (user_id IS NULL) can be inserted into a
 *      cancelled loop (account deletion); an authenticated NULL-user
 *      insert is still denied by RLS.
 *   2. Terminal rides cannot be resurrected (cancelled/ended/completed ->
 *      live rejected) or relabelled (cancelled -> ended rejected;
 *      ended -> cancelled stays allowed).
 *   3. status_changed_at is server-forced; co-member profile visibility
 *      ends 7 days after the status change even with a future expires_at,
 *      and cancelled rides / long-expired-then-ended rides confer none.
 *   4. Fare delete+recreate churn hits the append-only daily cap;
 *      purge_old_data() deletes fares older than 30 days.
 *      (Ride-wants sections removed with the feature in 20261126.)
 *   5. Phone numbers hidden far from departure (round 5, 20261121,
 *      supersedes the 48h rule: mutual phone_shared consent AND within
 *      2h before departure; get_loop_contacts + profile_contacts RLS).
 *   6. A banned user can SELECT their own ban row, not others'.
 *   7. Board returns note and always includes the caller's own groups
 *      beyond LIMIT 20.
 *   8. avatar_url must match the own-storage public avatars shape.
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("Round-3 DB/security hardening (20261118)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d1810000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  it("enforces system notices, terminal rides, profile window, churn caps, phone window, bans, board and avatar shape", async () => {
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

        const makeUser = async (n: number, gender = "male") => {
          const id = uid(n);
          await tx`
            INSERT INTO auth.users (id, email)
            VALUES (${id}, ${"r3_user" + n + "@vitapstudent.ac.in"})
            ON CONFLICT (id) DO NOTHING
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"R3 User " + n}, ${gender})
            ON CONFLICT (id) DO NOTHING
          `;
          return id;
        };

        const makeLoop = async (
          creator: string,
          destination = "Station",
          departureHours = 1
        ) => {
          const [row] = await tx<{ id: string }[]>`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${creator}, ${destination}, 10, 'open',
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
        const canView = async (viewer: string, target: string) => {
          await impersonate(viewer);
          const [row] = await tx<{ v: boolean }[]>`
            SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id = ${target}) AS v
          `;
          await clearAuth();
          return row.v;
        };

        // --- 1: system notice into a cancelled loop -----------------------
        const noticeHost = await makeUser(1);
        const noticeRider = await makeUser(2);
        const noticeLoop = await makeLoop(noticeHost, "Notice Ride");
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${noticeLoop}, ${noticeRider})
        `;
        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${noticeLoop}`;
        // Owner/service-role path (account deletion): NULL user is allowed.
        const notice = await tx`
          INSERT INTO public.messages (loop_id, user_id, content)
          VALUES (${noticeLoop}, NULL, 'A rider deleted their account.')
          RETURNING id
        `;
        expect(notice.length).toBe(1);
        // Authenticated clients cannot forge a system notice: RLS
        // requires auth.uid() = user_id, and NULL never matches.
        await impersonate(noticeRider);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.messages (loop_id, user_id, content)
            VALUES (${noticeLoop}, NULL, 'forged system notice')
          `,
          /row-level security/i
        );
        await clearAuth();

        // --- 2: terminal rides cannot be resurrected or relabelled -------
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'open' WHERE id = ${noticeLoop}`,
          /cannot be reopened/i
        );
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'ended' WHERE id = ${noticeLoop}`,
          /cannot be relabelled/i
        );

        const termHost = await makeUser(3);
        const endedLoop = await makeLoop(termHost, "Ended Ride");
        await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${endedLoop}`;
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'open' WHERE id = ${endedLoop}`,
          /cannot be reopened/i
        );
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'completed' WHERE id = ${endedLoop}`,
          /cannot be relabelled/i
        );
        // ended -> cancelled is allowed (only removes visibility).
        const relabelled = await tx`
          UPDATE public.loops SET status = 'cancelled' WHERE id = ${endedLoop} RETURNING id
        `;
        expect(relabelled.length).toBe(1);

        const completedLoop = await makeLoop(termHost, "Completed Ride");
        await tx`UPDATE public.loops SET status = 'completed' WHERE id = ${completedLoop}`;
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'active' WHERE id = ${completedLoop}`,
          /cannot be reopened/i
        );

        // --- 3a: status_changed_at is server-forced -----------------------
        const [forged] = await tx<{ status_changed_at: Date }[]>`
          INSERT INTO public.loops
            (creator_id, destination, participants_limit, status, departure_time, expires_at, status_changed_at)
          VALUES (${termHost}, 'Forged Timestamp', 4, 'open',
                  now() + interval '1 hour', now() + interval '6 hours',
                  now() - interval '30 days')
          RETURNING status_changed_at
        `;
        expect(new Date(forged.status_changed_at).getTime()).toBeGreaterThan(
          Date.now() - 60_000
        );
        // A client PATCH of status_changed_at alone is overwritten.
        const [patched] = await tx<{ status_changed_at: Date }[]>`
          UPDATE public.loops
          SET status_changed_at = now() - interval '30 days'
          WHERE destination = 'Forged Timestamp'
          RETURNING status_changed_at
        `;
        expect(new Date(patched.status_changed_at).getTime()).toBeGreaterThan(
          Date.now() - 60_000
        );

        // --- 3b: direct profile reads are self-only, cancelled or not ------
        const cancelHost = await makeUser(4);
        const riderA = await makeUser(5);
        const riderB = await makeUser(6);
        const cancelLoop = await makeLoop(cancelHost, "Cancel Profile Ride");
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id) VALUES
            (${cancelLoop}, ${riderA}), (${cancelLoop}, ${riderB})
        `;
        expect(await canView(riderA, riderB)).toBe(false); // direct profiles self-only (20261133)
        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${cancelLoop}`;
        expect(await canView(riderA, riderB)).toBe(false);
        // cancelled -> ended is rejected, so visibility cannot revive.
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'ended' WHERE id = ${cancelLoop}`,
          /cannot be relabelled/i
        );
        expect(await canView(riderA, riderB)).toBe(false);

        // --- 3c: no direct-profile window even inside old 7d window ---------
        const windowHost = await makeUser(7);
        const windowA = await makeUser(8);
        const windowB = await makeUser(9);
        // Departs in 30 days: expires_at is far in the future.
        const windowLoop = await makeLoop(windowHost, "Window Ride", 24 * 30);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id) VALUES
            (${windowLoop}, ${windowA}), (${windowLoop}, ${windowB})
        `;
        await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${windowLoop}`;
        // Inside the 7-day window right after ending.
        expect(await canView(windowA, windowB)).toBe(false); // direct profiles self-only (20261133)
        // Simulate 8 days passing since the status change (the trigger
        // rightly forbids forging this through a normal update).
        await tx`ALTER TABLE public.loops DISABLE TRIGGER trg_guard_loops_lifecycle`;
        await tx`
          UPDATE public.loops
          SET status_changed_at = now() - interval '8 days'
          WHERE id = ${windowLoop}
        `;
        await tx`ALTER TABLE public.loops ENABLE TRIGGER trg_guard_loops_lifecycle`;
        // expires_at is still ~30 days out, but visibility is over.
        expect(await canView(windowA, windowB)).toBe(false);

        // --- 3d: ending a long-expired ride does not revive direct reads ----
        const staleHost = await makeUser(10);
        const staleA = await makeUser(11);
        const staleB = await makeUser(12);
        const staleLoop = await makeLoop(staleHost, "Stale Ride");
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id) VALUES
            (${staleLoop}, ${staleA}), (${staleLoop}, ${staleB})
        `;
        await tx`
          UPDATE public.loops
          SET departure_time = now() - interval '10 days',
              expires_at = now() - interval '10 days' + interval '5 hours'
          WHERE id = ${staleLoop}
        `;
        expect(await canView(staleA, staleB)).toBe(false);
        await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${staleLoop}`;
        expect(await canView(staleA, staleB)).toBe(false);

        // --- 4a: fare delete+recreate churn hits the append-only cap ------
        const fareChurner = await makeUser(13);
        for (let i = 0; i < 20; i++) {
          await tx`
            INSERT INTO public.expected_fares
              (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareChurner}, 'Campus', ${"Churn " + i}, 100, 'auto')
          `;
        }
        await tx`DELETE FROM public.expected_fares WHERE user_id = ${fareChurner}`;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.expected_fares
              (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareChurner}, 'Campus', 'Churn Again', 100, 'auto')
          `,
          /posted in the last 24 hours/i
        );

        // --- 5: phone hidden until mutual consent + 2h window ----------
        const phoneHost = await makeUser(16);
        const phoneRider = await makeUser(17);
        const phoneLoop = await makeLoop(phoneHost, "Phone Ride", 72);
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${phoneLoop}, ${phoneRider})
        `;
        await tx`
          INSERT INTO public.profile_contacts (user_id, phone_number) VALUES
            (${phoneHost}, '9812345670'), (${phoneRider}, '9812345671')
        `;
        await impersonate(phoneRider);
        const farContacts = await tx`
          SELECT user_id FROM public.get_loop_contacts(${phoneLoop})
        `;
        expect(farContacts.length).toBe(0);
        const farDirect = await tx`
          SELECT user_id FROM public.profile_contacts
          WHERE user_id IN (${phoneHost}, ${phoneRider})
        `;
        // Own row only; the host's number is not exposed yet.
        expect(farDirect.map((r) => r.user_id)).toEqual([phoneRider]);
        await clearAuth();

        // Move departure inside the old 48h bound but outside the 2h
        // window, and opt both members in: still hidden (timing gate).
        await tx`
          UPDATE public.loops
          SET departure_time = now() + interval '24 hours',
              expires_at = now() + interval '29 hours'
          WHERE id = ${phoneLoop}
        `;
        await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${phoneLoop}
        `;
        await impersonate(phoneRider);
        const earlyContacts = await tx`
          SELECT user_id FROM public.get_loop_contacts(${phoneLoop})
        `;
        expect(earlyContacts.length).toBe(0);
        await clearAuth();

        // Move departure inside 2 hours. Moving it earlier resets phone
        // consent (20261125 M1), so both members re-opt-in against the
        // new time before mutual sharers see each other.
        await tx`
          UPDATE public.loops
          SET departure_time = now() + interval '1 hour',
              expires_at = now() + interval '6 hours'
          WHERE id = ${phoneLoop}
        `;
        await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id = ${phoneLoop}
        `;
        await impersonate(phoneRider);
        const nearContacts = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.get_loop_contacts(${phoneLoop})
        `;
        expect(nearContacts.map((r) => r.user_id).sort()).toEqual(
          [phoneHost, phoneRider].sort()
        );
        const nearDirect = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.profile_contacts
          WHERE user_id IN (${phoneHost}, ${phoneRider})
        `;
        expect(nearDirect.map((r) => r.user_id).sort()).toEqual(
          [phoneHost, phoneRider].sort()
        );
        await clearAuth();

        // --- 6: banned user sees own ban, not others' ---------------------
        const banHost = await makeUser(18);
        const bannedA = await makeUser(19);
        const bannedB = await makeUser(20);
        const banStranger = await makeUser(21);
        const banLoop = await makeLoop(banHost, "Ban Ride");
        await tx`
          INSERT INTO public.loop_bans (loop_id, user_id, banned_by) VALUES
            (${banLoop}, ${bannedA}, ${banHost}),
            (${banLoop}, ${bannedB}, ${banHost})
        `;
        await impersonate(bannedA);
        const ownBans = await tx<{ user_id: string }[]>`
          SELECT user_id FROM public.loop_bans WHERE loop_id = ${banLoop}
        `;
        expect(ownBans.map((r) => r.user_id)).toEqual([bannedA]);
        await impersonate(banStranger);
        const strangerBans = await tx`
          SELECT user_id FROM public.loop_bans WHERE loop_id = ${banLoop}
        `;
        expect(strangerBans.length).toBe(0);
        await impersonate(banHost);
        const hostBans = await tx`
          SELECT user_id FROM public.loop_bans WHERE loop_id = ${banLoop}
        `;
        expect(hostBans.length).toBe(2);
        await clearAuth();

        // --- 8: avatar_url own-storage shape ------------------------------
        const avatarUser = await makeUser(22);
        await expectReject(
          (sp) => sp`
            UPDATE public.profiles
            SET avatar_url = 'https://tracker.example/pixel.png'
            WHERE id = ${avatarUser}
          `,
          /check_profiles_avatar_url_own_storage/i
        );
        // Round 4 tightened the shape to the owner's own object: legacy
        // own public URL and bare own path both pass.
        await tx`
          UPDATE public.profiles
          SET avatar_url = 'https://example.supabase.co/storage/v1/object/public/avatars/' || ${avatarUser}::text || '-1.webp'
          WHERE id = ${avatarUser}
        `;
        await tx`
          UPDATE public.profiles
          SET avatar_url = ${avatarUser}::text || '-1712345678901.webp'
          WHERE id = ${avatarUser}
        `;
        await tx`
          UPDATE public.profiles SET avatar_url = NULL WHERE id = ${avatarUser}
        `;

        // --- 4c: purge removes old fares ----------------------------------
        const purgeUser = await makeUser(23);
        // Seed a 31-day-old fare (created_at is server-forced, so the
        // force trigger is disabled to simulate an aged row).
        await tx`ALTER TABLE public.expected_fares DISABLE TRIGGER trg_force_server_timestamp`;
        const [oldFare] = await tx<{ id: string }[]>`
          INSERT INTO public.expected_fares
            (user_id, from_location, to_location, expected_fare, vehicle_type, created_at)
          VALUES (${purgeUser}, 'Campus', 'Old Place', 100, 'auto', now() - interval '31 days')
          RETURNING id
        `;
        await tx`ALTER TABLE public.expected_fares ENABLE TRIGGER trg_force_server_timestamp`;
        const [keptFare] = await tx<{ id: string }[]>`
          INSERT INTO public.expected_fares
            (user_id, from_location, to_location, expected_fare, vehicle_type)
          VALUES (${purgeUser}, 'Campus', 'New Place', 100, 'auto')
          RETURNING id
        `;

        await tx`SELECT public.purge_old_data()`;

        const faresLeft = await tx<{ id: string }[]>`
          SELECT id FROM public.expected_fares WHERE user_id = ${purgeUser}
        `;
        expect(faresLeft.map((r) => r.id)).toEqual([keptFare.id]);
        expect(oldFare.id).not.toBe(keptFare.id);

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
