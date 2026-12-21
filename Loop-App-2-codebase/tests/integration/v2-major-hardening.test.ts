import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261116 V2 major hardening:
 *
 *   N1  loops.expires_at/departure_time/status are bounded: year-9999
 *       expiry, far-future departure, and bogus status are rejected; the
 *       app's own shape (expires = departure + 5h) still works; a missing
 *       departure_time is derived instead of staying NULL (unpurgeable);
 *       reactivating a cancelled ride is rejected (20261118).
 *   N2  Female-only reactivation sequence (cancel -> member changes gender
 *       away from female -> reopen) is blocked by the female-only guard;
 *       reopening stays blocked even after removing that member, because
 *       terminal rides cannot be resurrected (20261118).
 *   N3  ride_intents / expected_fares direct writes are bounded: phone-like
 *       or unnormalized destination_key, over-long text, far-future
 *       expiry/date, out-of-range fares, and per-user caps are rejected.
 *   N4  Avatar object cap per user, and account-deletion erasure matches
 *       the 'avatars/<uid>-...' shape and owner-only objects.
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("V2 major hardening (20261116)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 30_000;

  const host = "d1611111-1111-4111-8111-111111111111";
  const host2 = "d1612222-2222-4222-8222-222222222222";
  const femaleHost = "d1613333-3333-4333-8333-333333333333";
  const rider = "d1614444-4444-4444-8444-444444444444";
  const intentUser = "d1615555-5555-4555-8555-555555555555";
  const fareUser = "d1616666-6666-4666-8666-666666666666";
  const avatarUser = "d1617777-7777-4777-8777-777777777777";
  const otherAvatarUser = "d1618888-8888-4888-8888-888888888888";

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

  it("bounds loop lifecycle fields, blocks female-only reactivation, and caps direct-write tables", async () => {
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

        // Seeds run as connection owner (bypasses RLS; triggers still run).
        await tx`
          INSERT INTO auth.users (id, email) VALUES
            (${host}, 'v2_host@vitapstudent.ac.in'),
            (${host2}, 'v2_host2@vitapstudent.ac.in'),
            (${femaleHost}, 'v2_fhost@vitapstudent.ac.in'),
            (${rider}, 'v2_rider@vitapstudent.ac.in'),
            (${intentUser}, 'v2_intent@vitapstudent.ac.in'),
            (${fareUser}, 'v2_fare@vitapstudent.ac.in'),
            (${avatarUser}, 'v2_avatar@vitapstudent.ac.in'),
            (${otherAvatarUser}, 'v2_avatar2@vitapstudent.ac.in')
          ON CONFLICT (id) DO NOTHING
        `;
        await tx`
          INSERT INTO public.profiles (id, display_name, gender, reg_no) VALUES
            (${host}, 'V2 Host', 'male', 'V2-001'),
            (${host2}, 'V2 Host Two', 'male', 'V2-002'),
            (${femaleHost}, 'V2 Female Host', 'female', 'V2-003'),
            (${rider}, 'V2 Rider', 'female', 'V2-004'),
            (${intentUser}, 'V2 Intent', 'male', 'V2-005'),
            (${fareUser}, 'V2 Fare', 'male', 'V2-006')
          ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, gender = EXCLUDED.gender
        `;

        // --- N1: the app's own shape still works -------------------------
        const [legit] = await tx<{ id: string }[]>`
          INSERT INTO public.loops (creator_id, destination, participants_limit, status, departure_time, expires_at)
          VALUES (${host}, 'Station', 4, 'open', now() + interval '1 hour', now() + interval '6 hours')
          RETURNING id
        `;
        expect(legit.id).toBeTruthy();

        // Year-9999 expiry on insert and on update.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${host}, 'Forever Town', 4, 'open', now() + interval '1 hour', '9999-01-01T00:00:00Z')
          `,
          /check_loops_expires_bounded|expiry is too far/i
        );
        await expectReject(
          (sp) => sp`
            UPDATE public.loops SET expires_at = '9999-01-01T00:00:00Z' WHERE id = ${legit.id}
          `,
          /check_loops_expires_bounded|expiry is too far/i
        );

        // Far-future departure (expiry kept consistent, horizon catches it).
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${host}, 'Next Year', 4, 'open', now() + interval '90 days', now() + interval '90 days' + interval '5 hours')
          `,
          /too far in the future/i
        );

        // Bogus status.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${host}, 'Bogus Status', 4, 'banana', now() + interval '1 hour', now() + interval '6 hours')
          `,
          /check_loops_status_valid/i
        );

        // Missing departure_time is derived from expires_at - 5h, not NULL.
        const [derived] = await tx<{ departure_time: Date | null }[]>`
          INSERT INTO public.loops (creator_id, destination, participants_limit, status, expires_at)
          VALUES (${host2}, 'Derived Departure', 4, 'open', now() + interval '3 hours')
          RETURNING departure_time
        `;
        expect(derived.departure_time).not.toBeNull();

        // Reactivating a cancelled ride is rejected outright (20261118:
        // terminal rides cannot be resurrected at all).
        const [expired] = await tx<{ id: string }[]>`
          INSERT INTO public.loops (creator_id, destination, participants_limit, status, departure_time, expires_at)
          VALUES (${host2}, 'Old Ride', 4, 'open', now() - interval '10 hours', now() - interval '5 hours')
          RETURNING id
        `;
        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${expired.id}`;
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'open' WHERE id = ${expired.id}`,
          /cannot be reopened/i
        );

        // --- N2: cancel -> gender flip -> reactivate is blocked ----------
        const [femaleLoop] = await tx<{ id: string }[]>`
          INSERT INTO public.loops (creator_id, destination, participants_limit, status, is_female_only, departure_time, expires_at)
          VALUES (${femaleHost}, 'Mall', 4, 'open', true, now() + interval '2 hours', now() + interval '7 hours')
          RETURNING id
        `;
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${femaleLoop.id}, ${rider})
          ON CONFLICT DO NOTHING
        `;

        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${femaleLoop.id}`;
        // Allowed while the ride is not live (existing gender guard).
        await tx`UPDATE public.profiles SET gender = 'male' WHERE id = ${rider}`;

        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'open' WHERE id = ${femaleLoop.id}`,
          /Cannot reopen this female-only ride/i
        );

        // Even after removing the non-female member, a cancelled ride
        // cannot be reopened (20261118); create a new ride instead.
        await tx`
          DELETE FROM public.loop_members
          WHERE loop_id = ${femaleLoop.id} AND user_id = ${rider}
        `;
        await expectReject(
          (sp) => sp`UPDATE public.loops SET status = 'open' WHERE id = ${femaleLoop.id}`,
          /cannot be reopened/i
        );

        // --- N3: ride_intents direct-write bounds -------------------------
        const tomorrow = new Date(Date.now() + 86400000).toISOString().split("T")[0];

        // Phone number broadcast as destination_key.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
            VALUES (${intentUser}, '9876543210', ${tomorrow}::date, now() + interval '3 days')
          `,
          /check_ride_intents_destination_key/i
        );
        // Unnormalized key bypassing RPC lower/trim.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
            VALUES (${intentUser}, 'Vijayawada', ${tomorrow}::date, now() + interval '3 days')
          `,
          /check_ride_intents_destination_key/i
        );
        // Over-long destination and note.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
            VALUES (${intentUser}, ${"a".repeat(81)}, ${tomorrow}::date, now() + interval '3 days')
          `,
          /check_ride_intents_destination_key/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, note, expires_at)
            VALUES (${intentUser}, 'guntur', ${tomorrow}::date, ${"n".repeat(281)}, now() + interval '3 days')
          `,
          /check_ride_intents_note_len/i
        );
        // Far-future expiry for a near date (permanent board entry).
        await expectReject(
          (sp) => sp`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
            VALUES (${intentUser}, 'guntur', ${tomorrow}::date, now() + interval '365 days')
          `,
          /check_ride_intents_expires_bounded/i
        );
        // Far-future depart_date with a consistent expiry (horizon trigger).
        await expectReject(
          (sp) => sp`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
            VALUES (${intentUser}, 'guntur', (current_date + 90), (current_date + 92)::timestamptz)
          `,
          /too far in the future/i
        );

        // Per-user active cap: 20 pass, the 21st is rejected.
        for (let i = 1; i <= 20; i++) {
          await tx`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
            VALUES (${intentUser}, ${"dest-" + i}, ${tomorrow}::date, now() + interval '3 days')
          `;
        }
        await expectReject(
          (sp) => sp`
            INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
            VALUES (${intentUser}, 'dest-21', ${tomorrow}::date, now() + interval '3 days')
          `,
          /Too many active ride wants/i
        );
        // Re-posting an existing intent through the RPC at the cap dedups
        // instead of erroring.
        await tx`SELECT set_config('request.jwt.claim.sub', ${intentUser}, true)`;
        await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
        await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${intentUser}::text, 'role', 'authenticated')::text, true)`;
        await tx`SET LOCAL ROLE authenticated`;
        const [repost] = await tx<{ c: number }[]>`
          SELECT public.post_ride_intent('dest-1', ${tomorrow}::date, NULL, NULL) AS c
        `;
        expect(Number(repost.c)).toBe(1);
        await tx`RESET ROLE`;

        // --- N3: expected_fares direct-write bounds -----------------------
        await expectReject(
          (sp) => sp`
            INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareUser}, 'Campus', 'Station', -50, 'auto')
          `,
          /check_expected_fares_fare_range/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareUser}, 'Campus', 'Station', 100001, 'auto')
          `,
          /check_expected_fares_fare_range/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareUser}, 'Campus', ${"x".repeat(121)}, 100, 'auto')
          `,
          /check_expected_fares_locations_len/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareUser}, 'Campus', 'Station', 100, 'rocket')
          `,
          /check_expected_fares_vehicle_type/i
        );

        // created_at is server-forced (cannot pin a fare by backdating).
        const [fare] = await tx<{ created_at: Date }[]>`
          INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare, vehicle_type, created_at)
          VALUES (${fareUser}, 'Campus', 'Station', 100, 'auto', '2000-01-01T00:00:00Z')
          RETURNING created_at
        `;
        expect(new Date(fare.created_at).getTime()).toBeGreaterThan(Date.now() - 60_000);

        // Per-user cap: 19 more pass (20 total), the 21st is rejected.
        for (let i = 2; i <= 20; i++) {
          await tx`
            INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareUser}, 'Campus', ${"Place " + i}, 100, 'auto')
          `;
        }
        await expectReject(
          (sp) => sp`
            INSERT INTO public.expected_fares (user_id, from_location, to_location, expected_fare, vehicle_type)
            VALUES (${fareUser}, 'Campus', 'Place 21', 100, 'auto')
          `,
          /Too many expected-fare entries/i
        );

        // --- N4: avatar object cap + erasure shapes -----------------------
        for (let i = 1; i <= 20; i++) {
          await tx`
            INSERT INTO storage.objects (bucket_id, name)
            VALUES ('avatars', ${avatarUser + "-" + i + ".webp"})
          `;
        }
        await expectReject(
          (sp) => sp`
            INSERT INTO storage.objects (bucket_id, name)
            VALUES ('avatars', ${avatarUser + "-21.webp"})
          `,
          /Too many avatar uploads/i
        );

        await tx`
          INSERT INTO storage.objects (bucket_id, name, owner) VALUES
            ('avatars', ${"avatars/" + otherAvatarUser + "-1.webp"}, NULL),
            ('avatars', 'unprefixed-name.webp', ${otherAvatarUser}),
            ('avatars', ${host + "-keep.webp"}, NULL)
        `;
        await tx`SELECT public.tools_delete_user_assets(${otherAvatarUser})`;
        const remaining = await tx<{ name: string }[]>`
          SELECT name FROM storage.objects
          WHERE bucket_id = 'avatars'
            AND (name LIKE ${"%" + otherAvatarUser + "%"} OR name = 'unprefixed-name.webp')
        `;
        expect(remaining.length).toBe(0);
        const kept = await tx`
          SELECT name FROM storage.objects
          WHERE bucket_id = 'avatars' AND name = ${host + "-keep.webp"}
        `;
        expect(kept.length).toBe(1);

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
