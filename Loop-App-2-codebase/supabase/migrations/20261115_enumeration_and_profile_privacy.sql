-- ==============================================================================
-- Migration: 20261115_enumeration_and_profile_privacy.sql
-- Round-2 major fixes (enumeration / phone exposure):
--
--   1. loops_select / members_select were unbounded by status/expiry: any
--      authenticated user could enumerate every ride ever created (including
--      cancelled/ended) and every roster. Now non-members only see LIVE
--      rides (status open/started/active/in_progress AND expires_at > now());
--      creator and members keep access to their own rides in any state
--      (history, chat, deep links). Female-only rule preserved.
--   2. can_view_profile() co-member branch never expired: one shared ride
--      made two full profile rows mutually visible forever. Now co-member
--      visibility lasts while the shared ride is live and for 7 days after
--      its expiry (matching the 7-day purge horizon); host branch stays
--      live-rides-only.
--   3. profiles.phone_number was re-writable by its owner, bypassing the
--      profile_contacts contact gating (full-row profile visibility exposed
--      it to co-members/hosts). The app writes phone numbers only to
--      profile_contacts; this migration copies any stray legacy values
--      there, wipes the column, and forces it NULL on future writes.
--   4. avatar_url / display_name write validation (NOT VALID constraints:
--      existing rows are not re-checked, every new write is).
--   5. Avatar erasure path shape: uploads are flat "<user_id>-<ts>.<ext>"
--      (ProfileView), but delete_user_avatars/tools_delete_user_assets
--      only matched the "<user_id>/..." folder shape, so account deletion
--      never erased the actual avatar objects. Match both shapes.
--
-- SECURITY DEFINER helpers are used for membership checks inside policies:
-- loops_select referencing loop_members while members_select references
-- loops would otherwise recurse through RLS.
-- ==============================================================================

-- 0. Membership helpers (definer: bypass RLS, no policy recursion) -------------
CREATE OR REPLACE FUNCTION public.is_loop_member(p_loop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.loop_members
    WHERE loop_id = p_loop_id AND user_id = (SELECT auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION public.is_loop_creator(p_loop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.loops
    WHERE id = p_loop_id AND creator_id = (SELECT auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION public.caller_is_female()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND gender = 'female'
  );
$$;

REVOKE ALL ON FUNCTION public.is_loop_member(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_loop_creator(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.caller_is_female() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_loop_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_loop_creator(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.caller_is_female() TO authenticated;

-- 1. loops: non-members see live rides only ------------------------------------
DROP POLICY IF EXISTS "loops_select" ON public.loops;
CREATE POLICY "loops_select" ON public.loops FOR SELECT TO authenticated
  USING (
    creator_id = (SELECT auth.uid())
    OR public.is_loop_member(id)
    OR (
      status IN ('open', 'started', 'active', 'in_progress')
      AND expires_at > now()
      AND (is_female_only IS NOT TRUE OR public.caller_is_female())
    )
  );

-- 2. loop_members: rosters follow the same bound --------------------------------
-- Self row, creator, and co-members always; everyone else only while the
-- ride is live (join-decision roster) and the female-only rule passes.
DROP POLICY IF EXISTS "members_select" ON public.loop_members;
CREATE POLICY "members_select" ON public.loop_members FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.is_loop_creator(loop_id)
    OR public.is_loop_member(loop_id)
    OR EXISTS (
      SELECT 1 FROM public.loops l
      WHERE l.id = loop_members.loop_id
        AND l.status IN ('open', 'started', 'active', 'in_progress')
        AND l.expires_at > now()
        AND (l.is_female_only IS NOT TRUE OR public.caller_is_female())
    )
  );

-- 3. can_view_profile: co-member visibility expires -----------------------------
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
        -- Live ride, or ended within the last 7 days (purge horizon).
        -- Cancelled rides do not confer profile visibility.
        AND l.status <> 'cancelled'
        AND l.expires_at > now() - interval '7 days'
    )
    OR EXISTS (
      SELECT 1 FROM public.loops l
      WHERE l.creator_id = target_user
        AND l.status IN ('open', 'started', 'active', 'in_progress')
        AND l.expires_at > now()
    );
$$;

REVOKE ALL ON FUNCTION public.can_view_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_profile(uuid) TO authenticated;

-- 4. profiles.phone_number: legacy column lockdown ------------------------------
-- Preserve any stray values into the gated table first (only where the user
-- has no contact row yet; an existing gated number wins).
INSERT INTO public.profile_contacts (user_id, phone_number, updated_at)
SELECT id, phone_number, now()
FROM public.profiles
WHERE phone_number IS NOT NULL AND length(trim(phone_number)) > 0
ON CONFLICT (user_id) DO NOTHING;

UPDATE public.profiles SET phone_number = NULL WHERE phone_number IS NOT NULL;

CREATE OR REPLACE FUNCTION public.force_profile_phone_null()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Phone numbers live in profile_contacts behind contact gating. The
  -- legacy profiles column must never hold one again: full-row profile
  -- visibility would expose it to every co-member and live-ride host.
  NEW.phone_number := NULL;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.force_profile_phone_null() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_force_profile_phone_null ON public.profiles;
CREATE TRIGGER trg_force_profile_phone_null
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.force_profile_phone_null();

-- 5. display_name / avatar_url write validation ---------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'check_profiles_avatar_url_https'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT check_profiles_avatar_url_https
      CHECK (
        avatar_url IS NULL
        OR avatar_url = ''
        OR (avatar_url LIKE 'https://%' AND length(avatar_url) <= 2048)
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'check_profiles_display_name_nonempty'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT check_profiles_display_name_nonempty
      CHECK (display_name IS NULL OR length(trim(display_name)) BETWEEN 1 AND 100)
      NOT VALID;
  END IF;
END $$;

-- 6. Avatar erasure: match the flat upload path shape --------------------------
CREATE OR REPLACE FUNCTION public.delete_user_avatars()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
BEGIN
  DELETE FROM storage.objects
  WHERE bucket_id = 'avatars'
    AND (name LIKE OLD.id::text || '/%' OR name LIKE OLD.id::text || '-%');
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.tools_delete_user_assets(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user id required';
  END IF;

  DELETE FROM storage.objects
  WHERE bucket_id = 'avatars'
    AND (name LIKE p_user_id::text || '/%' OR name LIKE p_user_id::text || '-%');

  UPDATE public.messages
  SET content = '[Message removed: account deleted]'
  WHERE user_id = p_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.tools_delete_user_assets(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.tools_delete_user_assets(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_avatars() TO service_role;
REVOKE EXECUTE ON FUNCTION public.delete_user_avatars() FROM PUBLIC, anon, authenticated;


-- 7. Cancelled/ended rides confer no phone access ----------------------------
-- get_loop_contacts / profile_contacts_select previously checked only
-- expires_at, so members of a cancelled ride kept phone access until expiry.
CREATE OR REPLACE FUNCTION public.get_loop_contacts(target_loop_id uuid)
RETURNS TABLE (user_id uuid, phone_number text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  host_id uuid;
BEGIN
  IF caller IS NULL THEN RETURN; END IF;
  SELECT l.creator_id INTO host_id
  FROM public.loops l
  WHERE l.id = target_loop_id
    AND l.status IN ('open', 'started', 'active', 'in_progress')
    AND l.expires_at > now()
    AND (l.creator_id = caller
      OR EXISTS (SELECT 1 FROM public.loop_members lm
                 WHERE lm.loop_id = l.id AND lm.user_id = caller));
  IF host_id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT pc.user_id, pc.phone_number
  FROM public.profile_contacts pc
  WHERE (EXISTS (SELECT 1 FROM public.loop_members lm
                 WHERE lm.loop_id = target_loop_id AND lm.user_id = pc.user_id)
        OR pc.user_id = host_id)
    AND (pc.user_id = caller
      OR pc.user_id = host_id
      OR EXISTS (SELECT 1 FROM public.loop_members viewer_m, public.loop_members owner_m
                 WHERE viewer_m.loop_id = target_loop_id AND viewer_m.user_id = caller
                   AND owner_m.loop_id = target_loop_id AND owner_m.user_id = pc.user_id
                   AND viewer_m.joined_at < owner_m.joined_at)
      OR (caller = host_id AND host_id IS DISTINCT FROM pc.user_id));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.get_loop_contacts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_contacts(uuid) TO authenticated, service_role;
DROP POLICY IF EXISTS "profile_contacts_select" ON public.profile_contacts;
CREATE POLICY "profile_contacts_select" ON public.profile_contacts
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.loops l
      JOIN public.loop_members owner_m
        ON owner_m.loop_id = l.id AND owner_m.user_id = profile_contacts.user_id
      JOIN public.loop_members viewer_m
        ON viewer_m.loop_id = l.id AND viewer_m.user_id = (SELECT auth.uid())
      WHERE l.status IN ('open', 'started', 'active', 'in_progress')
        AND l.expires_at > now()
        AND (l.creator_id = profile_contacts.user_id
          OR (l.creator_id = (SELECT auth.uid()))
          OR viewer_m.joined_at < owner_m.joined_at)
    )
  );
NOTIFY pgrst, 'reload schema';
