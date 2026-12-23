import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261115 enumeration / profile-privacy hardening:
 *
 *   1. Non-members can only see LIVE rides and their rosters — cancelled,
 *      ended, and expired rides (and female-only rides for non-female
 *      callers) are no longer enumerable. Creator/members keep access.
 *   2. Co-member profile visibility expires 7 days after ride expiry;
 *      cancelled rides confer none. (Round 4: live-ride hosts are no
 *      longer full-row visible either; see round4-enumeration-avatars.)
 *   3. profiles.phone_number cannot be written back (legacy column forced
 *      NULL); the legitimate profile_contacts flow still works.
 *   4. avatar_url must be an own-storage public avatars URL (20261118);
 *      display_name must be non-empty.
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("enumeration & profile privacy (20261115)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 30_000;

  const stranger = "a5111111-1111-1111-1111-111111111111";
  const host = "b5222222-2222-2222-2222-222222222222";
  const rider = "c5333333-3333-3333-3333-333333333333";
  const oldRider = "d5444444-4444-4444-4444-444444444444";
  const recentRider = "e5555555-5555-5555-5555-555555555551";
  const femaleHost = "f5666666-6666-6666-6666-666666666666";

  const liveLoop = "a6000000-0000-0000-0000-000000000001";
  const cancelledLoop = "a6000000-0000-0000-0000-000000000002";
  const oldLoop = "a6000000-0000-0000-0000-000000000003";
  const recentLoop = "a6000000-0000-0000-0000-000000000004";
  const femaleLoop = "a6000000-0000-0000-0000-000000000005";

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

  it("bounds loop/roster/profile visibility and locks profiles.phone_number", async () => {
    await sql
      .begin(async (tx) => {
        // Seeds run as connection owner (bypasses RLS).
        await tx`
          INSERT INTO auth.users (id, email) VALUES
            (${stranger}, 'enum_stranger@vitapstudent.ac.in'),
            (${host}, 'enum_host@vitapstudent.ac.in'),
            (${rider}, 'enum_rider@vitapstudent.ac.in'),
            (${oldRider}, 'enum_old@vitapstudent.ac.in'),
            (${recentRider}, 'enum_recent@vitapstudent.ac.in'),
            (${femaleHost}, 'enum_fhost@vitapstudent.ac.in')
          ON CONFLICT (id) DO NOTHING
        `;
        await tx`
          INSERT INTO public.profiles (id, display_name, gender, reg_no) VALUES
            (${stranger}, 'Enum Stranger', 'male', 'ENUM-001'),
            (${host}, 'Enum Host', 'male', 'ENUM-002'),
            (${rider}, 'Enum Rider', 'male', 'ENUM-003'),
            (${oldRider}, 'Enum Old Rider', 'male', 'ENUM-004'),
            (${recentRider}, 'Enum Recent Rider', 'male', 'ENUM-005'),
            (${femaleHost}, 'Enum Female Host', 'female', 'ENUM-006')
          ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, gender = EXCLUDED.gender
        `;
        // Seed every ride live first (join guards reject members on
        // ended/cancelled rides), then age/close them below.
        await tx`
          INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, gender_preference, is_female_only, expires_at, departure_time) VALUES
            (${liveLoop}, ${host}, 'Live Dest', 4, 'open', 'any', false, now() + interval '2 hours', now() + interval '1 hour'),
            (${cancelledLoop}, ${host}, 'Cancelled Dest', 4, 'open', 'any', false, now() + interval '2 hours', now() + interval '1 hour'),
            (${oldLoop}, ${host}, 'Old Dest', 4, 'open', 'any', false, now() + interval '2 hours', now() + interval '1 hour'),
            (${recentLoop}, ${host}, 'Recent Dest', 4, 'open', 'any', false, now() + interval '2 hours', now() + interval '1 hour'),
            (${femaleLoop}, ${femaleHost}, 'Female Dest', 4, 'open', 'female', true, now() + interval '2 hours', now() + interval '1 hour')
          ON CONFLICT (id) DO NOTHING
        `;
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id) VALUES
            (${liveLoop}, ${host}), (${liveLoop}, ${rider}),
            (${cancelledLoop}, ${host}), (${cancelledLoop}, ${rider}),
            (${oldLoop}, ${host}), (${oldLoop}, ${oldRider}),
            (${recentLoop}, ${host}), (${recentLoop}, ${recentRider}),
            (${femaleLoop}, ${femaleHost})
          ON CONFLICT DO NOTHING
        `;
        await tx`UPDATE public.loops SET status = 'cancelled' WHERE id = ${cancelledLoop}`;
        // 20261137: a finished ride's schedule is frozen, and the finishing
        // update cannot reschedule either — age the schedule while the ride
        // is still open, then end it as scheduled.
        await tx`UPDATE public.loops SET expires_at = now() - interval '8 days', departure_time = now() - interval '8 days' WHERE id = ${oldLoop}`;
        await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${oldLoop}`;
        await tx`UPDATE public.loops SET expires_at = now() - interval '1 day', departure_time = now() - interval '1 day' WHERE id = ${recentLoop}`;
        await tx`UPDATE public.loops SET status = 'ended' WHERE id = ${recentLoop}`;

        const impersonate = async (userId: string) => {
          await tx`SELECT set_config('request.jwt.claim.sub', ${userId}, true)`;
          await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
          await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${userId}::text, 'role', 'authenticated')::text, true)`;
        };
        const count = async (rows: { c: number }[]) => rows[0].c;

        // --- Stranger: live ride + roster visible, the rest are not -------
        await impersonate(stranger);
        await tx`SET LOCAL ROLE authenticated`;

        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loops WHERE id = ${liveLoop}`)).toBe(1);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loops WHERE id = ${cancelledLoop}`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loops WHERE id = ${oldLoop}`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loops WHERE id = ${recentLoop}`)).toBe(0);
        // Female-only live ride stays hidden from a male stranger.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loops WHERE id = ${femaleLoop}`)).toBe(0);

        // Round 4 (20261119): roster rows are member/creator/self only;
        // pre-join viewers use the display-only get_loop_roster RPC.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loop_members WHERE loop_id = ${liveLoop}`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loop_members WHERE loop_id = ${cancelledLoop}`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loop_members WHERE loop_id = ${oldLoop}`)).toBe(0);

        // Profiles: round 4 removed the live-host branch — a stranger
        // cannot read the host's full profile row (display fields come
        // from get_display_profiles). Riders were never visible.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${host}`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${rider}`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${oldRider}`)).toBe(0);

        // --- Member/creator keep access to their own rides ----------------
        await impersonate(rider);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loops WHERE id = ${cancelledLoop}`)).toBe(1);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loop_members WHERE loop_id = ${cancelledLoop}`)).toBe(2);
        // Direct profile reads are self-only (20261133), co-member or not.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${host}`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${rider}`)).toBe(1);

        // --- Profile visibility expiry ------------------------------------
        await impersonate(host);
        // Ended 8 days ago: co-member profile no longer visible.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${oldRider}`)).toBe(0);
        // Ended 1 day ago: direct reads still self-only.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${recentRider}`)).toBe(0);
        // Creator still sees own ended/cancelled rides.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loops WHERE id IN (${oldLoop}, ${cancelledLoop})`)).toBe(2);

        // --- profiles.phone_number lockdown -------------------------------
        await impersonate(rider);
        await tx`UPDATE public.profiles SET phone_number = '9999900002' WHERE id = ${rider}`;
        const [ownProfile] = await tx<{ phone_number: string | null }[]>`
          SELECT phone_number FROM public.profiles WHERE id = ${rider}
        `;
        expect(ownProfile.phone_number).toBeNull();

        // Legitimate contact flow still works.
        await tx`
          INSERT INTO public.profile_contacts (user_id, phone_number)
          VALUES (${rider}, '9999900002')
          ON CONFLICT (user_id) DO UPDATE SET phone_number = EXCLUDED.phone_number
        `;
        const [ownContact] = await tx<{ phone_number: string }[]>`
          SELECT phone_number FROM public.profile_contacts WHERE user_id = ${rider}
        `;
        expect(ownContact.phone_number).toBe("9999900002");

        // --- avatar_url / display_name validation -------------------------
        await tx
          .savepoint(async (sp) => {
            await sp`UPDATE public.profiles SET avatar_url = 'http://evil.example/x.png' WHERE id = ${rider}`;
            throw new Error("SHOULD_HAVE_REJECTED_HTTP_AVATAR");
          })
          .catch((err) => {
            if (err.message === "SHOULD_HAVE_REJECTED_HTTP_AVATAR") throw err;
          });

        // Arbitrary https URLs are rejected too (20261118): only the
        // own-storage public avatars shape is accepted.
        await tx
          .savepoint(async (sp) => {
            await sp`UPDATE public.profiles SET avatar_url = 'https://example.com/a.png' WHERE id = ${rider}`;
            throw new Error("SHOULD_HAVE_REJECTED_EXTERNAL_AVATAR");
          })
          .catch((err) => {
            if (err.message === "SHOULD_HAVE_REJECTED_EXTERNAL_AVATAR") throw err;
          });

        // Round 4: bare own-object path (private bucket) is the stored shape.
        await tx`UPDATE public.profiles SET avatar_url = ${rider} || '-1712345678901.webp' WHERE id = ${rider}`;

        await tx
          .savepoint(async (sp) => {
            await sp`UPDATE public.profiles SET display_name = '   ' WHERE id = ${rider}`;
            throw new Error("SHOULD_HAVE_REJECTED_EMPTY_NAME");
          })
          .catch((err) => {
            if (err.message === "SHOULD_HAVE_REJECTED_EMPTY_NAME") throw err;
          });

        // --- Cancelled ride confers no phone access -----------------------
        // Round 5 (20261121): reveal needs mutual phone_shared consent
        // inside the 2h-before-departure window (liveLoop departs in 1h).
        // Seed consent + host phone as owner, on both rides.
        await tx`RESET ROLE`;
        await tx`
          INSERT INTO public.profile_contacts (user_id, phone_number)
          VALUES (${host}, '9999900001')
          ON CONFLICT (user_id) DO NOTHING
        `;
        await tx`
          UPDATE public.loop_members SET phone_shared = true
          WHERE loop_id IN (${liveLoop}, ${cancelledLoop})
        `;
        await impersonate(rider);
        await tx`SET LOCAL ROLE authenticated`;
        const cancelledContacts = await tx`SELECT * FROM public.get_loop_contacts(${cancelledLoop})`;
        expect(cancelledContacts.length).toBe(0);
        const liveContacts = await tx`SELECT * FROM public.get_loop_contacts(${liveLoop})`;
        expect(liveContacts.length).toBe(2);

        // --- Avatar erasure is Storage-API only (20261140): the SQL scrub
        // must NOT delete storage.objects (Supabase blocks it and account
        // deletion rolled back). Rows remain for the route to remove. ---
        // Back to owner role for storage seeding + service RPC.
        await tx`RESET ROLE`;
        await tx`
          INSERT INTO storage.objects (bucket_id, name) VALUES
            ('avatars', ${rider} || '-1712345678901.webp'),
            ('avatars', ${rider} || '/legacy.png'),
            ('avatars', ${host} || '-1712345678901.webp')
          ON CONFLICT DO NOTHING
        `;
        await tx`SELECT public.tools_delete_user_assets(${rider})`;
        expect(await count(await tx`
          SELECT count(*)::int AS c FROM storage.objects
          WHERE bucket_id = 'avatars' AND name LIKE ${rider} || '%'
        `)).toBe(2);
        expect(await count(await tx`
          SELECT count(*)::int AS c FROM storage.objects
          WHERE bucket_id = 'avatars' AND name LIKE ${host} || '-%'
        `)).toBe(1);

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
