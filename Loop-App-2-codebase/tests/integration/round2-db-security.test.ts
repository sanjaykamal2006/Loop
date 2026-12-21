import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261117 round-2 DB/security majors:
 *
 *   M1  Join/create/message caps are append-only (rate_limits-backed):
 *       leave+rejoin, create+delete and send+delete do not refund quota.
 *   M2  Rolling renewal rejected: departure/expiry cannot move past
 *       created_at + 62 days; ride-intent depart_date past created + 60.
 *   M3  Direct-write bounds rejected (loops text, reactions size,
 *       trusted_vehicles cap/fare, push keys, reg_no/theme, phone
 *       format, emergency relation).
 *   M4  Email UPDATE to an external / plus-addressed address rejected;
 *       is_student_verified only for VIT-AP domains.
 *   M5  Zombie joins (expired/cancelled) rejected; cancelled-ride chat
 *       is read-only (insert rejected, member history still readable);
 *       host-removed member is auto-banned and cannot rejoin, while a
 *       self-leave can.
 *   Minors: participants_limit cannot drop below the roster; host
 *       hard-DELETE of a loop deletes nothing; get_expected_fares
 *       always includes the caller's own rows; board excludes past
 *       depart_dates.
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("Round-2 DB/security hardening (20261117)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 60_000;

  const uid = (n: number) =>
    `d1710000-0000-4000-8000-${String(n).padStart(12, "0")}`;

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

  it("enforces append-only caps, lifetime caps, bounds, bans and dead-ride guards", async () => {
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
            VALUES (${id}, ${"r2_user" + n + "@vitapstudent.ac.in"})
            ON CONFLICT (id) DO NOTHING
          `;
          await tx`
            INSERT INTO public.profiles (id, display_name, gender)
            VALUES (${id}, ${"R2 User " + n}, ${gender})
            ON CONFLICT (id) DO NOTHING
          `;
          return id;
        };

        const makeLoop = async (creator: string, destination = "Station") => {
          const [row] = await tx<{ id: string }[]>`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${creator}, ${destination}, 10, 'open',
                    now() + interval '1 hour', now() + interval '6 hours')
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

        // --- M1: leave + rejoin does not refund the join cap -------------
        const hoarder = await makeUser(1);
        const joinedLoops: string[] = [];
        for (let i = 0; i < 8; i++) {
          const host = await makeUser(100 + i);
          const loopId = await makeLoop(host, "Harvest " + i);
          joinedLoops.push(loopId);
          await tx`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${loopId}, ${hoarder})
          `;
        }
        // Leave everything (owner delete, no creator auth context: no ban).
        await tx`DELETE FROM public.loop_members WHERE user_id = ${hoarder}`;
        const ninthHost = await makeUser(108);
        const ninthLoop = await makeLoop(ninthHost, "Harvest 9");
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${ninthLoop}, ${hoarder})
          `,
          /Too many rides joined in the last 24 hours/i
        );
        // Rejoining a previously-left ride is equally capped.
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${joinedLoops[0]}, ${hoarder})
          `,
          /Too many rides joined in the last 24 hours/i
        );

        // --- M1: create + hard-delete does not refund the create cap -----
        const creator = await makeUser(2);
        const createdIds: string[] = [];
        for (let i = 0; i < 6; i++) {
          const loopId = await makeLoop(creator, "Spam " + i);
          createdIds.push(loopId);
          // Cancel so the 5-active quota is not what stops us.
          await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${loopId}`;
        }
        await tx`DELETE FROM public.loops WHERE id = ANY(${createdIds})`;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${creator}, 'Spam 7', 4, 'open',
                    now() + interval '1 hour', now() + interval '6 hours')
          `,
          /Too many rides created in the last 24 hours/i
        );

        // --- M1: send + delete does not refund the message cap -----------
        const chatHost = await makeUser(3);
        const chatter = await makeUser(4);
        const chatLoop = await makeLoop(chatHost, "Chatty");
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${chatLoop}, ${chatter})
        `;
        for (let i = 0; i < 30; i++) {
          await tx`
            INSERT INTO public.messages (loop_id, user_id, content)
            VALUES (${chatLoop}, ${chatter}, ${"msg " + i})
          `;
        }
        await tx`DELETE FROM public.messages WHERE user_id = ${chatter}`;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.messages (loop_id, user_id, content)
            VALUES (${chatLoop}, ${chatter}, 'one too many')
          `,
          /Sending too fast/i
        );

        // --- M2: rolling renewal rejected ---------------------------------
        const renewHost = await makeUser(5);
        const renewLoop = await makeLoop(renewHost, "Renewable");
        await expectReject(
          (sp) => sp`
            UPDATE public.loops
            SET departure_time = now() + interval '90 days',
                expires_at = now() + interval '90 days' + interval '5 hours'
            WHERE id = ${renewLoop}
          `,
          /check_loops_expires_within_62d|check_loops_departure_within_62d|too far in the future/i
        );
        // Even a small step past the lifetime cap is rejected...
        await expectReject(
          (sp) => sp`
            UPDATE public.loops
            SET expires_at = created_at + interval '63 days'
            WHERE id = ${renewLoop}
          `,
          /check_loops_expires_within_62d|expiry is too far/i
        );
        // ...while rescheduling inside the lifetime still works.
        const moved = await tx`
          UPDATE public.loops
          SET departure_time = now() + interval '30 days',
              expires_at = now() + interval '30 days' + interval '5 hours'
          WHERE id = ${renewLoop} RETURNING id
        `;
        expect(moved.length).toBe(1);

        const intentUser = await makeUser(6);
        const [intent] = await tx<{ id: string }[]>`
          INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
          VALUES (${intentUser}, 'guntur', current_date + 1, now() + interval '3 days')
          RETURNING id
        `;
        await expectReject(
          (sp) => sp`
            UPDATE public.ride_intents
            SET depart_date = current_date + 90,
                expires_at = (current_date + 92)::timestamptz
            WHERE id = ${intent.id}
          `,
          /check_ride_intents_depart_within_60d|too far in the future/i
        );

        // --- M5: zombie joins rejected ------------------------------------
        const zombieHost = await makeUser(7);
        const zombieRider = await makeUser(8);
        const [expiredLoop] = await tx<{ id: string }[]>`
          INSERT INTO public.loops
            (creator_id, destination, participants_limit, status, departure_time, expires_at)
          VALUES (${zombieHost}, 'Old Ride', 4, 'open',
                  now() - interval '10 hours', now() - interval '5 hours')
          RETURNING id
        `;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${expiredLoop.id}, ${zombieRider})
          `,
          /already expired/i
        );
        const cancelledLoop = await makeLoop(zombieHost, "Cancelled Ride");
        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${cancelledLoop}`;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${cancelledLoop}, ${zombieRider})
          `,
          /ended or is closed/i
        );

        // --- M5: cancelled chat is read-only, history readable ------------
        const deadChatHost = await makeUser(9);
        const deadChatRider = await makeUser(10);
        const deadChatLoop = await makeLoop(deadChatHost, "Dead Chat");
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${deadChatLoop}, ${deadChatRider})
        `;
        await tx`
          INSERT INTO public.messages (loop_id, user_id, content)
          VALUES (${deadChatLoop}, ${deadChatRider}, 'before cancel')
        `;
        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${deadChatLoop}`;
        await expectReject(
          (sp) => sp`
            INSERT INTO public.messages (loop_id, user_id, content)
            VALUES (${deadChatLoop}, ${deadChatRider}, 'after cancel')
          `,
          /read-only/i
        );
        await impersonate(deadChatRider);
        const history = await tx`
          SELECT id FROM public.messages WHERE loop_id = ${deadChatLoop}
        `;
        expect(history.length).toBe(1);
        await clearAuth();

        // --- M5: kicked member auto-banned; self-leave is not -------------
        const kickHost = await makeUser(11);
        const kicked = await makeUser(12);
        const leaver = await makeUser(13);
        const kickLoop = await makeLoop(kickHost, "Kick Ride");
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id) VALUES
            (${kickLoop}, ${kicked}), (${kickLoop}, ${leaver})
        `;
        // Host removes the kicked member through the app's exact path
        // (authenticated DELETE on loop_members): must auto-ban.
        await impersonate(kickHost);
        const removed = await tx`
          DELETE FROM public.loop_members
          WHERE loop_id = ${kickLoop} AND user_id = ${kicked}
          RETURNING user_id
        `;
        expect(removed.length).toBe(1);
        await clearAuth();
        const bans = await tx`
          SELECT user_id FROM public.loop_bans WHERE loop_id = ${kickLoop}
        `;
        expect(bans.map((b) => b.user_id)).toEqual([kicked]);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loop_members (loop_id, user_id)
            VALUES (${kickLoop}, ${kicked})
          `,
          /removed from this ride/i
        );
        // Self-leave: no ban, rejoin allowed.
        await impersonate(leaver);
        await tx`
          DELETE FROM public.loop_members
          WHERE loop_id = ${kickLoop} AND user_id = ${leaver}
        `;
        await clearAuth();
        const leaverBans = await tx`
          SELECT user_id FROM public.loop_bans
          WHERE loop_id = ${kickLoop} AND user_id = ${leaver}
        `;
        expect(leaverBans.length).toBe(0);
        const rejoined = await tx`
          INSERT INTO public.loop_members (loop_id, user_id)
          VALUES (${kickLoop}, ${leaver}) RETURNING user_id
        `;
        expect(rejoined.length).toBe(1);

        // --- Minor: participants_limit floor + hard-delete block ----------
        // Roster is host + leaver = 2.
        await expectReject(
          (sp) => sp`
            UPDATE public.loops SET participants_limit = 1 WHERE id = ${kickLoop}
          `,
          /below the current number of riders/i
        );
        const shrunk = await tx`
          UPDATE public.loops SET participants_limit = 2
          WHERE id = ${kickLoop} RETURNING id
        `;
        expect(shrunk.length).toBe(1);

        await impersonate(kickHost);
        // Hard DELETE privilege is revoked outright (not just RLS-filtered).
        await expectReject(
          (sp) => sp`DELETE FROM public.loops WHERE id = ${kickLoop} RETURNING id`,
          /permission denied/i
        );
        await clearAuth();
        const stillThere = await tx`
          SELECT id FROM public.loops WHERE id = ${kickLoop}
        `;
        expect(stillThere.length).toBe(1);

        // --- M4: email change + student-verified tightening ---------------
        const emailUser = await makeUser(14);
        await expectReject(
          (sp) => sp`
            UPDATE auth.users SET email = 'someone@gmail.com' WHERE id = ${emailUser}
          `,
          /not authorized/i
        );
        await expectReject(
          (sp) => sp`
            UPDATE auth.users
            SET email = 'r2_user14+alt@vitapstudent.ac.in'
            WHERE id = ${emailUser}
          `,
          /Plus-addressing/i
        );
        // Institutional change and unchanged-email writes still work.
        await tx`
          UPDATE auth.users SET email = 'r2_user14b@vitap.ac.in' WHERE id = ${emailUser}
        `;
        await tx`
          UPDATE auth.users SET email = 'r2_user14b@vitap.ac.in' WHERE id = ${emailUser}
        `;

        // Whitelisted external account cannot claim student verification.
        const founder = uid(15);
        await tx`
          INSERT INTO public.allowed_external_emails (email, description)
          VALUES ('r2-founder@example.com', 'Round-2 test whitelist entry')
          ON CONFLICT (email) DO NOTHING
        `;
        await tx`
          INSERT INTO auth.users (id, email)
          VALUES (${founder}, 'r2-founder@example.com')
          ON CONFLICT (id) DO NOTHING
        `;
        const [founderProfile] = await tx<{ is_student_verified: boolean }[]>`
          INSERT INTO public.profiles (id, display_name, is_student_verified)
          VALUES (${founder}, 'Founder', true)
          ON CONFLICT (id) DO UPDATE SET is_student_verified = true
          RETURNING is_student_verified
        `;
        expect(founderProfile.is_student_verified).toBe(false);
        // VIT-AP account keeps it.
        const [studentProfile] = await tx<{ is_student_verified: boolean }[]>`
          UPDATE public.profiles SET is_student_verified = true
          WHERE id = ${emailUser} RETURNING is_student_verified
        `;
        expect(studentProfile.is_student_verified).toBe(true);

        // --- M3: direct-write bounds ---------------------------------------
        const boundsUser = await makeUser(16);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops
              (creator_id, destination, participants_limit, status, departure_time, expires_at)
            VALUES (${boundsUser}, ${"x".repeat(121)}, 4, 'open',
                    now() + interval '1 hour', now() + interval '6 hours')
          `,
          /check_loops_destination_len/i
        );
        await expectReject(
          (sp) => sp`
            INSERT INTO public.loops
              (creator_id, destination, purpose, participants_limit, status, departure_time, expires_at)
            VALUES (${boundsUser}, 'Station', ${"p".repeat(65)}, 4, 'open',
                    now() + interval '1 hour', now() + interval '6 hours')
          `,
          /check_loops_purpose_len/i
        );

        const boundsLoop = await makeLoop(boundsUser, "Bounds Ride");
        await expectReject(
          (sp) => sp`
            INSERT INTO public.messages (loop_id, user_id, content, reactions)
            VALUES (${boundsLoop}, ${boundsUser}, 'hi',
                    jsonb_build_object('x', repeat('a', 5000)))
          `,
          /check_messages_reactions_size/i
        );

        for (let i = 0; i < 20; i++) {
          await tx`
            INSERT INTO public.trusted_vehicles
              (user_id, driver_name, phone_number, vehicle_type)
            VALUES (${boundsUser}, ${"Driver " + i}, '9876543210', 'auto')
          `;
        }
        await expectReject(
          (sp) => sp`
            INSERT INTO public.trusted_vehicles
              (user_id, driver_name, phone_number, vehicle_type)
            VALUES (${boundsUser}, 'Driver 21', '9876543210', 'auto')
          `,
          /Too many trusted vehicles/i
        );
        const fareUser = await makeUser(17);
        await expectReject(
          (sp) => sp`
            INSERT INTO public.trusted_vehicles
              (user_id, driver_name, phone_number, vehicle_type, expected_fare)
            VALUES (${fareUser}, 'Pricey', '9876543210', 'auto', 100001)
          `,
          /check_trusted_vehicles_expected_fare_range/i
        );

        await expectReject(
          (sp) => sp`
            INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth)
            VALUES (${boundsUser}, 'https://fcm.googleapis.com/fcm/send/r2',
                    ${"k".repeat(257)}, 'authkey')
          `,
          /check_push_subscription_keys_len/i
        );

        await expectReject(
          (sp) => sp`
            UPDATE public.profiles SET reg_no = ${"R".repeat(33)}
            WHERE id = ${boundsUser}
          `,
          /check_profiles_reg_no_len/i
        );
        await expectReject(
          (sp) => sp`
            UPDATE public.profiles SET theme = 'neon' WHERE id = ${boundsUser}
          `,
          /check_profiles_theme_valid/i
        );

        await expectReject(
          (sp) => sp`
            INSERT INTO public.profile_contacts (user_id, phone_number)
            VALUES (${boundsUser}, '123')
          `,
          /check_profile_contacts_phone_format/i
        );
        await tx`
          INSERT INTO public.profile_contacts (user_id, phone_number)
          VALUES (${boundsUser}, '9876543210')
        `;

        await expectReject(
          (sp) => sp`
            INSERT INTO public.emergency_contacts (user_id, name, phone, relation)
            VALUES (${boundsUser}, 'Mom', '9876543210', ${"r".repeat(51)})
          `,
          /check_emergency_contact_relation_len/i
        );

        // --- Minor: board excludes past depart_dates -----------------------
        const boardUser = await makeUser(18);
        await tx`
          INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
          VALUES (${boardUser}, 'pastville-r2', current_date - 1, now() + interval '2 days')
        `;
        await tx`
          INSERT INTO public.ride_intents (user_id, destination_key, depart_date, expires_at)
          VALUES (${boardUser}, 'futureville-r2', current_date + 1, now() + interval '3 days')
        `;
        await impersonate(boardUser);
        const board = await tx<{ destination_key: string }[]>`
          SELECT destination_key FROM public.get_ride_intent_board()
        `;
        await clearAuth();
        const boardKeys = board.map((r) => r.destination_key);
        expect(boardKeys).not.toContain("pastville-r2");
        expect(boardKeys).toContain("futureville-r2");

        // --- Minor: fare board always includes caller's own rows -----------
        const fareOwner = await makeUser(19);
        const [ownFare] = await tx<{ id: string }[]>`
          INSERT INTO public.expected_fares
            (user_id, from_location, to_location, expected_fare, vehicle_type)
          VALUES (${fareOwner}, 'Campus', 'Old Place', 100, 'auto')
          RETURNING id
        `;
        // 200 newer rows from 10 other users (20 each = per-user cap).
        const fillerIds: string[] = [];
        for (let i = 0; i < 10; i++) {
          fillerIds.push(await makeUser(200 + i));
        }
        await tx`
          INSERT INTO public.expected_fares
            (user_id, from_location, to_location, expected_fare, vehicle_type)
          SELECT u.id, 'Campus', 'Place ' || g, 100, 'auto'
          FROM unnest(${fillerIds}::uuid[]) AS u(id)
          CROSS JOIN generate_series(1, 20) AS g
        `;
        await impersonate(fareOwner);
        const fares = await tx<{ id: string }[]>`
          SELECT id FROM public.get_expected_fares()
        `;
        await clearAuth();
        expect(fares.map((f) => f.id)).toContain(ownFare.id);
        expect(fares.length).toBe(201);

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
