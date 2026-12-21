-- ==============================================================================
-- Migration: 20261118_round3_db_security.sql
-- Round-3 DB/security majors (independent re-review of 20261115-17):
--
--   1. Dead-ride chat guard broke account deletion: guard_message_insert
--      (20261117) rejected the service-role system notice (user_id IS NULL)
--      that /api/account/delete inserts into a cancelled loop. System
--      notices are now exempt. This is safe only because clients cannot
--      forge one: messages_insert RLS requires auth.uid() = user_id, so an
--      authenticated NULL-user insert is still denied by policy; only
--      service-role/owner paths (which bypass RLS) can insert NULL-user
--      rows. Verified against the 20261117 policy; no policy change needed.
--   2. Cancelled/ended rides could be resurrected (status -> 'open'),
--      reopening join/chat/phone access on a dead ride. Terminal statuses
--      (ended/cancelled/completed) can no longer transition to a live
--      status, and terminal->terminal relabelling is forbidden except
--      -> 'cancelled' (strictly less visibility; delete_loop on an ended
--      ride keeps working). Create a new ride instead. The female-only
--      reactivation guard (20261116) is untouched and still fires first.
--   3. Profile window defeated by status relabel: can_view_profile keyed
--      the 7-day co-member window off expires_at, which a host could push
--      forward, and cancelled->ended revived visibility. loops gains
--      status_changed_at, server-forced by the lifecycle trigger on insert
--      and on every non-terminal->terminal status change (client writes
--      are overwritten, like joined_at/created_at), backfilled from
--      created_at for existing rows (privacy-safe direction: an old ended
--      ride may lose co-member visibility at deploy, never gains it).
--      Co-member visibility now requires: live ride (expires_at within
--      the last 7 days, covering cron lag), or ended/completed with BOTH
--      status_changed_at and expires_at within the last 7 days -- so
--      ending early, expiring long ago then ending, and cancelled->ended
--      (now rejected outright, and terminal->terminal never refreshes
--      status_changed_at) all fail to extend the window. Cancelled rides
--      still confer nothing. Phone access already required a live,
--      unexpired ride; item 5 bounds it further.
--   4. Board churn: expected_fares / ride_intents caps counted existing
--      rows, so delete+recreate spammed both boards forever. Inserts now
--      also consume append-only quota via consume_db_rate_limit()
--      (20261117): 20 fare posts / 24 h and 20 ride-want posts / 24 h,
--      matching the existing 20-row / 20-active caps, so a legitimate
--      user meets the row cap first and only churn meets the daily cap.
--      Dedup re-posts of an existing intent (RPC ON CONFLICT DO NOTHING)
--      do not consume. Existing in-window rows are seeded into
--      rate_limits so deploy does not reset the caps. Ride-want inserts
--      that are already expired are rejected. purge_old_data() now also
--      deletes expired ride_intents and expected_fares older than 30 days
--      (NULL created_at counts as old: undatable legacy rows are not
--      retained forever). Residual, deliberate: editing an existing
--      fare/intent row in place does not consume quota (insert-only, per
--      spec); the row caps still bound how many edited rows can exist.
--   5. Phone harvesting via hosting (partial, safer default): phone
--      visibility (get_loop_contacts + profile_contacts_select) now also
--      requires departure_time <= now() + 48 hours, on top of the existing
--      live/unexpired/co-member rules. A ride departing further out no
--      longer exposes anyone's number; a ride that departed recently but
--      has not expired keeps phone access for in-ride coordination.
--      Residual: harvesting from rides departing within 48 hours remains
--      possible and is bounded by the append-only create cap
--      (6 rides / 24 h, 20261117) and the join cap (8 / 24 h).
--   6. loop_bans: the banned user can now SELECT their own ban rows
--      (privacy/access claim); other users' bans stay creator-only.
--   7. get_ride_intent_board returns `note` (earliest non-null note in the
--      group, i.e. normally the group creator's) and always includes the
--      caller's own groups even beyond LIMIT 20 (same pattern as
--      get_expected_fares in 20261117). Other groups stay capped at 20.
--   8. avatar_url must be an own-storage public avatars URL
--      (%/storage/v1/object/public/avatars/%) or NULL/'' ('' = no avatar,
--      as the previous check allowed), replacing the https-only check
--      from 20261115. NOT VALID: prod rows are unknown and may hold
--      legacy/OAuth URLs, so existing rows are not re-checked, but every
--      new write is. Residual: the storage host is not pinned (the
--      project host is not known to the migration), so a look-alike path
--      on another https host still passes; the tracking-pixel/arbitrary
--      URL shape is what this closes. Validate after auditing prod rows.
--
-- Schema count changes: no new tables/policies (15 tables, 39 policies);
-- loops +1 column (status_changed_at); board RPC +1 return column (note);
-- avatar CHECK renamed check_profiles_avatar_url_https ->
-- check_profiles_avatar_url_own_storage.
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application (ledger 40, through 20261115; 20261116
-- and 20261117 apply ahead of this file).
-- ==============================================================================

-- 3a. loops.status_changed_at: add, backfill from created_at, then lock -----
ALTER TABLE public.loops
  ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;

-- Backfill touches every row; the quota trigger re-validates
-- participants_limit/total_fare on every update and a pre-trigger legacy
-- row outside those ranges must not abort it (same pattern as 20261116/17).
ALTER TABLE public.loops DISABLE TRIGGER trg_check_active_loops_quota;

UPDATE public.loops
SET status_changed_at = created_at
WHERE status_changed_at IS NULL;

ALTER TABLE public.loops ENABLE TRIGGER trg_check_active_loops_quota;

ALTER TABLE public.loops ALTER COLUMN status_changed_at SET DEFAULT now();
ALTER TABLE public.loops ALTER COLUMN status_changed_at SET NOT NULL;

-- 2 + 3b. Lifecycle guard: no resurrection, no relabel, forced timestamp ----
-- Body otherwise unchanged from 20261116 (departure derivation + horizon).
CREATE OR REPLACE FUNCTION public.guard_loops_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  live_statuses CONSTANT text[] := ARRAY['open', 'started', 'active', 'in_progress'];
  terminal_statuses CONSTANT text[] := ARRAY['ended', 'cancelled', 'completed'];
  reactivating boolean := false;
  schedule_changed boolean := false;
BEGIN
  -- Direct writes that omit departure_time get the app invariant derived,
  -- instead of a NULL that cleanup/purge can never key off.
  IF NEW.departure_time IS NULL THEN
    NEW.departure_time := NEW.expires_at - interval '5 hours';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Server-forced, never client-writable.
    NEW.status_changed_at := clock_timestamp();
  ELSE
    -- A finished ride stays finished: no resurrection into a live status
    -- (reopening join/chat/phone access), and no terminal->terminal
    -- relabel that could revive profile visibility (cancelled->ended).
    -- -> 'cancelled' stays allowed: it only removes visibility, and
    -- delete_loop() soft-cancels without checking the current status.
    IF OLD.status = ANY (terminal_statuses)
       AND NEW.status = ANY (live_statuses) THEN
      RAISE EXCEPTION 'This ride has ended or been cancelled and cannot be reopened. Create a new ride instead.';
    END IF;
    IF OLD.status = ANY (terminal_statuses)
       AND NEW.status = ANY (terminal_statuses)
       AND NEW.status <> OLD.status
       AND NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'A finished ride cannot be relabelled. Create a new ride instead.';
    END IF;

    -- status_changed_at moves only on a real status change, and never on
    -- terminal->terminal, so no relabel sequence refreshes the 7-day
    -- profile window. Client-supplied values are always overwritten.
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT (OLD.status = ANY (terminal_statuses)
                AND NEW.status = ANY (terminal_statuses)) THEN
      NEW.status_changed_at := clock_timestamp();
    ELSE
      NEW.status_changed_at := coalesce(OLD.status_changed_at,
                                        OLD.created_at,
                                        clock_timestamp());
    END IF;

    reactivating := NEW.status = ANY (live_statuses)
      AND NOT (OLD.status = ANY (live_statuses));
    schedule_changed := NEW.departure_time IS DISTINCT FROM OLD.departure_time
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at;
  END IF;

  IF TG_OP = 'INSERT' OR schedule_changed OR reactivating THEN
    IF NEW.departure_time > now() + interval '60 days' THEN
      RAISE EXCEPTION 'Departure time is too far in the future (max 60 days ahead).';
    END IF;
    IF NEW.expires_at > now() + interval '62 days' THEN
      RAISE EXCEPTION 'Ride expiry is too far in the future.';
    END IF;
  END IF;

  -- Reactivating an already-expired ride would reopen joining/chat/phone
  -- access on a ride every policy considers dead; require a live expiry.
  -- (Terminal->live is rejected above; this covers any residual path.)
  IF reactivating AND NEW.expires_at <= now() THEN
    RAISE EXCEPTION 'This ride has already expired. Edit its departure time before reopening it.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_loops_lifecycle()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_loops_lifecycle ON public.loops;
CREATE TRIGGER trg_guard_loops_lifecycle
  BEFORE INSERT OR UPDATE ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.guard_loops_lifecycle();

-- 3c. can_view_profile: window keyed off status change, not relabels --------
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
        -- Cancelled rides never confer profile visibility.
        AND l.status <> 'cancelled'
        AND (
          -- Live ride, or expired within the last 7 days awaiting the
          -- expiry cron (expires_at is lifetime-capped, 20261117).
          (l.status IN ('open', 'started', 'active', 'in_progress')
           AND l.expires_at > now() - interval '7 days')
          -- Finished ride: 7 days after it actually finished. Both
          -- bounds apply, so ending early cannot stretch the window to
          -- a far-future expires_at, and ending a long-expired ride
          -- cannot revive it.
          OR (l.status IN ('ended', 'completed')
              AND l.status_changed_at > now() - interval '7 days'
              AND l.expires_at > now() - interval '7 days')
        )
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

-- 1. System notices (user_id IS NULL) may enter a dead ride's chat ----------
-- Authenticated clients still cannot insert NULL-user rows:
-- messages_insert requires auth.uid() = user_id (20261117). Only
-- service-role/owner paths bypass RLS, and account deletion is one.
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
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_message_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_message_insert ON public.messages;
CREATE TRIGGER trg_guard_message_insert
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.guard_message_insert();

-- 4a. Seed append-only fare/intent quota from in-window rows -----------------
INSERT INTO public.rate_limits (key, count, reset_at)
SELECT 'dbcap:fare:' || user_id::text,
       count(*)::integer,
       min(created_at) + interval '24 hours'
FROM public.expected_fares
WHERE created_at > now() - interval '24 hours'
GROUP BY user_id
ON CONFLICT (key) DO UPDATE
  SET count = GREATEST(public.rate_limits.count, EXCLUDED.count),
      reset_at = GREATEST(public.rate_limits.reset_at, EXCLUDED.reset_at);

INSERT INTO public.rate_limits (key, count, reset_at)
SELECT 'dbcap:intent:' || user_id::text,
       count(*)::integer,
       min(created_at) + interval '24 hours'
FROM public.ride_intents
WHERE created_at > now() - interval '24 hours'
GROUP BY user_id
ON CONFLICT (key) DO UPDATE
  SET count = GREATEST(public.rate_limits.count, EXCLUDED.count),
      reset_at = GREATEST(public.rate_limits.reset_at, EXCLUDED.reset_at);

-- 4b. expected_fares: row cap (20261117 body) + append-only daily cap -------
-- Row cap is checked first so hitting it does not burn daily quota; a
-- statement that fails later rolls the consume back with it.
CREATE OR REPLACE FUNCTION public.enforce_expected_fares_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.user_id::text, 0)
  );

  SELECT count(*) INTO existing_count
  FROM public.expected_fares
  WHERE user_id = NEW.user_id
    AND id <> NEW.id;

  IF existing_count >= 20 THEN
    RAISE EXCEPTION 'Too many expected-fare entries (max 20). Delete an old one first.';
  END IF;

  -- Append-only: deleting a fare never refunds the daily post quota.
  IF TG_OP = 'INSERT'
     AND NOT public.consume_db_rate_limit('fare', NEW.user_id, 20, 86400000) THEN
    RAISE EXCEPTION 'Too many expected-fare entries posted in the last 24 hours. Please try again later.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_expected_fares_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_expected_fares_cap ON public.expected_fares;
CREATE TRIGGER trg_expected_fares_cap
  BEFORE INSERT OR UPDATE OF user_id ON public.expected_fares
  FOR EACH ROW EXECUTE FUNCTION public.enforce_expected_fares_cap();

-- 4c. ride_intents: expired-insert reject + append-only daily cap -----------
-- Body otherwise unchanged from 20261117. The dedup early-return stays
-- before the consume so re-posting an existing intent is free.
CREATE OR REPLACE FUNCTION public.guard_ride_intent_bounds()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  active_count integer;
  date_changed boolean := false;
  newly_active boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    date_changed := NEW.depart_date IS DISTINCT FROM OLD.depart_date;
    newly_active := NEW.user_id IS DISTINCT FROM OLD.user_id
      OR OLD.expires_at <= now();
  END IF;

  -- An intent that is already expired can never appear on the board;
  -- inserting one is only churn (or a past-date post). Reject it.
  IF TG_OP = 'INSERT' AND NEW.expires_at <= now() THEN
    RAISE EXCEPTION 'This ride want has already expired. Pick a future date.';
  END IF;

  IF TG_OP = 'INSERT' OR date_changed THEN
    IF NEW.depart_date > current_date + 60 THEN
      RAISE EXCEPTION 'Ride-want date is too far in the future (max 60 days ahead).';
    END IF;
  END IF;

  IF NEW.expires_at > now()
     AND (TG_OP = 'INSERT' OR newly_active) THEN
    IF TG_OP = 'INSERT' AND EXISTS (
      SELECT 1 FROM public.ride_intents
      WHERE user_id = NEW.user_id
        AND destination_key = NEW.destination_key
        AND depart_date = NEW.depart_date
    ) THEN
      RETURN NEW;
    END IF;

    PERFORM pg_advisory_xact_lock(
      hashtextextended('loop-user-cap:' || NEW.user_id::text, 0)
    );

    SELECT count(*) INTO active_count
    FROM public.ride_intents
    WHERE user_id = NEW.user_id
      AND expires_at > now()
      AND id <> NEW.id;

    IF active_count >= 20 THEN
      RAISE EXCEPTION 'Too many active ride wants (max 20). Remove an old one first.';
    END IF;
  END IF;

  -- Append-only: deleting a ride want never refunds the daily post quota.
  IF TG_OP = 'INSERT'
     AND NOT public.consume_db_rate_limit('intent', NEW.user_id, 20, 86400000) THEN
    RAISE EXCEPTION 'Too many ride wants posted in the last 24 hours. Please try again later.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_ride_intent_bounds()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_ride_intent_bounds ON public.ride_intents;
CREATE TRIGGER trg_guard_ride_intent_bounds
  BEFORE INSERT OR UPDATE ON public.ride_intents
  FOR EACH ROW EXECUTE FUNCTION public.guard_ride_intent_bounds();

-- 4d. purge_old_data also reaps board rows ------------------------------------
CREATE OR REPLACE FUNCTION public.purge_old_data()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.expire_old_loops();
  PERFORM public.cleanup_old_rides();

  -- Expired ride wants are invisible on the board; delete them instead
  -- of retaining them (and their notes) forever.
  DELETE FROM public.ride_intents
  WHERE expires_at <= now();

  -- Fare board retention: 30 days. NULL created_at is a pre-20261116
  -- legacy row of unknown age; it is treated as old, not kept forever.
  DELETE FROM public.expected_fares
  WHERE created_at IS NULL
     OR created_at < now() - interval '30 days';
END;
$$;

REVOKE ALL ON FUNCTION public.purge_old_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_data() TO service_role;

-- 5. Phone visibility only for rides departing within 48 hours --------------
-- (Residual imminent-ride harvesting is bounded by the create/join caps;
-- see header item 5.)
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
    AND l.departure_time <= now() + interval '48 hours'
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
        AND l.departure_time <= now() + interval '48 hours'
        AND (l.creator_id = profile_contacts.user_id
          OR (l.creator_id = (SELECT auth.uid()))
          OR viewer_m.joined_at < owner_m.joined_at)
    )
  );

-- 6. Banned users can see their own ban rows ---------------------------------
DROP POLICY IF EXISTS "loop_bans_select" ON public.loop_bans;
CREATE POLICY "loop_bans_select" ON public.loop_bans
  FOR SELECT TO authenticated
  USING (
    public.is_loop_creator(loop_id)
    OR user_id = (SELECT auth.uid())
  );

-- 7. Board: return note, always include the caller's own groups -------------
-- Return type changes (new note column), so drop + recreate.
DROP FUNCTION IF EXISTS public.get_ride_intent_board();
CREATE FUNCTION public.get_ride_intent_board()
RETURNS TABLE (
  destination_key text,
  depart_date date,
  intent_count integer,
  has_mine boolean,
  first_depart_time time,
  is_creator boolean,
  note text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid;
BEGIN
  v_caller_id := public.current_caller_id();

  RETURN QUERY
  WITH grouped AS (
    SELECT
      r.destination_key AS g_destination_key,
      r.depart_date AS g_depart_date,
      count(*)::integer AS g_intent_count,
      coalesce(bool_or(r.user_id = v_caller_id), false) AS g_has_mine,
      min(r.depart_time) AS g_first_depart_time,
      coalesce((array_agg(r.user_id ORDER BY r.created_at ASC, r.id ASC))[1] = v_caller_id, false) AS g_is_creator,
      -- Earliest non-null note in the group (normally the creator's).
      (array_agg(r.note ORDER BY r.created_at ASC, r.id ASC)
         FILTER (WHERE r.note IS NOT NULL))[1] AS g_note
    FROM public.ride_intents r
    WHERE r.expires_at >= now()
      AND r.depart_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date
    GROUP BY r.destination_key, r.depart_date
  ),
  ranked AS (
    SELECT
      g.*,
      row_number() OVER (
        ORDER BY g.g_intent_count DESC, g.g_depart_date ASC, g.g_destination_key ASC
      ) AS rn
    FROM grouped g
  )
  SELECT
    r.g_destination_key,
    r.g_depart_date,
    r.g_intent_count,
    r.g_has_mine,
    r.g_first_depart_time,
    r.g_is_creator,
    r.g_note
  FROM ranked r
  WHERE r.rn <= 20
     OR r.g_has_mine
  ORDER BY r.g_intent_count DESC, r.g_depart_date ASC, r.g_destination_key ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_ride_intent_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ride_intent_board() TO authenticated;

-- 8. avatar_url: own-storage public avatars shape only -----------------------
-- NOT VALID (prod rows unknown; see header). New writes are still checked.
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS check_profiles_avatar_url_https;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_profiles_avatar_url_own_storage'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT check_profiles_avatar_url_own_storage
      CHECK (
        avatar_url IS NULL
        OR avatar_url = ''
        OR (avatar_url LIKE 'https://%/storage/v1/object/public/avatars/%'
            AND length(avatar_url) <= 2048)
      ) NOT VALID;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
