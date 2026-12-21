import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";

/**
 * Live-database tests for 20261119 (round-4 residuals 1 and 3):
 *
 *   1. A non-member signed-in user cannot bulk-read live rosters or a
 *      host's reg_no/gender/bio via direct table reads; display fields
 *      come from get_display_profiles / get_loop_member_counts /
 *      get_loop_roster, with sensitive fields null pre-join and full for
 *      creator/members. Female-only rides stay hidden from male callers
 *      across all three RPCs. Own-profile read/write still works.
 *   2. The avatars bucket is private; storage SELECT is scoped to
 *      displayable avatars; avatar_url accepts only own-object shapes
 *      (bare path or legacy own public URL).
 *
 * All mutations happen inside a transaction that is always rolled back.
 * Skipped automatically when TEST_DATABASE_URL is not set (local dev).
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDb = Boolean(TEST_DATABASE_URL);

describe.skipIf(!hasDb)("round4 enumeration & avatars (20261119)", () => {
  let sql: postgres.Sql;
  const DB_TIMEOUT_MS = 30_000;

  const stranger = "b4111111-1111-1111-1111-111111111111";
  const host = "b4222222-2222-2222-2222-222222222222";
  const rider = "b4333333-3333-3333-3333-333333333333";
  const femaleHost = "b4444444-4444-4444-4444-444444444444";
  const bannedUser = "b4555555-5555-5555-5555-555555555555";
  const outsider = "b4666666-6666-6666-6666-666666666666";

  const liveLoop = "b4700000-0000-0000-0000-000000000001";
  const femaleLoop = "b4700000-0000-0000-0000-000000000002";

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

  it("scopes roster/profile reads and privatises avatars", async () => {
    await sql
      .begin(async (tx) => {
        await tx`
          INSERT INTO auth.users (id, email) VALUES
            (${stranger}, 'r4_stranger@vitapstudent.ac.in'),
            (${host}, 'r4_host@vitapstudent.ac.in'),
            (${rider}, 'r4_rider@vitapstudent.ac.in'),
            (${femaleHost}, 'r4_fhost@vitapstudent.ac.in'),
            (${bannedUser}, 'r4_banned@vitapstudent.ac.in'),
            (${outsider}, 'r4_outsider@vitapstudent.ac.in')
          ON CONFLICT (id) DO NOTHING
        `;
        await tx`
          INSERT INTO public.profiles (id, display_name, gender, reg_no, bio, avatar_url) VALUES
            (${stranger}, 'R4 Stranger', 'male', 'R4-001', 'stranger bio', NULL),
            (${host}, 'R4 Host', 'male', 'R4-002', 'host bio', ${host} || '-1712345678901.webp'),
            (${rider}, 'R4 Rider', 'male', 'R4-003', 'rider bio', ${rider} || '-1712345678901.webp'),
            (${femaleHost}, 'R4 Female Host', 'female', 'R4-004', 'fhost bio', NULL),
            (${bannedUser}, 'R4 Banned', 'male', 'R4-005', 'banned bio', NULL),
            (${outsider}, 'R4 Outsider', 'male', 'R4-006', 'outsider bio', ${outsider} || '-1712345678901.webp')
          ON CONFLICT (id) DO UPDATE SET
            display_name = EXCLUDED.display_name, gender = EXCLUDED.gender,
            reg_no = EXCLUDED.reg_no, bio = EXCLUDED.bio, avatar_url = EXCLUDED.avatar_url
        `;
        await tx`
          INSERT INTO public.loops (id, creator_id, destination, participants_limit, status, gender_preference, is_female_only, expires_at, departure_time) VALUES
            (${liveLoop}, ${host}, 'R4 Live Dest', 4, 'open', 'any', false, now() + interval '2 hours', now() + interval '1 hour'),
            (${femaleLoop}, ${femaleHost}, 'R4 Female Dest', 4, 'open', 'female', true, now() + interval '2 hours', now() + interval '1 hour')
          ON CONFLICT (id) DO NOTHING
        `;
        await tx`
          INSERT INTO public.loop_members (loop_id, user_id) VALUES
            (${liveLoop}, ${host}), (${liveLoop}, ${rider}),
            (${femaleLoop}, ${femaleHost})
          ON CONFLICT DO NOTHING
        `;
        await tx`
          INSERT INTO public.loop_bans (loop_id, user_id, banned_by)
          VALUES (${liveLoop}, ${bannedUser}, ${host})
          ON CONFLICT DO NOTHING
        `;
        await tx`
          INSERT INTO storage.objects (bucket_id, name) VALUES
            ('avatars', ${host} || '-1712345678901.webp'),
            ('avatars', ${rider} || '-1712345678901.webp'),
            ('avatars', ${outsider} || '-1712345678901.webp')
          ON CONFLICT DO NOTHING
        `;

        const impersonate = async (userId: string) => {
          await tx`SELECT set_config('request.jwt.claim.sub', ${userId}, true)`;
          await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
          await tx`SELECT set_config('request.jwt.claims', json_build_object('sub', ${userId}::text, 'role', 'authenticated')::text, true)`;
          await tx`SET LOCAL ROLE authenticated`;
        };
        const count = async (rows: { c: number }[]) => rows[0].c;

        // --- Stranger: no direct roster/host-profile reads ----------------
        await impersonate(stranger);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id IN (${host}, ${rider})`)).toBe(0);
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loop_members WHERE loop_id = ${liveLoop}`)).toBe(0);
        // Own profile still readable and editable.
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${stranger}`)).toBe(1);
        await tx`UPDATE public.profiles SET bio = 'updated bio' WHERE id = ${stranger}`;

        // Display RPCs: host/member display fields only, nothing sensitive.
        const display = await tx<{ id: string; display_name: string }[]>`
          SELECT id, display_name FROM public.get_display_profiles(
            ARRAY[${host}, ${rider}, ${outsider}, ${bannedUser}]::uuid[]
          )
        `;
        expect(display.map((d) => d.id).sort()).toEqual([host, rider].sort());

        const roster = await tx<{
          user_id: string; display_name: string;
          reg_no: string | null; gender: string | null; bio: string | null;
        }[]>`SELECT * FROM public.get_loop_roster(${liveLoop})`;
        expect(roster).toHaveLength(2);
        for (const row of roster) {
          expect(row.display_name).toBeTruthy();
          expect(row.reg_no).toBeNull();
          expect(row.gender).toBeNull();
          expect(row.bio).toBeNull();
        }

        const counts = await tx<{ member_count: number }[]>`
          SELECT member_count FROM public.get_loop_member_counts(ARRAY[${liveLoop}]::uuid[])
        `;
        expect(counts[0].member_count).toBe(2);

        // Female-only ride: invisible to a male stranger on every surface.
        expect(await tx`SELECT * FROM public.get_loop_roster(${femaleLoop})`).toHaveLength(0);
        expect(await tx`SELECT * FROM public.get_loop_member_counts(ARRAY[${femaleLoop}]::uuid[])`).toHaveLength(0);
        expect(await tx`SELECT * FROM public.get_display_profiles(ARRAY[${femaleHost}]::uuid[])`).toHaveLength(0);

        // Avatar objects: displayable (host/member) signable, outsider not.
        expect(await count(await tx`
          SELECT count(*)::int AS c FROM storage.objects
          WHERE bucket_id = 'avatars' AND name = ${host} || '-1712345678901.webp'
        `)).toBe(1);
        expect(await count(await tx`
          SELECT count(*)::int AS c FROM storage.objects
          WHERE bucket_id = 'avatars' AND name = ${outsider} || '-1712345678901.webp'
        `)).toBe(0);

        // --- Member: full roster fields + co-member profile ---------------
        await impersonate(rider);
        const memberRoster = await tx<{ user_id: string; reg_no: string | null; bio: string | null }[]>`
          SELECT * FROM public.get_loop_roster(${liveLoop})
        `;
        expect(memberRoster).toHaveLength(2);
        expect(memberRoster.find((r) => r.user_id === host)?.reg_no).toBe("R4-002");
        expect(memberRoster.find((r) => r.user_id === host)?.bio).toBe("host bio");
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.profiles WHERE id = ${host}`)).toBe(0); // self-only direct reads
        expect(await count(await tx`SELECT count(*)::int AS c FROM public.loop_members WHERE loop_id = ${liveLoop}`)).toBe(2);

        // --- Host: banning grants no display unlock (20261127) ----------
        await impersonate(host);
        const bannedDisplay = await tx`
          SELECT * FROM public.get_display_profiles(ARRAY[${bannedUser}]::uuid[])
        `;
        expect(bannedDisplay).toHaveLength(0);

        // --- Bucket private + avatar_url own-shape constraint -------------
        await tx`RESET ROLE`;
        const [bucket] = await tx<{ public: boolean }[]>`
          SELECT public FROM storage.buckets WHERE id = 'avatars'
        `;
        expect(bucket.public).toBe(false);

        const expectReject = async (fn: (sp: typeof tx) => Promise<unknown>) => {
          await tx
            .savepoint(async (sp) => {
              await fn(sp as unknown as typeof tx);
              throw new Error("SHOULD_HAVE_REJECTED");
            })
            .catch((err) => {
              if (err.message === "SHOULD_HAVE_REJECTED") throw err;
            });
        };
        // Someone else's object path / legacy URL / external URL: rejected.
        await expectReject((sp) => sp`
          UPDATE public.profiles SET avatar_url = ${host} || '-1712345678901.webp' WHERE id = ${stranger}
        `);
        await expectReject((sp) => sp`
          UPDATE public.profiles
          SET avatar_url = 'https://example.supabase.co/storage/v1/object/public/avatars/' || ${host}::text || '-1.webp'
          WHERE id = ${stranger}
        `);
        await expectReject((sp) => sp`
          UPDATE public.profiles SET avatar_url = 'https://tracker.example/pixel.png' WHERE id = ${stranger}
        `);
        // Own bare path and legacy own public URL: accepted.
        await tx`UPDATE public.profiles SET avatar_url = ${stranger} || '-1712345678901.webp' WHERE id = ${stranger}`;
        await tx`
          UPDATE public.profiles
          SET avatar_url = 'https://example.supabase.co/storage/v1/object/public/avatars/' || ${stranger}::text || '-1.webp'
          WHERE id = ${stranger}
        `;

        // RPCs are authenticated-only.
        const [priv] = await tx<{ anon_roster: boolean; anon_display: boolean }[]>`
          SELECT
            has_function_privilege('anon', 'public.get_loop_roster(uuid)', 'execute') AS anon_roster,
            has_function_privilege('anon', 'public.get_display_profiles(uuid[])', 'execute') AS anon_display
        `;
        expect(priv.anon_roster).toBe(false);
        expect(priv.anon_display).toBe(false);

        throw new Error("ROLLBACK_FOR_TEST_ISOLATION");
      })
      .catch((err) => {
        if (err.message !== "ROLLBACK_FOR_TEST_ISOLATION") throw err;
      });
  }, DB_TIMEOUT_MS);
});
