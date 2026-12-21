-- =============================================================================
-- Migration: 20261133_profile_privacy_pii.sql
-- Tomorrow round (decisions 2, 4, 6, 7): profile harvesting + block secrecy.
--
-- 1. profiles_select is SELF-ONLY. Direct full-row profile reads no longer
--    exist for anyone else, so the 48h roster gate cannot be bypassed by
--    joining a far-future ride and reading co-members' profile rows.
--    Other people are visible only as:
--      * get_display_profiles(ids): name + avatar + college-email tick,
--        and only for a live-ride host/member, a fare-board poster, or a
--        current co-member (chat history names keep working);
--      * get_loop_roster(loop_id): the SOLE source of reg_no/gender/bio.
--        Those fields are returned only to the ride's creator/members,
--        only from 48 hours before departure until the ride expires, and
--        never for a cancelled ride. Your own roster row is always full.
--        Pre-join viewers of a live ride still get name/avatar/tick only.
-- 2. Block helpers move to the loop_private schema, which PostgREST does
--    not expose, and the public oracle functions are dropped:
--    caller_blocked_with, caller_blocked_in_loop, can_view_profile,
--    can_view_display_profile, block_pair_exists. A blocked person can no
--    longer call an RPC to confirm who blocked them. Policies and definer
--    RPCs use the private copies. (is_loop_member / is_banned_from_loop
--    stay public: they only ever answer about the caller themself.)
-- 3. Fare board is block-filtered: get_expected_fares omits entries by
--    anyone in a block pair with the caller (own entries always shown).
-- 4. Display name + bio (and ride category) reject phone-like digit runs
--    and email addresses, same detector as broadcast fields. Existing
--    offending values are scrubbed before the CHECKs validate: the
--    phone/email substring is removed, an emptied name becomes
--    'Loop member', an emptied bio becomes NULL.
-- 5. is_student_verified (the green tick) is server-computed from the
--    auth email domain on every profile write: true exactly when the
--    account email is @vitapstudent.ac.in or @vitap.ac.in, whatever the
--    client sends. Existing rows are backfilled to the same rule. The
--    tick means "college email verified" — not student-status or
--    identity verification (copy says so).
--
-- Schema counts: tables/policies unchanged (policies replaced in place).
-- Idempotent / guarded for plain-Postgres CI rebuilds and production
-- application after 20261132 (ledger 55).
-- =============================================================================

-- 1. Private schema + block/display helpers ------------------------------------
CREATE SCHEMA IF NOT EXISTS loop_private;
REVOKE ALL ON SCHEMA loop_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA loop_private TO authenticated, service_role;

CREATE OR REPLACE FUNCTION loop_private.block_pair_exists(p_a uuid, p_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_a IS NOT NULL
    AND p_b IS NOT NULL
    AND p_a <> p_b
    AND EXISTS (
      SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id = p_a AND b.blocked_id = p_b)
         OR (b.blocker_id = p_b AND b.blocked_id = p_a)
    );
$$;

CREATE OR REPLACE FUNCTION loop_private.caller_blocked_with(p_other uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT loop_private.block_pair_exists((SELECT auth.uid()), p_other);
$$;

CREATE OR REPLACE FUNCTION loop_private.caller_blocked_in_loop(p_loop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND p_loop_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.user_blocks b
      CROSS JOIN LATERAL (
        SELECT CASE WHEN b.blocker_id = (SELECT auth.uid())
                    THEN b.blocked_id ELSE b.blocker_id END AS other_id
      ) o
      WHERE (b.blocker_id = (SELECT auth.uid())
             OR b.blocked_id = (SELECT auth.uid()))
        AND o.other_id <> (SELECT auth.uid())
        AND (
          EXISTS (
            SELECT 1 FROM public.loop_members lm
            WHERE lm.loop_id = p_loop_id AND lm.user_id = o.other_id
          )
          OR EXISTS (
            SELECT 1 FROM public.loops l
            WHERE l.id = p_loop_id AND l.creator_id = o.other_id
          )
        )
    );
$$;

-- Name/avatar/tick visibility only. Never reg_no/gender/bio: those come
-- solely from get_loop_roster inside its 48h-to-expiry window.
CREATE OR REPLACE FUNCTION loop_private.can_view_display_profile(target_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND target_user IS NOT NULL
    AND (
      target_user = (SELECT auth.uid())
      OR (
        NOT loop_private.caller_blocked_with(target_user)
        AND (
          -- Host/member of a live ride the caller may see pre-join.
          EXISTS (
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
          -- Current co-member (any ride state): chat/roster names.
          OR EXISTS (
            SELECT 1
            FROM public.loop_members mine
            JOIN public.loop_members theirs
              ON theirs.loop_id = mine.loop_id
            WHERE mine.user_id = (SELECT auth.uid())
              AND theirs.user_id = target_user
          )
          OR EXISTS (
            SELECT 1 FROM public.loops l
            JOIN public.loop_members mine ON mine.loop_id = l.id
            WHERE mine.user_id = (SELECT auth.uid())
              AND l.creator_id = target_user
          )
          OR EXISTS (
            SELECT 1 FROM public.loops l
            JOIN public.loop_members theirs ON theirs.loop_id = l.id
            WHERE l.creator_id = (SELECT auth.uid())
              AND theirs.user_id = target_user
          )
          -- Fare-board poster (board shows name/avatar).
          OR EXISTS (SELECT 1 FROM public.expected_fares f
                     WHERE f.user_id = target_user)
        )
      )
    );
$$;

REVOKE ALL ON FUNCTION loop_private.block_pair_exists(uuid, uuid),
  loop_private.caller_blocked_with(uuid),
  loop_private.caller_blocked_in_loop(uuid),
  loop_private.can_view_display_profile(uuid)
  FROM PUBLIC, anon;
-- Authenticated needs EXECUTE for RLS policy evaluation; the schema is
-- not PostgREST-exposed, so these are not callable as RPCs.
GRANT EXECUTE ON FUNCTION loop_private.block_pair_exists(uuid, uuid),
  loop_private.caller_blocked_with(uuid),
  loop_private.caller_blocked_in_loop(uuid),
  loop_private.can_view_display_profile(uuid)
  TO authenticated, service_role;

-- 2. profiles_select: self only -------------------------------------------------
DROP POLICY IF EXISTS "profiles_select" ON public.profiles;
CREATE POLICY "profiles_select" ON public.profiles
  FOR SELECT TO authenticated
  USING (id = (SELECT auth.uid()));

-- 3. Policies restated on private helpers ---------------------------------------
DROP POLICY IF EXISTS "loops_select" ON public.loops;
CREATE POLICY "loops_select" ON public.loops FOR SELECT TO authenticated
  USING (
    creator_id = (SELECT auth.uid())
    OR public.is_loop_member(id)
    OR (
      status IN ('open', 'started', 'active', 'in_progress')
      AND expires_at > now()
      AND (is_female_only IS NOT TRUE OR public.caller_is_female())
      AND NOT loop_private.caller_blocked_in_loop(id)
    )
  );

DROP POLICY IF EXISTS "members_insert" ON public.loop_members;
CREATE POLICY "members_insert" ON public.loop_members
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT public.is_banned_from_loop(loop_id)
    AND EXISTS (
      SELECT 1 FROM public.loops
      WHERE loops.id = loop_members.loop_id
        AND (
          loops.creator_id = (SELECT auth.uid())
          OR NOT loop_private.caller_blocked_in_loop(loops.id)
        )
        AND loops.status IN ('open', 'started', 'active', 'in_progress')
        AND loops.expires_at > now()
        AND (
          loops.is_female_only IS NOT TRUE
          OR loops.creator_id = (SELECT auth.uid())
          OR EXISTS (
            SELECT 1 FROM public.profiles
            WHERE profiles.id = (SELECT auth.uid())
              AND profiles.gender = 'female'
          )
        )
    )
  );

DROP POLICY IF EXISTS "messages_select" ON public.messages;
CREATE POLICY "messages_select" ON public.messages
  FOR SELECT TO authenticated
  USING (
    messages.user_id = (SELECT auth.uid())
    OR (
      NOT loop_private.caller_blocked_in_loop(messages.loop_id)
      AND (
        EXISTS (
          SELECT 1 FROM public.loop_members me
          WHERE me.loop_id = messages.loop_id
            AND me.user_id = (SELECT auth.uid())
            AND (
              messages.content !~* '(maps\.google\.[a-z.]+|google\.[a-z.]+/maps|maps\.app\.goo\.gl|goo\.gl/maps)'
              OR messages.user_id = (SELECT auth.uid())
              OR messages.created_at >= me.joined_at
            )
        )
        OR EXISTS (
          SELECT 1 FROM public.loops l
          WHERE l.id = messages.loop_id
            AND l.creator_id = (SELECT auth.uid())
        )
      )
    )
  );

-- messages_insert / messages_update are restated in 20261135 with the
-- departure+24h chat window; here only the block helper moves.
DROP POLICY IF EXISTS "messages_insert" ON public.messages;
CREATE POLICY "messages_insert" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT loop_private.caller_blocked_in_loop(messages.loop_id)
    AND EXISTS (
      SELECT 1 FROM public.loops
      WHERE loops.id = messages.loop_id
        AND loops.status IN ('open', 'started', 'active', 'in_progress')
        AND loops.expires_at > now()
        AND (
          loops.creator_id = (SELECT auth.uid())
          OR EXISTS (
            SELECT 1 FROM public.loop_members
            WHERE loop_members.loop_id = messages.loop_id
              AND loop_members.user_id = (SELECT auth.uid())
          )
        )
    )
  );

DROP POLICY IF EXISTS "messages_update" ON public.messages;
CREATE POLICY "messages_update" ON public.messages FOR UPDATE TO authenticated
  USING (
    ((SELECT auth.uid()) = user_id)
    AND NOT loop_private.caller_blocked_in_loop(messages.loop_id)
  )
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT loop_private.caller_blocked_in_loop(messages.loop_id)
  );

DROP POLICY IF EXISTS "profile_contacts_select" ON public.profile_contacts;
CREATE POLICY "profile_contacts_select" ON public.profile_contacts
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (
      NOT loop_private.caller_blocked_with(profile_contacts.user_id)
      AND EXISTS (
        SELECT 1 FROM public.loops l
        JOIN public.loop_members owner_m
          ON owner_m.loop_id = l.id AND owner_m.user_id = profile_contacts.user_id
        JOIN public.loop_members viewer_m
          ON viewer_m.loop_id = l.id AND viewer_m.user_id = (SELECT auth.uid())
        WHERE l.status IN ('open', 'started', 'active', 'in_progress')
          AND l.expires_at > now()
          AND now() >= l.departure_time - interval '2 hours'
          AND viewer_m.phone_shared
          AND owner_m.phone_shared
      )
    )
  );

-- Avatar storage: displayable = private display rule (guarded: storage
-- schema shape differs on plain Postgres, same guard as 20261119).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'storage' AND c.relname = 'objects') THEN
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
            AND loop_private.can_view_display_profile(
              (substring(name, '^(?:avatars/)?([0-9a-fA-F-]{36})[-/]'))::uuid
            )
          )
        )
      );
  END IF;
END $$;

-- 4. Definer RPCs / guards on private helpers -----------------------------------
CREATE OR REPLACE FUNCTION public.get_display_profiles(p_ids uuid[])
RETURNS TABLE (id uuid, display_name text, avatar_url text,
               is_student_verified boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.display_name, p.avatar_url, p.is_student_verified
  FROM public.profiles p
  WHERE p.id = ANY ((COALESCE(p_ids, '{}'::uuid[]))[1:200])
    AND loop_private.can_view_display_profile(p.id);
$$;
REVOKE ALL ON FUNCTION public.get_display_profiles(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_display_profiles(uuid[]) TO authenticated;

-- Roster: sole reg_no/gender/bio source, 48h-before-departure to expiry,
-- creator/members only, never on a cancelled ride; own row always full.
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
  member_access boolean;
  full_access boolean;
  display_access boolean;
BEGIN
  IF caller IS NULL OR p_loop_id IS NULL THEN RETURN; END IF;
  SELECT l.creator_id,
         (l.creator_id = caller OR public.is_loop_member(l.id)),
         (l.creator_id = caller OR public.is_loop_member(l.id))
           AND l.status <> 'cancelled'
           AND now() <= l.expires_at
           AND now() >= coalesce(l.departure_time,
                                 l.expires_at - interval '5 hours')
                        - interval '48 hours',
         (l.status IN ('open', 'started', 'active', 'in_progress')
          AND l.expires_at > now()
          AND (l.is_female_only IS NOT TRUE OR public.caller_is_female()))
    INTO host_id, member_access, full_access, display_access
  FROM public.loops l WHERE l.id = p_loop_id;
  IF NOT (member_access OR display_access) THEN RETURN; END IF;

  RETURN QUERY
  SELECT lm.user_id, p.display_name, p.avatar_url, p.is_student_verified,
         CASE WHEN full_access OR lm.user_id = caller THEN p.reg_no END,
         CASE WHEN full_access OR lm.user_id = caller THEN p.gender END,
         CASE WHEN full_access OR lm.user_id = caller THEN p.bio END,
         lm.joined_at
  FROM public.loop_members lm
  JOIN public.profiles p ON p.id = lm.user_id
  WHERE lm.loop_id = p_loop_id
    AND NOT loop_private.block_pair_exists(caller, lm.user_id)
  UNION ALL
  SELECT hp.id, hp.display_name, hp.avatar_url, hp.is_student_verified,
         CASE WHEN full_access OR hp.id = caller THEN hp.reg_no END,
         CASE WHEN full_access OR hp.id = caller THEN hp.gender END,
         CASE WHEN full_access OR hp.id = caller THEN hp.bio END,
         NULL::timestamptz
  FROM public.profiles hp
  WHERE host_id IS NOT NULL
    AND hp.id = host_id
    AND NOT loop_private.block_pair_exists(caller, hp.id)
    AND NOT EXISTS (
      SELECT 1 FROM public.loop_members m
      WHERE m.loop_id = p_loop_id AND m.user_id = host_id
    )
  ORDER BY joined_at NULLS FIRST, user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.get_loop_roster(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_roster(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_loop_contacts(target_loop_id uuid)
RETURNS TABLE (user_id uuid, phone_number text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
BEGIN
  IF caller IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT pc.user_id, pc.phone_number
  FROM public.loops l
  JOIN public.loop_members viewer_m
    ON viewer_m.loop_id = l.id AND viewer_m.user_id = caller
  JOIN public.loop_members owner_m
    ON owner_m.loop_id = l.id
  JOIN public.profile_contacts pc
    ON pc.user_id = owner_m.user_id
  WHERE l.id = target_loop_id
    AND l.status IN ('open', 'started', 'active', 'in_progress')
    AND l.expires_at > now()
    AND now() >= l.departure_time - interval '2 hours'
    AND viewer_m.phone_shared
    AND owner_m.phone_shared
    AND NOT loop_private.block_pair_exists(caller, owner_m.user_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.get_loop_contacts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_contacts(uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_blocked_join()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_creator uuid;
BEGIN
  SELECT creator_id INTO v_creator FROM public.loops WHERE id = NEW.loop_id;
  IF v_creator IS NOT NULL AND v_creator = NEW.user_id THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT lm.user_id AS other_id FROM public.loop_members lm
      WHERE lm.loop_id = NEW.loop_id
      UNION
      SELECT v_creator
    ) others
    WHERE others.other_id IS NOT NULL
      AND others.other_id <> NEW.user_id
      AND loop_private.block_pair_exists(NEW.user_id, others.other_id)
  ) THEN
    RAISE EXCEPTION 'You cannot join this ride.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_blocked_join()
  FROM PUBLIC, anon, authenticated;

-- guard_message_insert restated in 20261135 (chat window); private helper here.
CREATE OR REPLACE FUNCTION public.guard_message_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.loops
    WHERE id = NEW.loop_id
      AND status IN ('open', 'started', 'active', 'in_progress')
      AND expires_at > now()
  ) THEN
    RAISE EXCEPTION 'This ride has ended or been cancelled. Chat is read-only now.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT lm.user_id AS other_id FROM public.loop_members lm
      WHERE lm.loop_id = NEW.loop_id
      UNION
      SELECT l.creator_id FROM public.loops l WHERE l.id = NEW.loop_id
    ) others
    WHERE others.other_id IS NOT NULL
      AND others.other_id <> NEW.user_id
      AND loop_private.block_pair_exists(NEW.user_id, others.other_id)
  ) THEN
    RAISE EXCEPTION 'You cannot post in this ride.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_message_insert()
  FROM PUBLIC, anon, authenticated;

-- Fare board: block-filtered (own rows always returned).
CREATE OR REPLACE FUNCTION public.get_expected_fares()
RETURNS TABLE (
  id uuid, user_id uuid, from_location text, to_location text,
  expected_fare numeric, vehicle_type text, created_at timestamptz,
  display_name text, avatar_url text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ranked AS (
    SELECT f.*,
           row_number() OVER (ORDER BY f.created_at DESC) AS rn
    FROM public.expected_fares f
    WHERE f.user_id = (SELECT auth.uid())
       OR NOT loop_private.block_pair_exists((SELECT auth.uid()), f.user_id)
  )
  SELECT
    r.id,
    CASE WHEN r.user_id = (SELECT auth.uid()) THEN r.user_id
         ELSE NULL::uuid END,
    r.from_location, r.to_location, r.expected_fare, r.vehicle_type,
    r.created_at, p.display_name, p.avatar_url
  FROM ranked r
  LEFT JOIN public.profiles p ON p.id = r.user_id
  WHERE r.rn <= 200 OR r.user_id = (SELECT auth.uid())
  ORDER BY r.created_at DESC;
$$;
REVOKE ALL ON FUNCTION public.get_expected_fares() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_expected_fares() TO authenticated;

-- 5. Drop the public oracles -----------------------------------------------------
DROP FUNCTION IF EXISTS public.caller_blocked_with(uuid);
DROP FUNCTION IF EXISTS public.caller_blocked_in_loop(uuid);
DROP FUNCTION IF EXISTS public.can_view_display_profile(uuid);
DROP FUNCTION IF EXISTS public.can_view_profile(uuid);
DROP FUNCTION IF EXISTS public.block_pair_exists(uuid, uuid);

-- 6. Name/bio/category PII: scrub, then CHECK ------------------------------------
UPDATE public.profiles
SET display_name = coalesce(
      nullif(trim(regexp_replace(
        regexp_replace(display_name,
          '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '', 'gi'),
        '(\+?\d[\s\-().]*){10,}', '', 'g')), ''),
      'Loop member'),
    bio = nullif(trim(regexp_replace(
        regexp_replace(coalesce(bio, ''),
          '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '', 'gi'),
        '(\+?\d[\s\-().]*){10,}', '', 'g')), '')
WHERE public.broadcast_text_has_pii(display_name)
   OR public.broadcast_text_has_pii(bio);

UPDATE public.loops
SET category = NULL
WHERE public.broadcast_text_has_pii(category);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_profiles_name_bio_no_pii'
                   AND conrelid = 'public.profiles'::regclass) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT check_profiles_name_bio_no_pii CHECK (
        NOT public.broadcast_text_has_pii(display_name)
        AND NOT public.broadcast_text_has_pii(bio)
      );
  END IF;
END $$;

-- Category joins the broadcast-PII CHECK (was the uncovered field).
ALTER TABLE public.loops DROP CONSTRAINT IF EXISTS check_loops_broadcast_no_pii;
ALTER TABLE public.loops
  ADD CONSTRAINT check_loops_broadcast_no_pii CHECK (
    NOT public.broadcast_text_has_pii(destination)
    AND NOT public.broadcast_text_has_pii(start_point)
    AND NOT public.broadcast_text_has_pii(purpose)
    AND NOT public.broadcast_text_has_pii(category)
  );

-- 7. Green tick: server-computed from the auth email domain ----------------------
-- protect_profile_updates restated from 20261127 with only the tick rule
-- changed: computed both ways on every write, client value ignored.
CREATE OR REPLACE FUNCTION public.protect_profile_updates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  caller_email text;
  caller uuid := (SELECT auth.uid());
  active_female_rides int;
BEGIN
  NEW.reg_no := nullif(trim(coalesce(NEW.reg_no, '')), '');

  SELECT email INTO caller_email FROM auth.users WHERE id = NEW.id;
  NEW.is_student_verified :=
    split_part(lower(coalesce(caller_email, '')), '@', 2)
      IN ('vitapstudent.ac.in', 'vitap.ac.in');

  IF TG_OP = 'UPDATE' THEN
    IF OLD.reg_no IS NOT NULL AND length(trim(OLD.reg_no)) > 0
       AND caller IS NOT NULL
       AND caller <> '00000000-0000-0000-0000-000000000000'::uuid
       AND upper(coalesce(NEW.reg_no, ''))
           IS DISTINCT FROM upper(trim(OLD.reg_no)) THEN
      RAISE EXCEPTION 'Registration numbers cannot be modified once set. Contact support to correct it.';
    END IF;

    IF OLD.gender = 'female' AND NEW.gender IS DISTINCT FROM 'female' THEN
      SELECT count(*) INTO active_female_rides
      FROM public.loops l
      WHERE l.is_female_only = true
        AND l.status IN ('open', 'started', 'active', 'in_progress')
        AND (
          l.creator_id = NEW.id
          OR EXISTS (
            SELECT 1 FROM public.loop_members lm
            WHERE lm.loop_id = l.id AND lm.user_id = NEW.id
          )
        );
      IF active_female_rides > 0 THEN
        RAISE EXCEPTION 'Cannot change gender while actively hosting or participating in a female-only ride';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.protect_profile_updates()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_profile_updates ON public.profiles;
CREATE TRIGGER trg_protect_profile_updates
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_updates();

-- Backfill: the trigger recomputes the tick on each touched row.
UPDATE public.profiles p
SET is_student_verified = EXISTS (
  SELECT 1 FROM auth.users u
  WHERE u.id = p.id
    AND split_part(lower(coalesce(u.email, '')), '@', 2)
          IN ('vitapstudent.ac.in', 'vitap.ac.in')
)
WHERE p.is_student_verified IS DISTINCT FROM EXISTS (
  SELECT 1 FROM auth.users u
  WHERE u.id = p.id
    AND split_part(lower(coalesce(u.email, '')), '@', 2)
          IN ('vitapstudent.ac.in', 'vitap.ac.in')
);


-- Own block list with names (unblock UI). Only rows where the caller is
-- the blocker; this reveals nothing to the blocked person.
CREATE OR REPLACE FUNCTION public.get_my_blocked_people()
RETURNS TABLE (user_id uuid, display_name text, avatar_url text,
               blocked_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.blocked_id, p.display_name, p.avatar_url, b.created_at
  FROM public.user_blocks b
  LEFT JOIN public.profiles p ON p.id = b.blocked_id
  WHERE b.blocker_id = (SELECT auth.uid())
  ORDER BY b.created_at DESC
  LIMIT 200;
$$;
REVOKE ALL ON FUNCTION public.get_my_blocked_people() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_blocked_people() TO authenticated;

NOTIFY pgrst, 'reload schema';
