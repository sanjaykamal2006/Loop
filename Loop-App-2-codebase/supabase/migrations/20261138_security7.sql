-- =============================================================================
-- Migration: 20261138_security7.sql
-- Security round (findings A1, A2, B2, B3 from the 2026-12-23 audit).
--
-- 1. Fake reports (A1): a ride the host ended/cancelled BEFORE departure
--    never happened, so it can never ground a report or a no-show mark.
--    co_riders_present now excludes every terminal status reached before
--    the effective departure (not just cancelled), submit_report requires
--    departure to have actually passed (2h ago, or ended/completed at or
--    after departure), and a cancelled ride grounds neither reports nor
--    no-show marks at any time.
--
-- 2. Phone harvest (A2): sharing ON requires your own number on file
--    (trigger + RPC), consent time is server-stamped
--    (loop_members.phone_shared_at), and reveal is pairwise: a viewer who
--    joined inside/after the 2h reveal window only sees an owner's
--    number if the owner (re)consented at/after the viewer joined.
--    Members who joined before the window keep the normal mutual flow.
--    Both read paths (get_loop_contacts + profile_contacts policy) carry
--    the identical rule, and the viewer must have a number of their own.
--
-- 3. Forged announcements/cards (B2/B3): messages gain a structured
--    kind + payload, validated by trigger (host_update = host only,
--    return_trip = sender's own real reversed-route ride, location_pin =
--    sane coordinates, canonical content). Plain text can no longer
--    become an official card. loops.host_edited_at / phone_reset_at are
--    server-stamped on real edits / real consent resets, so push routes
--    verify server events instead of typed chat prefixes.
--
-- Deploy order: app first (it tolerates the missing columns), then this
-- migration. Idempotent / guarded; after 20261137.
-- =============================================================================

-- 1. Reports/no-show: terminal-before-departure means it never ran ------------
CREATE OR REPLACE FUNCTION loop_private.co_riders_present(
  p_a uuid, p_b uuid, p_loop uuid
)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT eff.departure_time
  FROM public.ride_participation pa
  JOIN public.ride_participation pb
    ON pb.loop_id = pa.loop_id AND pb.user_id = p_b
  LEFT JOIN public.loops l ON l.id = pa.loop_id
  LEFT JOIN loop_private.ride_departure_bounds b ON b.loop_id = pa.loop_id
  CROSS JOIN LATERAL (
    SELECT greatest(pa.departure_time, pb.departure_time,
                    coalesce(b.max_departure_time, pa.departure_time))
      AS departure_time
  ) eff
  WHERE pa.loop_id = p_loop AND pa.user_id = p_a AND p_a <> p_b
    AND pa.joined_at <= eff.departure_time
    AND (pa.left_at IS NULL OR pa.left_at > eff.departure_time)
    AND pb.joined_at <= eff.departure_time
    AND (pb.left_at IS NULL OR pb.left_at > eff.departure_time)
    -- A ride finished before it was due to depart never ran: ending or
    -- cancelling early cannot manufacture co-rider eligibility, however
    -- long ago the scheduled departure now is. (20261136 excluded only
    -- 'cancelled' here, which left the end-early report factory open.)
    AND NOT (l.status IN ('cancelled', 'ended', 'completed', 'expired')
             AND coalesce(l.status_changed_at, eff.departure_time)
                   < eff.departure_time)
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION loop_private.co_riders_present(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.co_riders_present(uuid, uuid, uuid)
  TO service_role;

-- submit_report restated from 20261136; only the ride-happened evidence
-- gate changes: terminal status alone is no longer proof. Departure must
-- have passed — either 2+ hours ago, or the host marked the ride
-- ended/completed at or after departure. Cancelled never counts.
CREATE OR REPLACE FUNCTION public.submit_report(
  p_reported_id uuid, p_category text, p_note text, p_loop_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  v_departure timestamptz;
  v_status text;
  v_status_changed_at timestamptz;
  v_report uuid;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Sign in to report.'; END IF;
  IF p_reported_id IS NULL OR p_reported_id = caller THEN
    RAISE EXCEPTION 'You cannot report yourself.';
  END IF;
  IF p_category NOT IN ('harassment', 'unsafe', 'no_show', 'spam_scam', 'other') THEN
    RAISE EXCEPTION 'Pick a reason for the report.';
  END IF;
  IF length(trim(coalesce(p_note, ''))) > 500 THEN
    RAISE EXCEPTION 'Keep the note under 500 characters.';
  END IF;
  IF p_loop_id IS NULL THEN
    RAISE EXCEPTION 'Reports are only for people you actually rode with. Open the ride you shared and report from there.';
  END IF;
  v_departure := loop_private.co_riders_present(caller, p_reported_id, p_loop_id);
  IF v_departure IS NULL THEN
    RAISE EXCEPTION 'You can only report a co-rider from a ride you both took.';
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || caller::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.user_reports
    WHERE reporter_id = caller AND reported_id = p_reported_id
      AND loop_id = p_loop_id AND withdrawn_at IS NULL
  ) THEN
    RAISE EXCEPTION 'You have already reported this person for this ride. You can undo that report instead.';
  END IF;
  -- Evidence the ride actually happened: departure is at least 2 hours
  -- past, or the ride was marked ended/completed at/after departure.
  -- Ending a ride before departure (the A1 factory) satisfies neither,
  -- and a cancelled ride did not happen by definition.
  SELECT status, status_changed_at
    INTO v_status, v_status_changed_at
  FROM public.loops WHERE id = p_loop_id;
  IF coalesce(v_status, '') = 'cancelled' THEN
    RAISE EXCEPTION 'You can only report a co-rider from a ride you both took.';
  END IF;
  IF v_departure > now() - interval '2 hours'
     AND NOT (v_departure <= now()
              AND coalesce(v_status, '') IN ('ended', 'completed')
              AND coalesce(v_status_changed_at, v_departure)
                    >= v_departure) THEN
    RAISE EXCEPTION 'You can report a co-rider after the ride departs and has had time to happen (2 hours after departure, or once it ends).';
  END IF;
  IF v_departure < now() - interval '30 days' THEN
    RAISE EXCEPTION 'Reports close 30 days after the ride departs.';
  END IF;
  IF loop_private.has_active_no_show(p_loop_id, p_reported_id)
     OR loop_private.has_active_no_show(p_loop_id, caller) THEN
    RAISE EXCEPTION 'You can only report a co-rider who actually rode with you; a no-show mark on this ride means that person was not on it.';
  END IF;
  IF NOT public.consume_db_rate_limit('user_report', caller, 5, 86400000) THEN
    RAISE EXCEPTION 'Too many reports in the last 24 hours. Please try again later.';
  END IF;
  INSERT INTO public.user_reports
    (reporter_id, reported_id, category, note, loop_id)
  VALUES (caller, p_reported_id, p_category,
          nullif(trim(coalesce(p_note, '')), ''), p_loop_id)
  RETURNING id INTO v_report;
  PERFORM loop_private.maybe_award_report_cluster(p_reported_id);
  RETURN v_report;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_report(uuid, text, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_report(uuid, text, text, uuid)
  TO authenticated;

-- mark_no_show restated from 20261136 + cancelled-ride rejection (the
-- departure-passed gate and co_riders_present already block end-early).
CREATE OR REPLACE FUNCTION public.mark_no_show(p_loop_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  v_departure timestamptz;
  v_existing public.trust_events%ROWTYPE;
BEGIN
  IF caller IS NULL OR p_user_id = caller THEN
    RAISE EXCEPTION 'Only the ride host can mark a no-show.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.loops
                 WHERE id = p_loop_id AND creator_id = caller
                   AND status <> 'cancelled') THEN
    RAISE EXCEPTION 'Only the ride host can mark a no-show.';
  END IF;
  v_departure := loop_private.co_riders_present(caller, p_user_id, p_loop_id);
  IF v_departure IS NULL THEN
    RAISE EXCEPTION 'That person was not a member of this ride at departure.';
  END IF;
  IF v_departure > now() THEN
    RAISE EXCEPTION 'You can mark a no-show after the ride departs.';
  END IF;
  IF v_departure < now() - interval '7 days' THEN
    RAISE EXCEPTION 'No-show marking closes 7 days after departure.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.trust_events
    WHERE kind = 'no_show' AND actor_id = caller AND subject_id = p_user_id
      AND created_at > now() - interval '180 days'
      AND dedupe_key <> 'no_show:' || p_loop_id::text || ':' || p_user_id::text
  ) THEN
    RAISE EXCEPTION 'You already marked this person as a no-show in the last 180 days; it cannot score again yet.';
  END IF;
  SELECT * INTO v_existing FROM public.trust_events
  WHERE dedupe_key = 'no_show:' || p_loop_id::text || ':' || p_user_id::text;
  IF FOUND AND v_existing.retracted_at IS NULL THEN
    RETURN false;
  END IF;
  IF FOUND THEN
    IF v_existing.consumed_at IS NOT NULL THEN
      UPDATE public.trust_events
      SET retracted_at = NULL
      WHERE id = v_existing.id;
      RETURN true;
    END IF;
    UPDATE public.trust_events
    SET retracted_at = NULL,
        expires_at = clock_timestamp() + interval '180 days'
    WHERE id = v_existing.id;
    PERFORM loop_private.maybe_issue_warning(p_user_id, p_loop_id);
    RETURN true;
  END IF;
  PERFORM loop_private.award_trust_points(
    p_user_id, caller, 'no_show', 1, p_loop_id,
    'no_show:' || p_loop_id::text || ':' || p_user_id::text);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_no_show(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_no_show(uuid, uuid) TO authenticated;

-- 2. Phone consent: own number required, consent time server-stamped ---------
ALTER TABLE public.loop_members
  ADD COLUMN IF NOT EXISTS phone_shared_at timestamptz;

-- Backfill (before the guard trigger exists): consent with no number on
-- file was never mutual — switch it off. Remaining consent is stamped
-- at join time, the earliest it could have been given, so pre-migration
-- sharers must re-consent before a late joiner can see their number.
UPDATE public.loop_members lm
SET phone_shared = false, phone_shared_at = NULL
WHERE lm.phone_shared
  AND NOT EXISTS (
    SELECT 1 FROM public.profile_contacts pc
    WHERE pc.user_id = lm.user_id
      AND length(trim(pc.phone_number)) > 0
  );
UPDATE public.loop_members
SET phone_shared_at = coalesce(joined_at, clock_timestamp())
WHERE phone_shared AND phone_shared_at IS NULL;

CREATE OR REPLACE FUNCTION public.guard_phone_sharing_consent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.phone_shared THEN
    -- Mutual means mutual: nobody may switch sharing ON without a
    -- number of their own for co-riders to see (A2 one-way harvest).
    IF NOT EXISTS (
      SELECT 1 FROM public.profile_contacts pc
      WHERE pc.user_id = NEW.user_id
        AND length(trim(pc.phone_number)) > 0
    ) THEN
      RAISE EXCEPTION 'Add your phone number in Profile before sharing it on a ride.';
    END IF;
    -- Server-stamped consent time; re-affirming (update with sharing
    -- still on) re-stamps, which is how an existing sharer explicitly
    -- re-consents to members who joined after their first consent.
    NEW.phone_shared_at := clock_timestamp();
  ELSE
    NEW.phone_shared_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_phone_sharing_consent()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_phone_sharing_consent ON public.loop_members;
CREATE TRIGGER trg_guard_phone_sharing_consent
  BEFORE INSERT OR UPDATE ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_phone_sharing_consent();

-- set_loop_phone_sharing restated from 20261121 + own-number requirement
-- with a message the app can show (the trigger enforces it regardless).
CREATE OR REPLACE FUNCTION public.set_loop_phone_sharing(
  p_loop_id uuid,
  p_shared boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
BEGIN
  IF caller IS NULL THEN
    RAISE EXCEPTION 'Not signed in.';
  END IF;
  IF p_shared IS NULL THEN
    RAISE EXCEPTION 'Sharing choice is required.';
  END IF;
  IF p_shared AND NOT EXISTS (
    SELECT 1 FROM public.profile_contacts pc
    WHERE pc.user_id = caller
      AND length(trim(pc.phone_number)) > 0
  ) THEN
    RAISE EXCEPTION 'Add your phone number in Profile before sharing it on a ride.';
  END IF;

  UPDATE public.loop_members
  SET phone_shared = p_shared
  WHERE loop_id = p_loop_id AND user_id = caller;
  IF FOUND THEN
    RETURN p_shared;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.loops l
    WHERE l.id = p_loop_id
      AND l.creator_id = caller
      AND l.status IN ('open', 'started', 'active', 'in_progress')
      AND l.expires_at > now()
  ) THEN
    INSERT INTO public.loop_members (loop_id, user_id, phone_shared)
    VALUES (p_loop_id, caller, p_shared)
    ON CONFLICT (loop_id, user_id)
      DO UPDATE SET phone_shared = EXCLUDED.phone_shared;
    RETURN p_shared;
  END IF;

  RAISE EXCEPTION 'You are not a member of this ride.';
END;
$$;
REVOKE ALL ON FUNCTION public.set_loop_phone_sharing(uuid, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_loop_phone_sharing(uuid, boolean)
  TO authenticated;

-- Reveal rule, identical on both read paths: mutual consent + 2h window
-- + viewer has their own number + pairwise cohort consent (viewer joined
-- before the window opened, or owner (re)consented after viewer joined).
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
    AND EXISTS (
      SELECT 1 FROM public.profile_contacts own_pc
      WHERE own_pc.user_id = caller
        AND length(trim(own_pc.phone_number)) > 0
    )
    AND (
      owner_m.user_id = caller
      OR viewer_m.joined_at < l.departure_time - interval '2 hours'
      OR owner_m.phone_shared_at >= viewer_m.joined_at
    )
    AND NOT loop_private.block_pair_exists(caller, owner_m.user_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.get_loop_contacts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_contacts(uuid)
  TO authenticated, service_role;

-- Definer helper: the profile_contacts policy cannot query its own
-- table (infinite recursion), so own-number existence goes through here.
CREATE OR REPLACE FUNCTION loop_private.has_own_phone(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profile_contacts pc
    WHERE pc.user_id = p_user
      AND length(trim(pc.phone_number)) > 0
  );
$$;
REVOKE ALL ON FUNCTION loop_private.has_own_phone(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION loop_private.has_own_phone(uuid)
  TO authenticated, service_role;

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
          AND loop_private.has_own_phone((SELECT auth.uid()))
          AND (
            viewer_m.joined_at < l.departure_time - interval '2 hours'
            OR owner_m.phone_shared_at >= viewer_m.joined_at
          )
      )
    )
  );

-- 3a. Server-stamped host edit / phone-reset events ---------------------------
ALTER TABLE public.loops
  ADD COLUMN IF NOT EXISTS host_edited_at timestamptz;
ALTER TABLE public.loops
  ADD COLUMN IF NOT EXISTS phone_reset_at timestamptz;

CREATE OR REPLACE FUNCTION public.stamp_host_edit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_route_changed boolean;
  v_reset boolean;
  v_meaningful boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.host_edited_at := NULL;
    NEW.phone_reset_at := NULL;
    RETURN NEW;
  END IF;

  v_route_changed :=
    lower(trim(coalesce(NEW.destination, '')))
      IS DISTINCT FROM lower(trim(coalesce(OLD.destination, '')))
    OR lower(trim(coalesce(NEW.start_point, '')))
      IS DISTINCT FROM lower(trim(coalesce(OLD.start_point, '')));
  -- Mirrors the consent-reset triggers (20261125 schedule, 20261127 route).
  v_reset := v_route_changed
    OR NEW.departure_time < OLD.departure_time
    OR (NEW.expires_at > OLD.expires_at
        AND (NEW.expires_at - NEW.departure_time)
            > (OLD.expires_at - OLD.departure_time));
  v_meaningful := v_reset
    OR NEW.departure_time IS DISTINCT FROM OLD.departure_time
    OR NEW.participants_limit IS DISTINCT FROM OLD.participants_limit
    OR NEW.is_female_only IS DISTINCT FROM OLD.is_female_only
    OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
    OR NEW.is_driver_offering IS DISTINCT FROM OLD.is_driver_offering;

  -- Server-forced: clients can neither set nor clear these stamps, so a
  -- typed chat prefix can never impersonate a real edit/reset (B2).
  NEW.host_edited_at := CASE WHEN v_meaningful THEN v_now
                             ELSE OLD.host_edited_at END;
  NEW.phone_reset_at := CASE WHEN v_reset THEN v_now
                             ELSE OLD.phone_reset_at END;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.stamp_host_edit()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_stamp_host_edit ON public.loops;
CREATE TRIGGER trg_stamp_host_edit
  BEFORE INSERT OR UPDATE ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.stamp_host_edit();

-- 3b. Structured chat cards ----------------------------------------------------
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'text';
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS payload jsonb;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'messages_kind_check'
      AND conrelid = 'public.messages'::regclass
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_kind_check
      CHECK (kind IN ('text', 'host_update', 'return_trip', 'location_pin'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'messages_payload_object_check'
      AND conrelid = 'public.messages'::regclass
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_payload_object_check
      CHECK (payload IS NULL OR jsonb_typeof(payload) = 'object');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_message_kind()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_creator uuid;
  v_start text;
  v_destination text;
  v_return public.loops%ROWTYPE;
  v_return_id uuid;
  v_lat double precision;
  v_lng double precision;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Kind/payload are the card's identity: immutable after posting, and
    -- structured content cannot be edited into a different claim.
    -- (Reactions, edited_at and account-deletion anonymisation still work.)
    IF NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.payload IS DISTINCT FROM OLD.payload THEN
      RAISE EXCEPTION 'This message type cannot be changed.';
    END IF;
    IF OLD.kind <> 'text' AND NEW.content IS DISTINCT FROM OLD.content THEN
      RAISE EXCEPTION 'This message cannot be edited.';
    END IF;
    RETURN NEW;
  END IF;

  NEW.kind := coalesce(NEW.kind, 'text');

  IF NEW.user_id IS NULL THEN
    -- System notices only; never a structured card.
    IF NEW.kind <> 'text' OR NEW.payload IS NOT NULL THEN
      RAISE EXCEPTION 'System messages cannot carry a card.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.kind = 'text' THEN
    IF NEW.payload IS NOT NULL THEN
      RAISE EXCEPTION 'Plain messages cannot carry a card payload.';
    END IF;
    RETURN NEW;
  END IF;

  SELECT creator_id, start_point, destination
    INTO v_creator, v_start, v_destination
  FROM public.loops WHERE id = NEW.loop_id;
  IF v_creator IS NULL AND v_destination IS NULL THEN
    RAISE EXCEPTION 'Ride not found.';
  END IF;

  IF NEW.kind = 'host_update' THEN
    IF NEW.payload IS NOT NULL THEN
      RAISE EXCEPTION 'Host updates cannot carry a card payload.';
    END IF;
    IF NEW.user_id IS DISTINCT FROM v_creator THEN
      RAISE EXCEPTION 'Only the ride host can post a host update.';
    END IF;
    RETURN NEW;
  END IF;

  -- return_trip / location_pin: sender must belong to this ride.
  IF NEW.user_id IS DISTINCT FROM v_creator
     AND NOT EXISTS (
       SELECT 1 FROM public.loop_members lm
       WHERE lm.loop_id = NEW.loop_id AND lm.user_id = NEW.user_id
     ) THEN
    RAISE EXCEPTION 'You cannot post in this ride.';
  END IF;

  IF NEW.kind = 'return_trip' THEN
    BEGIN
      v_return_id := (NEW.payload ->> 'return_loop_id')::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Return ride is not valid.';
    END;
    IF v_return_id IS NULL OR v_return_id = NEW.loop_id THEN
      RAISE EXCEPTION 'Return ride is not valid.';
    END IF;
    SELECT * INTO v_return FROM public.loops WHERE id = v_return_id;
    -- The card must name the sender's own real ride on the reversed
    -- route — not any ride UUID typed into chat (B3).
    IF NOT FOUND
       OR v_return.creator_id IS DISTINCT FROM NEW.user_id
       OR lower(trim(coalesce(v_return.start_point, '')))
            IS DISTINCT FROM lower(trim(coalesce(v_destination, '')))
       OR lower(trim(coalesce(v_return.destination, '')))
            IS DISTINCT FROM lower(trim(coalesce(v_start, ''))) THEN
      RAISE EXCEPTION 'Return ride is not valid.';
    END IF;
    NEW.payload := jsonb_build_object('return_loop_id', v_return_id);
    NEW.content := 'Return trip available! Check it out';
    RETURN NEW;
  END IF;

  IF NEW.kind = 'location_pin' THEN
    BEGIN
      v_lat := (NEW.payload ->> 'lat')::double precision;
      v_lng := (NEW.payload ->> 'lng')::double precision;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Location pin is not valid.';
    END;
    IF v_lat IS NULL OR v_lng IS NULL
       OR v_lat < -90 OR v_lat > 90
       OR v_lng < -180 OR v_lng > 180 THEN
      RAISE EXCEPTION 'Location pin is not valid.';
    END IF;
    NEW.payload := jsonb_build_object('lat', v_lat, 'lng', v_lng);
    NEW.content := 'Location shared: https://maps.google.com/maps?q='
      || v_lat::text || ',' || v_lng::text;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unknown message type.';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_message_kind()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_message_kind ON public.messages;
CREATE TRIGGER trg_guard_message_kind
  BEFORE INSERT OR UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.guard_message_kind();

NOTIFY pgrst, 'reload schema';
