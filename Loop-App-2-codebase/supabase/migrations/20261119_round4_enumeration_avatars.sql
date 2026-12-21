-- ==============================================================================
-- Migration: 20261119_round4_enumeration_avatars.sql
-- Round-4 residuals 1 (live enumeration) and 3 (public avatar bucket).
-- Fresh-chain safe; production-safe after ledger 43 (through 20261118).
-- Idempotent: safe to re-run.
--
-- 1. Live enumeration: profiles_select (via can_view_profile) gave every
--    signed-in user the FULL profile row (reg_no, gender, bio, theme) of
--    anyone hosting a live ride, and members_select gave every signed-in
--    user every live ride's roster rows. Both are now scoped to self /
--    creator / co-members. Display fields the app legitimately shows
--    pre-join (host name/avatar in the feed, seat counts, the join-decision
--    roster) move to SECURITY DEFINER RPCs that return display columns
--    only; reg_no/gender/bio are returned by get_loop_roster only to the
--    ride's creator/members. Co-member full-profile visibility (7-day
--    window, 20261118) and own-profile reads/writes are unchanged, as are
--    female-only checks (caller_is_female) and phone gating
--    (get_loop_contacts / profile_contacts, untouched).
--    Honest residual: display name + avatar of live-ride hosts/members
--    remain enumerable ride-by-ride by signed-in users (that is what the
--    feed/roster UI shows); sensitive fields no longer are.
--
-- 2. Avatars: bucket flips to private. profiles.avatar_url now stores the
--    bare object path ("<uid>-<ts>.<ext>"); legacy public-URL values stay
--    valid and the app extracts the path and signs it. Storage SELECT is
--    scoped to avatars the caller may display (self, co-member, live-ride
--    host, fare-board poster, user they banned) so signed URLs can be
--    minted for display surfaces without making the bucket listable by
--    every signed-in user. avatar_url CHECK tightens to own-object shapes
--    (bare path or legacy own public URL), NOT VALID as before.
--    Deploy order: ship the app first (it signs with a public-URL fallback
--    while the bucket is still public), then apply this migration; flipping
--    the bucket before the app ships blanks avatars on the old build.
-- ==============================================================================

-- 1a. can_view_profile: drop the live-host branch (20261118 body otherwise) ---
CREATE OR REPLACE FUNCTION public.can_view_profile(target_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    target_user = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.loop_members me
      JOIN public.loop_members them ON them.loop_id = me.loop_id
      JOIN public.loops l ON l.id = me.loop_id
      WHERE me.user_id = (SELECT auth.uid())
        AND them.user_id = target_user
        AND l.status <> 'cancelled'
        AND (
          (l.status IN ('open', 'started', 'active', 'in_progress')
           AND l.expires_at > now() - interval '7 days')
          OR (l.status IN ('ended', 'completed')
              AND l.status_changed_at > now() - interval '7 days'
              AND l.expires_at > now() - interval '7 days')
        )
    );
$$;
REVOKE ALL ON FUNCTION public.can_view_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_profile(uuid) TO authenticated;

-- 1b. Who may see someone's display fields (name/avatar/verified badge) -----
-- Self/co-member (can_view_profile), host or member of a live ride visible
-- to the caller (female-only rule applied; matches the display-only
-- pre-join roster), fare-board poster (the board RPC already shows their
-- name/avatar to every signed-in user), or a user the caller banned
-- (host's banned list shows name/avatar).
CREATE OR REPLACE FUNCTION public.can_view_display_profile(target_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL AND (
    public.can_view_profile(target_user)
    OR EXISTS (
      SELECT 1 FROM public.loops l
      WHERE l.status IN ('open', 'started', 'active', 'in_progress')
        AND l.expires_at > now()
        AND (l.is_female_only IS NOT TRUE OR public.caller_is_female())
        AND (
          l.creator_id = target_user
          OR EXISTS (
            SELECT 1 FROM public.loop_members lm
            WHERE lm.loop_id = l.id AND lm.user_id = target_user
          )
        )
    )
    OR EXISTS (SELECT 1 FROM public.expected_fares f WHERE f.user_id = target_user)
    OR EXISTS (
      SELECT 1 FROM public.loop_bans b
      WHERE b.user_id = target_user AND b.banned_by = (SELECT auth.uid())
    )
  );
$$;
REVOKE ALL ON FUNCTION public.can_view_display_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_display_profile(uuid) TO authenticated;

-- 1c. Display profiles for feed/search/deep-link host rendering --------------
CREATE OR REPLACE FUNCTION public.get_display_profiles(p_ids uuid[])
RETURNS TABLE (id uuid, display_name text, avatar_url text, is_student_verified boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.display_name, p.avatar_url, p.is_student_verified
  FROM public.profiles p
  WHERE p.id = ANY ((COALESCE(p_ids, '{}'::uuid[]))[1:200])
    AND public.can_view_display_profile(p.id);
$$;
REVOKE ALL ON FUNCTION public.get_display_profiles(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_display_profiles(uuid[]) TO authenticated;

-- 1d. Seat counts without roster access --------------------------------------
CREATE OR REPLACE FUNCTION public.get_loop_member_counts(p_loop_ids uuid[])
RETURNS TABLE (loop_id uuid, member_count integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT l.id, count(lm.user_id)::integer
  FROM public.loops l
  LEFT JOIN public.loop_members lm ON lm.loop_id = l.id
  WHERE l.id = ANY ((COALESCE(p_loop_ids, '{}'::uuid[]))[1:200])
    AND (SELECT auth.uid()) IS NOT NULL
    AND (
      l.creator_id = (SELECT auth.uid())
      OR public.is_loop_member(l.id)
      OR (l.status IN ('open', 'started', 'active', 'in_progress')
          AND l.expires_at > now()
          AND (l.is_female_only IS NOT TRUE OR public.caller_is_female()))
    )
  GROUP BY l.id;
$$;
REVOKE ALL ON FUNCTION public.get_loop_member_counts(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_member_counts(uuid[]) TO authenticated;

-- 1e. Roster: full fields for creator/members, display-only pre-join --------
CREATE OR REPLACE FUNCTION public.get_loop_roster(p_loop_id uuid)
RETURNS TABLE (
  user_id uuid, display_name text, avatar_url text,
  is_student_verified boolean, reg_no text, gender text, bio text,
  joined_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  host_id uuid;
  full_access boolean;
  display_access boolean;
BEGIN
  IF caller IS NULL OR p_loop_id IS NULL THEN RETURN; END IF;
  SELECT l.creator_id,
         (l.creator_id = caller OR public.is_loop_member(l.id)),
         (l.status IN ('open', 'started', 'active', 'in_progress')
          AND l.expires_at > now()
          AND (l.is_female_only IS NOT TRUE OR public.caller_is_female()))
    INTO host_id, full_access, display_access
  FROM public.loops l WHERE l.id = p_loop_id;
  IF host_id IS NULL OR NOT (full_access OR display_access) THEN RETURN; END IF;

  RETURN QUERY
  SELECT lm.user_id, p.display_name, p.avatar_url, p.is_student_verified,
         CASE WHEN full_access THEN p.reg_no END,
         CASE WHEN full_access THEN p.gender END,
         CASE WHEN full_access THEN p.bio END,
         lm.joined_at
  FROM public.loop_members lm
  JOIN public.profiles p ON p.id = lm.user_id
  WHERE lm.loop_id = p_loop_id
  UNION ALL
  -- Host whose auto-enrolment failed still belongs in the roster.
  SELECT hp.id, hp.display_name, hp.avatar_url, hp.is_student_verified,
         CASE WHEN full_access THEN hp.reg_no END,
         CASE WHEN full_access THEN hp.gender END,
         CASE WHEN full_access THEN hp.bio END,
         NULL::timestamptz
  FROM public.profiles hp
  WHERE hp.id = host_id
    AND NOT EXISTS (
      SELECT 1 FROM public.loop_members m
      WHERE m.loop_id = p_loop_id AND m.user_id = host_id
    )
  ORDER BY joined_at NULLS FIRST, user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.get_loop_roster(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_roster(uuid) TO authenticated;

-- 1f. loop_members: rosters are member/creator/self only at the table level --
DROP POLICY IF EXISTS "members_select" ON public.loop_members;
CREATE POLICY "members_select" ON public.loop_members FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.is_loop_creator(loop_id)
    OR public.is_loop_member(loop_id)
  );

-- 2a. Avatars bucket: private -------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'public'
  ) THEN
    UPDATE storage.buckets SET public = false WHERE id = 'avatars';
  END IF;
END $$;

-- 2b. Storage SELECT scoped to displayable avatars (signed-URL minting) ------
-- Real Supabase already has RLS enabled + authenticated grants on
-- storage.objects (owned by the storage admin, so these may be refused
-- from the SQL Editor — that refusal is fine and swallowed). The plain-
-- Postgres stub chain has neither, and without them the policy below
-- would never be exercised in CI.
DO $$
BEGIN
  BEGIN
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN
    RAISE NOTICE '20261119: storage.objects RLS not toggled (expected on real Supabase)';
  END;
  BEGIN
    GRANT USAGE ON SCHEMA storage TO authenticated;
    GRANT SELECT ON storage.objects TO authenticated;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN
    RAISE NOTICE '20261119: storage grants not applied (expected on real Supabase)';
  END;
END $$;

DROP POLICY IF EXISTS "Users can view own avatars" ON storage.objects;
DROP POLICY IF EXISTS "Users can view displayable avatars" ON storage.objects;
CREATE POLICY "Users can view displayable avatars" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (
      owner = (SELECT auth.uid())
      OR name LIKE ((SELECT auth.uid())::text || '-%')
      OR name LIKE ('avatars/' || (SELECT auth.uid())::text || '-%')
      OR name LIKE ((SELECT auth.uid())::text || '/%')
      OR name LIKE ('avatars/' || (SELECT auth.uid())::text || '/%')
      OR (
        name ~ '^(avatars/)?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}[-/]'
        AND public.can_view_display_profile(
          substring(name from '^(?:avatars/)?([0-9a-fA-F-]{36})[-/]')::uuid
        )
      )
    )
  );

-- 2c. avatar_url: bare own path, or legacy own public URL --------------------
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS check_profiles_avatar_url_own_storage;
ALTER TABLE public.profiles
  ADD CONSTRAINT check_profiles_avatar_url_own_storage
  CHECK (
    avatar_url IS NULL
    OR avatar_url = ''
    OR (
      length(avatar_url) <= 2048
      AND (
        avatar_url ~ ('^' || id::text || '-[0-9]+\.(jpg|jpeg|png|webp|gif|heic|heif|avif|jfif)$')
        OR avatar_url ~ ('^' || id::text || '/[A-Za-z0-9._-]+$')
        OR avatar_url LIKE 'https://%/storage/v1/object/public/avatars/' || id::text || '-%'
        OR avatar_url LIKE 'https://%/storage/v1/object/public/avatars/' || id::text || '/%'
      )
    )
  ) NOT VALID;

NOTIFY pgrst, 'reload schema';
