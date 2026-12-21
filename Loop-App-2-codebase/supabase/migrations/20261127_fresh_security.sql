-- ==============================================================================
-- Migration: 20261127_fresh_security.sql
-- Fresh-eyes review security majors 1-6 (REPORT_FRESH.md). Items 7 (SOS host
-- reg-no) and 8 (whitelist revocation caller) are app-side in the same round:
-- SosModal fetches the member roster for the host reg-no before composing,
-- and /api/cleanup now calls syncWhitelistToDatabase() so the scheduled
-- cleanup revokes whitelist rows removed from the env list.
--
-- 1. Ban trick: a client ban insert is server-forced (banned_by = caller,
--    created_at = now) and only allowed when the caller hosts the ride AND
--    the target is a current member or provably was one (they have a
--    message in the ride). Host-removal auto-ban moves to BEFORE DELETE so
--    the member row still exists as evidence when the ban is inserted.
--    can_view_display_profile no longer grants display fields merely
--    because the caller banned the target (the host's banned list falls
--    back to "Former member"). Legacy bans whose banned_by is not the ride
--    creator (forged framing rows) are deleted; future created_at clamped.
--    Residual: a member who left silently (never messaged) cannot be
--    banned after leaving; the host can remove+ban them if they rejoin.
--    Tombstone-restored bans (target = caller, banned_by NULL) and
--    service-role inserts (no auth.uid()) are exempt from the client guard;
--    RLS still rejects a direct self-ban.
--
-- 2. Roster PII: get_loop_roster returns reg_no/gender/bio only to the
--    creator/members of a LIVE (open/started/active/in_progress),
--    unexpired ride, and only from 48h before departure. Cancelled/ended/
--    past rides and far-future rides return display fields only to
--    members (pre-join display access is unchanged: live rides only).
--    This bounds join-read-leave harvesting: joining a far-future ride no
--    longer instantly exposes co-members' full profiles (the existing
--    8-joins/24h cap still applies). Location pins: messages_select hides
--    maps-link messages created before the caller's joined_at (the author
--    and the host still see them), so late joiners cannot read pins shared
--    before they joined. Residual: can_view_profile's documented 7-day
--    co-member window still serves full profile rows to co-members of a
--    recently ended ride via direct reads; the roster RPC is stricter.
--
-- 3. Shared-driver doxxing: the FIRST report hides the listing immediately
--    (pending review; there is still no review queue — moderation unhides
--    via service role, and any later report re-hides). Existing reported
--    listings are hidden by this migration. The adder can delete their own
--    listing even when reported/hidden, so a doxxed number can always be
--    removed by whoever posted it: the number and votes are deleted,
--    reports are retained with driver_id SET NULL and reason scrubbed
--    (reporter link kept for abuse/tombstone handling; the listing itself
--    is gone). The directory RPC returns the adder's own hidden listing
--    (is_hidden = true, sorted first) so they can find and delete it, and
--    no longer returns added_by. Direct table access is column-scoped:
--    authenticated gets SELECT(id, is_hidden) + DELETE only (no INSERT —
--    the add RPC is the only client write path; no phone/name enumeration
--    beyond the directory RPC's 500-row cap). Dedupe probing via
--    add_shared_trusted_driver now consumes a 10/24h probe cap and a
--    hidden listing not owned by the caller returns id = NULL, so the
--    "is this number listed/moderated?" oracle is bounded, not unlimited.
--    Residual: delete + re-add resets votes/reports linkage for that
--    number (bounded by the 5-adds/24h cap); number removal wins.
--
-- 4. Reg-no: unique case-insensitively (partial unique index on
--    lower(trim(reg_no)) where non-empty) and locked once set for clients
--    (service role can still correct it). Empty strings normalize to NULL.
--    Existing duplicates: the keeper is the verified profile first, then
--    the earliest auth account, then lowest id; every other duplicate is
--    cleared to NULL so that student re-enters their own reg-no (the
--    migration never fails on duplicates and never guesses which of two
--    verified claimants is real beyond account age).
--
-- 5. Female-only bait-and-switch: turning is_female_only off is blocked
--    (DB trigger) once any non-host member has joined. Capacity shrink
--    below the current roster is blocked in the same guard (the quota
--    trigger already did this; this is the explicit member-protection
--    twin). Any destination/start_point change resets phone-sharing
--    consent for every member (consent was given for that route; this
--    covers changes after the 2h reveal window as well as before it).
--
-- 6. Broadcast PII: loops.destination/start_point/purpose and
--    expected_fares.from_location/to_location reject phone-like digit
--    runs (10+ digits, separators allowed) and email addresses via a
--    validated CHECK on broadcast_text_has_pii(). Legacy violating values
--    are replaced ('Location removed' / purpose NULL) before the CHECK is
--    added, so already-broadcast PII stops being served. The UI validates
--    the same rule before submit (src/lib/dbBounds.ts).
--
-- Schema counts: tables/policies unchanged in count (messages_select and
-- shared_drivers_select/delete policies replaced in place); +4 triggers
-- (ban guard, report hide, loop member protections, route consent reset;
-- auto-ban retimed, not added), +2 CHECK constraints, +1 unique index.
-- Deploy order: ship app + migration together (report/delete copy and
-- the directory RPC shape change with this file).
-- Idempotent / guarded for plain-Postgres CI rebuilds and production.
-- ==============================================================================

-- ---------------------------------------------------------------------------
-- 1a. Legacy forged bans: banned_by must be the ride creator (or NULL for
-- tombstone-restored rows). Anything else was client-forged framing.
-- ---------------------------------------------------------------------------
DELETE FROM public.loop_bans b
USING public.loops l
WHERE l.id = b.loop_id
  AND b.banned_by IS NOT NULL
  AND b.banned_by IS DISTINCT FROM l.creator_id;

UPDATE public.loop_bans
SET created_at = now()
WHERE created_at IS NULL OR created_at > now();

-- 1b. Ban insert guard: server-forced fields + member evidence --------------
CREATE OR REPLACE FUNCTION public.guard_loop_ban_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
BEGIN
  NEW.created_at := clock_timestamp();

  -- Service role / moderation / cron: no client identity to force.
  IF caller IS NULL
     OR caller = '00000000-0000-0000-0000-000000000000'::uuid THEN
    RETURN NEW;
  END IF;

  -- Tombstone restore inserts a ban against the re-registering user
  -- themself with banned_by NULL. A direct client self-ban with this
  -- shape still fails the loop_bans_insert RLS policy (user_id <> uid),
  -- which is evaluated after BEFORE triggers.
  IF NEW.user_id = caller AND NEW.banned_by IS NULL THEN
    RETURN NEW;
  END IF;

  NEW.banned_by := caller;

  IF NOT EXISTS (
    SELECT 1 FROM public.loops l
    WHERE l.id = NEW.loop_id AND l.creator_id = caller
  ) THEN
    RAISE EXCEPTION 'Only the ride host can ban a member from this ride.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.loop_members lm
    WHERE lm.loop_id = NEW.loop_id AND lm.user_id = NEW.user_id
  ) AND NOT EXISTS (
    SELECT 1 FROM public.messages m
    WHERE m.loop_id = NEW.loop_id AND m.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'Only a current or former member of this ride can be banned.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_loop_ban_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_loop_ban_insert ON public.loop_bans;
CREATE TRIGGER trg_guard_loop_ban_insert
  BEFORE INSERT ON public.loop_bans
  FOR EACH ROW EXECUTE FUNCTION public.guard_loop_ban_insert();

-- 1c. Auto-ban on host removal: BEFORE DELETE, so the member row still
-- exists as the ban guard's evidence (body unchanged from 20261117).
DROP TRIGGER IF EXISTS trg_auto_ban_removed_member ON public.loop_members;
CREATE TRIGGER trg_auto_ban_removed_member
  BEFORE DELETE ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.auto_ban_removed_member();

-- 1d. Display profile: banning someone no longer unlocks their profile -----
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
  );
$$;
REVOKE ALL ON FUNCTION public.can_view_display_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_display_profile(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2a. Roster: PII only for members of a live, unexpired ride within 48h
-- of departure; display fields otherwise (members always, pre-join only
-- on live rides as before).
-- ---------------------------------------------------------------------------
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
           AND l.status IN ('open', 'started', 'active', 'in_progress')
           AND l.expires_at > now()
           AND now() >= coalesce(l.departure_time,
                                 l.expires_at - interval '5 hours')
                        - interval '48 hours',
         (l.status IN ('open', 'started', 'active', 'in_progress')
          AND l.expires_at > now()
          AND (l.is_female_only IS NOT TRUE OR public.caller_is_female()))
    INTO host_id, member_access, full_access, display_access
  FROM public.loops l WHERE l.id = p_loop_id;
  IF host_id IS NULL OR NOT (member_access OR display_access) THEN RETURN; END IF;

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

-- 2b. Location pins: late joiners cannot read maps-link messages from
-- before they joined (author and host exempt).
DROP POLICY IF EXISTS "messages_select" ON public.messages;
CREATE POLICY "messages_select" ON public.messages
  FOR SELECT TO authenticated
  USING (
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
  );

-- ---------------------------------------------------------------------------
-- 3a. First report hides the listing pending review. Existing reported
-- listings hide now too.
-- ---------------------------------------------------------------------------
UPDATE public.shared_trusted_drivers d
SET is_hidden = true
WHERE d.is_hidden = false
  AND EXISTS (
    SELECT 1 FROM public.shared_driver_reports r WHERE r.driver_id = d.id
  );

CREATE OR REPLACE FUNCTION public.hide_reported_shared_driver()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.shared_trusted_drivers
  SET is_hidden = true
  WHERE id = NEW.driver_id AND is_hidden = false;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.hide_reported_shared_driver()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_hide_reported_shared_driver
  ON public.shared_driver_reports;
CREATE TRIGGER trg_hide_reported_shared_driver
  AFTER INSERT ON public.shared_driver_reports
  FOR EACH ROW EXECUTE FUNCTION public.hide_reported_shared_driver();

-- 3b. Adder can always delete their own listing (reported/hidden included).
-- Reports survive detached + reason-scrubbed; votes cascade with the row.
ALTER TABLE public.shared_driver_reports
  ALTER COLUMN driver_id DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'shared_driver_reports_driver_id_fkey'
      AND conrelid = 'public.shared_driver_reports'::regclass
  ) THEN
    ALTER TABLE public.shared_driver_reports
      DROP CONSTRAINT shared_driver_reports_driver_id_fkey;
  END IF;
  ALTER TABLE public.shared_driver_reports
    ADD CONSTRAINT shared_driver_reports_driver_id_fkey
    FOREIGN KEY (driver_id) REFERENCES public.shared_trusted_drivers(id)
    ON DELETE SET NULL;
END $$;

DROP POLICY IF EXISTS "shared_drivers_delete" ON public.shared_trusted_drivers;
CREATE POLICY "shared_drivers_delete" ON public.shared_trusted_drivers
  FOR DELETE TO authenticated
  USING (added_by = (SELECT auth.uid()));

-- Guard trigger repurposed: scrub report reasons before the listing (and
-- its number) is deleted, so retained reports carry no free text.
CREATE OR REPLACE FUNCTION public.guard_shared_driver_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.shared_driver_reports
  SET reason = NULL
  WHERE driver_id = OLD.id AND reason IS NOT NULL;
  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_shared_driver_delete()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_shared_driver_delete
  ON public.shared_trusted_drivers;
CREATE TRIGGER trg_guard_shared_driver_delete
  BEFORE DELETE ON public.shared_trusted_drivers
  FOR EACH ROW EXECUTE FUNCTION public.guard_shared_driver_delete();

-- 3c. Direct table access column-scoped: no name/phone enumeration and no
-- direct inserts (add RPC only). SELECT(id, is_hidden) keeps DELETE ...
-- RETURNING id and the vote/report policy subqueries working.
REVOKE SELECT, INSERT, UPDATE ON TABLE public.shared_trusted_drivers
  FROM authenticated;
GRANT SELECT (id, is_hidden), DELETE
  ON TABLE public.shared_trusted_drivers TO authenticated;

DROP POLICY IF EXISTS "shared_drivers_select" ON public.shared_trusted_drivers;
CREATE POLICY "shared_drivers_select" ON public.shared_trusted_drivers
  FOR SELECT TO authenticated
  USING (is_hidden = false OR added_by = (SELECT auth.uid()));

-- Vote/report insert policies must see hidden listings' existence (a
-- second report on a hidden listing should hit the one-report unique
-- constraint, not an RLS error; votes still require a visible listing).
-- Definer helper so the select policy above does not blind them.
CREATE OR REPLACE FUNCTION public.shared_driver_interactable(
  p_driver_id uuid,
  p_require_visible boolean
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shared_trusted_drivers d
    WHERE d.id = p_driver_id
      AND (NOT p_require_visible OR d.is_hidden = false)
  );
$$;
REVOKE ALL ON FUNCTION public.shared_driver_interactable(uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shared_driver_interactable(uuid, boolean)
  TO authenticated;

DROP POLICY IF EXISTS "shared_driver_votes_insert"
  ON public.shared_driver_votes;
CREATE POLICY "shared_driver_votes_insert" ON public.shared_driver_votes
  FOR INSERT TO authenticated
  WITH CHECK (
    voter_id = (SELECT auth.uid())
    AND public.shared_driver_interactable(driver_id, true)
  );

DROP POLICY IF EXISTS "shared_driver_reports_insert"
  ON public.shared_driver_reports;
CREATE POLICY "shared_driver_reports_insert" ON public.shared_driver_reports
  FOR INSERT TO authenticated
  WITH CHECK (
    reporter_id = (SELECT auth.uid())
    AND public.shared_driver_interactable(driver_id, false)
  );

-- 3d. Directory RPC: own hidden listing visible to its adder (to delete
-- it), can_delete = is_mine, added_by no longer exposed.
DROP FUNCTION IF EXISTS public.get_shared_trusted_drivers();
CREATE FUNCTION public.get_shared_trusted_drivers()
RETURNS TABLE (
  id uuid,
  driver_name text,
  vehicle_type text,
  phone_number text,
  phone_normalized text,
  is_mine boolean,
  can_delete boolean,
  is_hidden boolean,
  created_at timestamptz,
  upvotes integer,
  downvotes integer,
  vote_count integer,
  rating_percent integer,
  my_vote smallint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    d.id,
    d.driver_name,
    d.vehicle_type,
    d.phone_normalized,
    d.phone_normalized,
    coalesce(d.added_by = (SELECT auth.uid()), false),
    coalesce(d.added_by = (SELECT auth.uid()), false),
    d.is_hidden,
    d.created_at,
    CASE WHEN count(v.vote) >= 5
      THEN count(v.vote) FILTER (WHERE v.vote = 1)::integer END,
    CASE WHEN count(v.vote) >= 5
      THEN count(v.vote) FILTER (WHERE v.vote = -1)::integer END,
    CASE WHEN count(v.vote) >= 5
      THEN count(v.vote)::integer END,
    CASE WHEN count(v.vote) >= 5
      THEN round(100.0 * count(v.vote) FILTER (WHERE v.vote = 1)
                 / count(v.vote))::integer
    END,
    max(v.vote) FILTER (WHERE v.voter_id = (SELECT auth.uid()))
  FROM public.shared_trusted_drivers d
  LEFT JOIN public.shared_driver_votes v ON v.driver_id = d.id
  WHERE (SELECT auth.uid()) IS NOT NULL
    AND (d.is_hidden = false OR d.added_by = (SELECT auth.uid()))
  GROUP BY d.id
  ORDER BY
    d.is_hidden DESC,
    CASE WHEN count(v.vote) >= 5
      THEN round(100.0 * count(v.vote) FILTER (WHERE v.vote = 1)
                 / count(v.vote))::integer
    END DESC NULLS LAST,
    count(v.vote) DESC,
    d.created_at DESC
  LIMIT 500;
$$;

REVOKE ALL ON FUNCTION public.get_shared_trusted_drivers() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shared_trusted_drivers() TO authenticated;

-- 3e. Add RPC: dedupe hits consume a probe cap; a hidden listing owned by
-- someone else returns id = NULL (bounded oracle, no id leak).
CREATE OR REPLACE FUNCTION public.add_shared_trusted_driver(
  p_driver_name text,
  p_vehicle_type text,
  p_phone_number text
)
RETURNS TABLE (id uuid, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  digits text := regexp_replace(coalesce(p_phone_number, ''), '\D', '', 'g');
  normalized text;
  existing record;
BEGIN
  IF caller IS NULL THEN
    RAISE EXCEPTION 'Not signed in.';
  END IF;

  IF length(digits) = 15 AND digits LIKE '00910%' THEN
    normalized := substring(digits FROM 6);
  ELSIF length(digits) = 14 AND digits LIKE '0091%' THEN
    normalized := substring(digits FROM 5);
  ELSIF length(digits) = 13 AND digits LIKE '910%' THEN
    normalized := substring(digits FROM 4);
  ELSIF length(digits) = 12 AND digits LIKE '91%' THEN
    normalized := substring(digits FROM 3);
  ELSIF length(digits) = 11 AND digits LIKE '0%' THEN
    normalized := substring(digits FROM 2);
  ELSE
    normalized := digits;
  END IF;

  IF normalized !~ '^[6-9][0-9]{9}$' THEN
    RAISE EXCEPTION 'Enter a valid 10-digit mobile number.';
  END IF;

  SELECT d.id, d.is_hidden, d.added_by INTO existing
  FROM public.shared_trusted_drivers d
  WHERE d.phone_normalized = normalized;
  IF FOUND THEN
    IF NOT public.consume_db_rate_limit(
         'shared_driver_probe', caller, 10, 86400000) THEN
      RAISE EXCEPTION 'Too many driver lookups in the last 24 hours. Please try again later.';
    END IF;
    IF existing.is_hidden
       AND existing.added_by IS DISTINCT FROM caller THEN
      RETURN QUERY SELECT NULL::uuid, false;
    ELSE
      RETURN QUERY SELECT existing.id, false;
    END IF;
    RETURN;
  END IF;

  BEGIN
    RETURN QUERY
    INSERT INTO public.shared_trusted_drivers
      (driver_name, vehicle_type, phone_number, added_by)
    VALUES (p_driver_name, p_vehicle_type, normalized, caller)
    RETURNING shared_trusted_drivers.id, true;
  EXCEPTION WHEN unique_violation THEN
    -- Lost a concurrent add of the same number; same bounded answer.
    IF NOT public.consume_db_rate_limit(
         'shared_driver_probe', caller, 10, 86400000) THEN
      RAISE EXCEPTION 'Too many driver lookups in the last 24 hours. Please try again later.';
    END IF;
    SELECT d.id, d.is_hidden, d.added_by INTO existing
    FROM public.shared_trusted_drivers d
    WHERE d.phone_normalized = normalized;
    IF existing.is_hidden
       AND existing.added_by IS DISTINCT FROM caller THEN
      RETURN QUERY SELECT NULL::uuid, false;
    ELSE
      RETURN QUERY SELECT existing.id, false;
    END IF;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.add_shared_trusted_driver(text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_shared_trusted_driver(text, text, text)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Reg-no: normalize, dedupe safely, unique case-insensitively, lock
-- once set (clients; service role can correct).
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles DISABLE TRIGGER trg_protect_profile_updates;

UPDATE public.profiles
SET reg_no = nullif(trim(reg_no), '')
WHERE reg_no IS NOT NULL
  AND reg_no IS DISTINCT FROM nullif(trim(reg_no), '');

-- Keeper per normalized reg-no: verified first, earliest account, lowest
-- id. Other duplicates cleared so those students re-enter their own.
WITH ranked AS (
  SELECT p.id,
         row_number() OVER (
           PARTITION BY lower(p.reg_no)
           ORDER BY coalesce(p.is_student_verified, false) DESC,
                    u.created_at ASC NULLS LAST,
                    p.id ASC
         ) AS rn
  FROM public.profiles p
  LEFT JOIN auth.users u ON u.id = p.id
  WHERE p.reg_no IS NOT NULL
)
UPDATE public.profiles p
SET reg_no = NULL
FROM ranked r
WHERE r.id = p.id AND r.rn > 1;

ALTER TABLE public.profiles ENABLE TRIGGER trg_protect_profile_updates;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_reg_no_lower_key
  ON public.profiles (lower(trim(reg_no)))
  WHERE reg_no IS NOT NULL AND trim(reg_no) <> '';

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

  IF NEW.is_student_verified = true THEN
    SELECT email INTO caller_email FROM auth.users WHERE id = NEW.id;
    caller_email := lower(coalesce(caller_email, ''));

    IF split_part(caller_email, '@', 2)
         NOT IN ('vitapstudent.ac.in', 'vitap.ac.in') THEN
      NEW.is_student_verified := false;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Locked once set, verified or not (case-only changes are the same
    -- reg-no). Service role (no client uid) can still correct a claim.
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

-- ---------------------------------------------------------------------------
-- 5. Member protections on ride edits + route-change consent reset.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_loop_member_protections()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  roster_count int;
BEGIN
  IF caller IS NULL
     OR caller = '00000000-0000-0000-0000-000000000000'::uuid THEN
    RETURN NEW;
  END IF;

  IF OLD.is_female_only IS TRUE AND NEW.is_female_only IS NOT TRUE
     AND EXISTS (
       SELECT 1 FROM public.loop_members lm
       WHERE lm.loop_id = NEW.id
         AND lm.user_id IS DISTINCT FROM NEW.creator_id
     ) THEN
    RAISE EXCEPTION 'Female-only cannot be turned off after other members have joined this ride.';
  END IF;

  IF NEW.participants_limit < OLD.participants_limit THEN
    SELECT count(*) INTO roster_count
    FROM public.loop_members
    WHERE loop_id = NEW.id;
    IF NEW.participants_limit < roster_count THEN
      RAISE EXCEPTION 'Passenger capacity cannot be below the current number of riders (%). Remove riders first.', roster_count;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_loop_member_protections()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_loop_member_protections ON public.loops;
CREATE TRIGGER trg_guard_loop_member_protections
  BEFORE UPDATE ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.guard_loop_member_protections();

-- Route change = new ride plan: phone consent resets for everyone, in or
-- out of the reveal window (reuses the schedule-change reset function).
DROP TRIGGER IF EXISTS trg_reset_phone_consent_on_route_change
  ON public.loops;
CREATE TRIGGER trg_reset_phone_consent_on_route_change
  AFTER UPDATE OF destination, start_point ON public.loops
  FOR EACH ROW
  WHEN (
    lower(trim(coalesce(NEW.destination, '')))
      IS DISTINCT FROM lower(trim(coalesce(OLD.destination, '')))
    OR lower(trim(coalesce(NEW.start_point, '')))
      IS DISTINCT FROM lower(trim(coalesce(OLD.start_point, '')))
  )
  EXECUTE FUNCTION public.reset_phone_consent_on_schedule_change();

-- ---------------------------------------------------------------------------
-- 6. Broadcast fields carry no phone/email PII.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.broadcast_text_has_pii(p_text text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_text IS NOT NULL AND (
    p_text ~ '(\+?\d[\s\-().]*){10,}'
    OR p_text ~* '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
  );
$$;

REVOKE ALL ON FUNCTION public.broadcast_text_has_pii(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.broadcast_text_has_pii(text)
  TO authenticated, service_role;

-- Stop serving already-broadcast PII before validating the CHECKs.
UPDATE public.loops
SET destination = CASE WHEN public.broadcast_text_has_pii(destination)
                       THEN 'Location removed' ELSE destination END,
    start_point = CASE WHEN public.broadcast_text_has_pii(start_point)
                       THEN 'Location removed' ELSE start_point END,
    purpose = CASE WHEN public.broadcast_text_has_pii(purpose)
                   THEN NULL ELSE purpose END
WHERE public.broadcast_text_has_pii(destination)
   OR public.broadcast_text_has_pii(start_point)
   OR public.broadcast_text_has_pii(purpose);

UPDATE public.expected_fares
SET from_location = CASE WHEN public.broadcast_text_has_pii(from_location)
                         THEN 'Location removed' ELSE from_location END,
    to_location = CASE WHEN public.broadcast_text_has_pii(to_location)
                       THEN 'Location removed' ELSE to_location END
WHERE public.broadcast_text_has_pii(from_location)
   OR public.broadcast_text_has_pii(to_location);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_loops_broadcast_no_pii'
      AND conrelid = 'public.loops'::regclass
  ) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_broadcast_no_pii CHECK (
        NOT public.broadcast_text_has_pii(destination)
        AND NOT public.broadcast_text_has_pii(start_point)
        AND NOT public.broadcast_text_has_pii(purpose)
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_expected_fares_broadcast_no_pii'
      AND conrelid = 'public.expected_fares'::regclass
  ) THEN
    ALTER TABLE public.expected_fares
      ADD CONSTRAINT check_expected_fares_broadcast_no_pii CHECK (
        NOT public.broadcast_text_has_pii(from_location)
        AND NOT public.broadcast_text_has_pii(to_location)
      );
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
