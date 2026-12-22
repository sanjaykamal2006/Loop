-- =============================================================================
-- Migration: 20261136_fresh4_trust.sql
-- FRESH4 majors 1, 2, 6, 7, 8 (DB side; whitelist-sync unban is app-side
-- in src/lib/syncWhitelist.ts + admin lift route).
--
-- 1. Fake warnings: report eligibility now needs ride-happened evidence
--    (departure at least 2 hours ago, or the ride ended/completed/
--    expired; neither party marked no-show on that ride; presence is
--    judged at the LATEST departure the ride ever had, so moving
--    departure earlier cannot retroactively make departed friends
--    "present"). Warning clusters are anti-brigade: at most 2 counted
--    reports per ride, so 5 reporters must span at least 3 rides.
--    Undo/dismiss of a report whose cluster already produced a warning
--    no longer uncounts the other reports, a re-formed cluster from the
--    same reporter set reuses its original event, and re-marking a
--    consumed no-show cannot re-earn its point: no sequence re-spams
--    warnings from the same reports.
-- 2. Delete + re-register: the tombstone now preserves each report's
--    withdrawn/counted/resolved state and every trust event of the last
--    180 days (consumed and retracted included, original dedupe keys),
--    so restored reports cannot warn a second time and no-show pair
--    dedupe does not reset.
-- 6. Reg-no binding: a @vitapstudent.ac.in address of the form
--    name.<regno>@... binds profiles.reg_no to that regno (auto-filled
--    when unset, mismatches rejected, existing mismatches cleared so
--    the real owner can claim theirs). Faculty (@vitap.ac.in),
--    allowlisted external, and student addresses without a regno
--    segment stay exempt (unique + locked-once-set still apply).
-- 7. Drivers: deleting a listing tombstones its history by normalized
--    phone in loop_private (hidden state, report ids, votes). Re-adding
--    the same number restores votes, reattaches reports and re-hides a
--    listing that was hidden/reported, whoever re-adds it. Rating
--    anti-brigade: only votes from accounts at least 7 days old count
--    toward the 5-vote rating reveal (votes are kept and start counting
--    once the account is old enough).
-- 8. Unban (DB side): admin_lift_ban already lifts expired sanctions;
--    the Auth-side fix is in the app (syncWhitelist + admin route).
--
-- No new public tables/policies (history lives in loop_private, which
-- PostgREST does not expose). Idempotent / guarded; apply after 20261135.
-- =============================================================================

-- 1. Private history tables ---------------------------------------------------
CREATE SCHEMA IF NOT EXISTS loop_private;
REVOKE ALL ON SCHEMA loop_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA loop_private TO authenticated, service_role;

-- Latest departure a ride ever had (presence anchor; min_departure_time
-- on loops remains the late-cancel anchor).
CREATE TABLE IF NOT EXISTS loop_private.ride_departure_bounds (
  loop_id uuid PRIMARY KEY REFERENCES public.loops(id) ON DELETE CASCADE,
  max_departure_time timestamptz NOT NULL
);
REVOKE ALL ON TABLE loop_private.ride_departure_bounds
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE loop_private.ride_departure_bounds TO service_role;

INSERT INTO loop_private.ride_departure_bounds (loop_id, max_departure_time)
SELECT id, coalesce(departure_time, expires_at - interval '5 hours')
FROM public.loops
ON CONFLICT (loop_id) DO UPDATE
  SET max_departure_time = greatest(
    loop_private.ride_departure_bounds.max_departure_time,
    EXCLUDED.max_departure_time);

CREATE OR REPLACE FUNCTION public.track_max_departure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO loop_private.ride_departure_bounds (loop_id, max_departure_time)
  VALUES (NEW.id, coalesce(NEW.departure_time,
                           NEW.expires_at - interval '5 hours'))
  ON CONFLICT (loop_id) DO UPDATE
    SET max_departure_time = greatest(
      loop_private.ride_departure_bounds.max_departure_time,
      EXCLUDED.max_departure_time);
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.track_max_departure()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_track_max_departure ON public.loops;
CREATE TRIGGER trg_track_max_departure
  AFTER INSERT OR UPDATE OF departure_time ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.track_max_departure();

-- Driver listing history by normalized phone (delete + re-add cannot
-- scrub reports/votes/hidden state). Purged 180 days after deletion,
-- matching the report-retention bound.
CREATE TABLE IF NOT EXISTS loop_private.driver_phone_history (
  phone_normalized text PRIMARY KEY
    CHECK (phone_normalized ~ '^[6-9][0-9]{9}$'),
  was_hidden boolean NOT NULL DEFAULT false,
  report_ids uuid[] NOT NULL DEFAULT '{}',
  votes jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(votes) = 'array'),
  last_deleted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE loop_private.driver_phone_history
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE loop_private.driver_phone_history TO service_role;

-- 2. Co-rider eligibility: presence at the latest-ever departure -------------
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
    AND NOT (l.status = 'cancelled'
             AND coalesce(l.status_changed_at, eff.departure_time)
                   <= eff.departure_time)
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION loop_private.co_riders_present(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.co_riders_present(uuid, uuid, uuid)
  TO service_role;

-- Active no-show mark for a person on a ride (host assertion on record).
CREATE OR REPLACE FUNCTION loop_private.has_active_no_show(
  p_loop uuid, p_user uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.trust_events
    WHERE kind = 'no_show' AND loop_id = p_loop AND subject_id = p_user
      AND retracted_at IS NULL
  );
$$;
REVOKE ALL ON FUNCTION loop_private.has_active_no_show(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.has_active_no_show(uuid, uuid)
  TO service_role;

-- 3. Anti-brigade report cluster ----------------------------------------------
-- 5 distinct active reporters form one 3-point cluster, but at most 2
-- counted reports may come from a single ride, so a warning needs
-- reports across at least 3 rides: five friends on one ride cannot
-- manufacture one. Reports about a person marked no-show on that ride
-- never count. A cluster re-formed by the same reporter set within
-- 180 days reuses its original event (undo + resubmit cannot re-warn).
CREATE OR REPLACE FUNCTION loop_private.maybe_award_report_cluster(p_reported uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  v_report_ids uuid[] := '{}';
  v_reporters uuid[] := '{}';
  v_loop_counts jsonb := '{}'::jsonb;
  v_loop_key text;
  v_event uuid;
  v_dedupe text;
  v_existing public.trust_events%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-report-cluster:' || p_reported::text, 0));

  FOR r IN
    SELECT rep.id, rep.reporter_id, rep.loop_id
    FROM public.user_reports rep
    WHERE rep.reported_id = p_reported
      AND rep.reporter_id IS NOT NULL
      AND rep.withdrawn_at IS NULL
      AND rep.counted_at IS NULL
      AND rep.resolution IS DISTINCT FROM 'dismissed'
      AND rep.created_at > now() - interval '180 days'
      AND NOT (rep.loop_id IS NOT NULL
               AND loop_private.has_active_no_show(rep.loop_id, p_reported))
    ORDER BY rep.created_at ASC, rep.id ASC
  LOOP
    EXIT WHEN cardinality(v_report_ids) >= 5;
    IF r.reporter_id = ANY (v_reporters) THEN CONTINUE; END IF;
    -- Unlinked reports (ride purged) share one capped bucket.
    v_loop_key := coalesce(r.loop_id::text, 'unlinked');
    IF coalesce((v_loop_counts ->> v_loop_key)::integer, 0) >= 2 THEN
      CONTINUE;
    END IF;
    v_loop_counts := jsonb_set(
      v_loop_counts, ARRAY[v_loop_key],
      to_jsonb(coalesce((v_loop_counts ->> v_loop_key)::integer, 0) + 1));
    v_report_ids := v_report_ids || r.id;
    v_reporters := v_reporters || r.reporter_id;
  END LOOP;
  IF cardinality(v_report_ids) < 5 THEN RETURN; END IF;

  SELECT array_agg(x ORDER BY x) INTO v_reporters FROM unnest(v_reporters) x;
  v_dedupe := 'report_cluster:' || p_reported::text || ':'
    || md5(array_to_string(v_reporters, ','));
  SELECT * INTO v_existing FROM public.trust_events
  WHERE dedupe_key = v_dedupe;
  IF FOUND AND (v_existing.retracted_at IS NULL
                OR v_existing.created_at > now() - interval '180 days') THEN
    -- Same reporter set already produced this cluster: count the
    -- reports against it, award nothing new.
    UPDATE public.user_reports
    SET counted_at = clock_timestamp(), cluster_event_id = v_existing.id
    WHERE id = ANY (v_report_ids);
    RETURN;
  END IF;
  IF FOUND THEN
    -- Retracted cluster older than the points window: a genuinely new
    -- cluster from the same reporters may score again, under a new key.
    v_dedupe := v_dedupe || ':'
      || extract(epoch FROM clock_timestamp())::bigint::text;
  END IF;

  v_event := loop_private.award_trust_points(
    p_reported, NULL, 'report_cluster', 3, NULL, v_dedupe);
  UPDATE public.user_reports
  SET counted_at = clock_timestamp(), cluster_event_id = v_event
  WHERE id = ANY (v_report_ids);
  PERFORM loop_private.notify_user(
    rep.reporter_id, 'report_outcome', rep.loop_id,
    'report-outcome:' || rep.id::text || ':warning',
    jsonb_build_object('outcome', 'warning_issued'))
  FROM public.user_reports rep
  JOIN public.trust_events ev ON ev.id = rep.cluster_event_id
  WHERE rep.cluster_event_id = v_event
    AND ev.consumed_at IS NOT NULL
    AND rep.reporter_id IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION loop_private.maybe_award_report_cluster(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.maybe_award_report_cluster(uuid)
  TO service_role;

-- Uncount a report (undo / dismissed). If its cluster already produced
-- a warning (points consumed), the other reports stay counted and the
-- event stays: undoing one report cannot resurrect the rest into a
-- second warning. Only an unconsumed cluster is retracted/uncounted.
CREATE OR REPLACE FUNCTION loop_private.uncount_report(p_report uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cluster uuid;
  v_consumed timestamptz;
BEGIN
  SELECT cluster_event_id INTO v_cluster
  FROM public.user_reports WHERE id = p_report;
  IF v_cluster IS NULL THEN RETURN; END IF;
  SELECT consumed_at INTO v_consumed
  FROM public.trust_events WHERE id = v_cluster;
  IF v_consumed IS NOT NULL THEN RETURN; END IF;
  UPDATE public.user_reports
  SET counted_at = NULL, cluster_event_id = NULL
  WHERE cluster_event_id = v_cluster;
  PERFORM loop_private.retract_trust_event(v_cluster);
END;
$$;
REVOKE ALL ON FUNCTION loop_private.uncount_report(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.uncount_report(uuid) TO service_role;

-- 4. Report submit: ride-happened evidence + no-show interplay -----------------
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
  -- Duplicate first: the reporter already has an active report here
  -- (including one restored by the tombstone), whatever the timing.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || caller::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.user_reports
    WHERE reporter_id = caller AND reported_id = p_reported_id
      AND loop_id = p_loop_id AND withdrawn_at IS NULL
  ) THEN
    RAISE EXCEPTION 'You have already reported this person for this ride. You can undo that report instead.';
  END IF;
  -- Evidence the ride actually happened: it ended/completed/expired, or
  -- departure was at least 2 hours ago (a ride still plausibly under
  -- way, or a departure just moved into the past, is not enough).
  SELECT status INTO v_status FROM public.loops WHERE id = p_loop_id;
  IF v_departure > now() - interval '2 hours'
     AND coalesce(v_status, '') NOT IN ('ended', 'completed', 'expired') THEN
    RAISE EXCEPTION 'You can report a co-rider after the ride departs and has had time to happen (2 hours after departure, or once it ends).';
  END IF;
  IF v_departure < now() - interval '30 days' THEN
    RAISE EXCEPTION 'Reports close 30 days after the ride departs.';
  END IF;
  -- A person marked no-show on this ride was, on the record, not there:
  -- they cannot be reported for it, and cannot report from it.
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

-- 5. No-show re-mark cannot re-earn a consumed point ---------------------------
-- Restated from 20261134; only the revive branch changes: an event whose
-- point was already consumed by a warning comes back as a mark only
-- (still consumed), never as a fresh point. Unmark/re-mark cycles
-- therefore cannot re-spam warnings.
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
                 WHERE id = p_loop_id AND creator_id = caller) THEN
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
  -- Same host->person pair scores at most once per 180 days. A consumed
  -- or retracted mark still counts for this dedupe: unmarking does not
  -- reset the pair window.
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
    RETURN false; -- already marked
  END IF;
  IF FOUND THEN
    IF v_existing.consumed_at IS NOT NULL THEN
      -- Point already spent on a warning: restore the mark only.
      UPDATE public.trust_events
      SET retracted_at = NULL
      WHERE id = v_existing.id;
      RETURN true;
    END IF;
    -- Re-mark after unmark: revive the same event, fresh expiry. Its
    -- original created_at is kept, so the pair-dedupe window above is
    -- anchored to the first mark, not refreshed by cycling.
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

-- 6. Reg-no bound to the student email -----------------------------------------
-- name.<regno>@vitapstudent.ac.in -> reg_no must be that regno.
-- Restated from 20261133 with only the binding added.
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
  email_reg_no text;
BEGIN
  NEW.reg_no := nullif(trim(coalesce(NEW.reg_no, '')), '');

  SELECT email INTO caller_email FROM auth.users WHERE id = NEW.id;
  NEW.is_student_verified :=
    split_part(lower(coalesce(caller_email, '')), '@', 2)
      IN ('vitapstudent.ac.in', 'vitap.ac.in');

  -- Student addresses carry the reg-no as the last dotted segment
  -- (name.24mic7119@vitapstudent.ac.in). Faculty, allowlisted and
  -- segment-less student addresses derive nothing and stay exempt.
  IF split_part(lower(coalesce(caller_email, '')), '@', 2)
       = 'vitapstudent.ac.in' THEN
    email_reg_no := upper((regexp_match(
      split_part(lower(caller_email), '@', 1),
      '(?:^|\.)([0-9]{2}[a-z]{2,5}[0-9]{3,5})$'))[1]);
  END IF;
  IF email_reg_no IS NOT NULL THEN
    IF NEW.reg_no IS NULL THEN
      -- Auto-fill the bound reg-no, unless another profile still holds
      -- it (a pre-binding squat the backfill below could not clear
      -- because that holder is also bound): never fail the write.
      IF NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id <> NEW.id
          AND lower(trim(p.reg_no)) = lower(email_reg_no)
      ) THEN
        NEW.reg_no := email_reg_no;
      END IF;
    ELSIF upper(NEW.reg_no) <> email_reg_no THEN
      RAISE EXCEPTION 'Your registration number must match your college email (%).', email_reg_no;
    ELSE
      NEW.reg_no := email_reg_no;
    END IF;
  END IF;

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

-- Backfill: clear reg-nos that contradict the holder's own student
-- email (squatted or mistyped before binding), then auto-fill bound
-- reg-nos where free. The trigger lock only binds client callers, so
-- this owner update passes; the binding branch above would reject a
-- mismatched SET, hence clearing first with the trigger disabled.
ALTER TABLE public.profiles DISABLE TRIGGER trg_protect_profile_updates;
UPDATE public.profiles p
SET reg_no = NULL
FROM auth.users u
WHERE u.id = p.id
  AND p.reg_no IS NOT NULL
  AND split_part(lower(coalesce(u.email, '')), '@', 2)
        = 'vitapstudent.ac.in'
  AND (regexp_match(split_part(lower(u.email), '@', 1),
        '(?:^|\.)([0-9]{2}[a-z]{2,5}[0-9]{3,5})$'))[1] IS NOT NULL
  AND upper(trim(p.reg_no)) <>
      upper((regexp_match(split_part(lower(u.email), '@', 1),
        '(?:^|\.)([0-9]{2}[a-z]{2,5}[0-9]{3,5})$'))[1]);
ALTER TABLE public.profiles ENABLE TRIGGER trg_protect_profile_updates;

-- Touch bound profiles with no reg-no so the trigger auto-fills it
-- (skips any still held by someone else, per the trigger guard).
UPDATE public.profiles p
SET reg_no = NULL
FROM auth.users u
WHERE u.id = p.id
  AND p.reg_no IS NULL
  AND split_part(lower(coalesce(u.email, '')), '@', 2)
        = 'vitapstudent.ac.in'
  AND (regexp_match(split_part(lower(u.email), '@', 1),
        '(?:^|\.)([0-9]{2}[a-z]{2,5}[0-9]{3,5})$'))[1] IS NOT NULL;

-- 7. Driver history tombstone ---------------------------------------------------
-- Delete captures history by normalized phone (reason scrub kept from
-- 20261127); re-adding the number restores it. Admin 'remove' deletes
-- through the same trigger, so a removed driver cannot return visible.
CREATE OR REPLACE FUNCTION public.guard_shared_driver_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.phone_normalized IS NOT NULL THEN
    INSERT INTO loop_private.driver_phone_history
      (phone_normalized, was_hidden, report_ids, votes,
       last_deleted_at, updated_at)
    SELECT OLD.phone_normalized,
           OLD.is_hidden OR EXISTS (
             SELECT 1 FROM public.shared_driver_reports r
             WHERE r.driver_id = OLD.id AND r.resolved_at IS NULL),
           coalesce((SELECT array_agg(r.id)
                     FROM public.shared_driver_reports r
                     WHERE r.driver_id = OLD.id), '{}'),
           coalesce((SELECT jsonb_agg(jsonb_build_object(
                       'voter_id', v.voter_id, 'vote', v.vote,
                       'created_at', v.created_at))
                     FROM public.shared_driver_votes v
                     WHERE v.driver_id = OLD.id), '[]'::jsonb),
           clock_timestamp(), clock_timestamp()
    ON CONFLICT (phone_normalized) DO UPDATE SET
      was_hidden = EXCLUDED.was_hidden,
      report_ids = EXCLUDED.report_ids,
      votes = EXCLUDED.votes,
      last_deleted_at = EXCLUDED.last_deleted_at,
      updated_at = EXCLUDED.updated_at;
  END IF;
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

-- Re-add restore, on every insert path (RPC or service role): votes
-- come back (original timestamps, no cap consumed), detached reports
-- reattach, and a listing that was hidden/reported returns hidden.
CREATE OR REPLACE FUNCTION public.restore_driver_phone_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_history loop_private.driver_phone_history%ROWTYPE;
BEGIN
  IF NEW.phone_normalized IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO v_history FROM loop_private.driver_phone_history
  WHERE phone_normalized = NEW.phone_normalized;
  IF NOT FOUND THEN RETURN NEW; END IF;

  PERFORM set_config('loop.tombstone_restore', 'on', true);
  INSERT INTO public.shared_driver_votes
    (driver_id, voter_id, vote, created_at, updated_at)
  SELECT NEW.id, (entry ->> 'voter_id')::uuid,
         (entry ->> 'vote')::smallint,
         coalesce((entry ->> 'created_at')::timestamptz, now()),
         coalesce((entry ->> 'created_at')::timestamptz, now())
  FROM jsonb_array_elements(v_history.votes) AS entry
  JOIN public.profiles p ON p.id = (entry ->> 'voter_id')::uuid
  WHERE (entry ->> 'vote')::smallint IN (-1, 1)
  ON CONFLICT (driver_id, voter_id) DO NOTHING;
  PERFORM set_config('loop.tombstone_restore', 'off', true);

  UPDATE public.shared_driver_reports
  SET driver_id = NEW.id
  WHERE id = ANY (v_history.report_ids) AND driver_id IS NULL;

  IF v_history.was_hidden AND NOT NEW.is_hidden THEN
    UPDATE public.shared_trusted_drivers
    SET is_hidden = true WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.restore_driver_phone_history()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_restore_driver_phone_history
  ON public.shared_trusted_drivers;
CREATE TRIGGER trg_restore_driver_phone_history
  AFTER INSERT ON public.shared_trusted_drivers
  FOR EACH ROW EXECUTE FUNCTION public.restore_driver_phone_history();

-- Guard restated from 20261132; only change: a restored vote keeps its
-- original created_at (cap bypass under the restore flag already held).
CREATE OR REPLACE FUNCTION public.guard_shared_driver_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  digits text;
  restoring boolean :=
    coalesce(current_setting('loop.tombstone_restore', true), '') = 'on';
BEGIN
  IF TG_TABLE_NAME = 'shared_trusted_drivers' THEN
    NEW.driver_name := trim(NEW.driver_name);
    digits := regexp_replace(coalesce(NEW.phone_number, ''), '\D', '', 'g');
    IF length(digits) = 15 AND digits LIKE '00910%' THEN
      digits := substring(digits FROM 6);
    ELSIF length(digits) = 14 AND digits LIKE '0091%' THEN
      digits := substring(digits FROM 5);
    ELSIF length(digits) = 13 AND digits LIKE '910%' THEN
      digits := substring(digits FROM 4);
    ELSIF length(digits) = 12 AND digits LIKE '91%' THEN
      digits := substring(digits FROM 3);
    ELSIF length(digits) = 11 AND digits LIKE '0%' THEN
      digits := substring(digits FROM 2);
    END IF;
    NEW.phone_number := digits;
    NEW.is_hidden := false;
    NEW.created_at := clock_timestamp();
    IF NOT public.consume_db_rate_limit(
         'shared_driver', NEW.added_by, 5, 86400000) THEN
      RAISE EXCEPTION 'Too many drivers added in the last 24 hours. Please try again later.';
    END IF;
  ELSIF TG_TABLE_NAME = 'shared_driver_votes' THEN
    IF TG_OP = 'INSERT' THEN
      IF restoring THEN
        NEW.created_at := coalesce(NEW.created_at, clock_timestamp());
        NEW.updated_at := coalesce(NEW.updated_at, NEW.created_at);
      ELSE
        NEW.created_at := clock_timestamp();
        NEW.updated_at := clock_timestamp();
        IF NOT public.consume_db_rate_limit(
             'shared_driver_vote', NEW.voter_id, 30, 86400000) THEN
          RAISE EXCEPTION 'Too many driver votes in the last 24 hours. Please try again later.';
        END IF;
      END IF;
    ELSE
      IF NEW.driver_id IS DISTINCT FROM OLD.driver_id
         OR NEW.voter_id IS DISTINCT FROM OLD.voter_id THEN
        RAISE EXCEPTION 'A vote cannot be moved to another driver or voter.';
      END IF;
      NEW.created_at := OLD.created_at;
      NEW.updated_at := clock_timestamp();
    END IF;
  ELSIF TG_TABLE_NAME = 'shared_driver_reports' THEN
    NEW.reason := nullif(trim(coalesce(NEW.reason, '')), '');
    NEW.created_at := clock_timestamp();
    IF NOT restoring AND NOT public.consume_db_rate_limit(
         'shared_driver_report', NEW.reporter_id, 3, 86400000) THEN
      RAISE EXCEPTION 'Too many driver reports in the last 24 hours. Please try again later.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_shared_driver_write()
  FROM PUBLIC, anon, authenticated;

-- Directory RPC restated from 20261127; only the rating aggregate
-- changes: a vote counts toward the 5-vote reveal only once the
-- voter's account is at least 7 days old. Fresh coordinated accounts
-- cannot instantly manufacture a 100% rating; their votes are kept
-- and start counting as the accounts age. my_vote is unaffected.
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
    d.phone_number,
    d.phone_normalized,
    coalesce(d.added_by = (SELECT auth.uid()), false),
    coalesce(d.added_by = (SELECT auth.uid()), false),
    d.is_hidden,
    d.created_at,
    CASE WHEN count(v.vote) FILTER (WHERE v.counted) >= 5
      THEN count(v.vote) FILTER (WHERE v.counted AND v.vote = 1)::integer END,
    CASE WHEN count(v.vote) FILTER (WHERE v.counted) >= 5
      THEN count(v.vote) FILTER (WHERE v.counted AND v.vote = -1)::integer END,
    CASE WHEN count(v.vote) FILTER (WHERE v.counted) >= 5
      THEN count(v.vote) FILTER (WHERE v.counted)::integer END,
    CASE WHEN count(v.vote) FILTER (WHERE v.counted) >= 5
      THEN round(100.0 * count(v.vote) FILTER (WHERE v.counted AND v.vote = 1)
                 / count(v.vote) FILTER (WHERE v.counted))::integer
    END,
    max(v.vote) FILTER (WHERE v.voter_id = (SELECT auth.uid()))
  FROM public.shared_trusted_drivers d
  LEFT JOIN (
    SELECT sv.driver_id, sv.voter_id, sv.vote,
           coalesce(u.created_at <= now() - interval '7 days', false)
             AS counted
    FROM public.shared_driver_votes sv
    LEFT JOIN auth.users u ON u.id = sv.voter_id
  ) v ON v.driver_id = d.id
  WHERE (SELECT auth.uid()) IS NOT NULL
    AND (d.is_hidden = false OR d.added_by = (SELECT auth.uid()))
  GROUP BY d.id
  ORDER BY
    d.is_hidden DESC,
    CASE WHEN count(v.vote) FILTER (WHERE v.counted) >= 5
      THEN round(100.0 * count(v.vote) FILTER (WHERE v.counted AND v.vote = 1)
                 / count(v.vote) FILTER (WHERE v.counted))::integer
    END DESC NULLS LAST,
    count(v.vote) FILTER (WHERE v.counted) DESC,
    d.created_at DESC
  LIMIT 500;
$$;
REVOKE ALL ON FUNCTION public.get_shared_trusted_drivers() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shared_trusted_drivers() TO authenticated;

-- Retention: driver phone history purges with the reports it mirrors.
CREATE OR REPLACE FUNCTION public.purge_old_reports()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  user_deleted int;
  driver_deleted int;
  history_deleted int;
BEGIN
  DELETE FROM public.user_reports
  WHERE (resolved_at IS NOT NULL
         AND resolved_at < now() - interval '90 days')
     OR created_at < now() - interval '180 days';
  GET DIAGNOSTICS user_deleted = ROW_COUNT;

  DELETE FROM public.shared_driver_reports
  WHERE (resolved_at IS NOT NULL
         AND resolved_at < now() - interval '90 days')
     OR created_at < now() - interval '180 days';
  GET DIAGNOSTICS driver_deleted = ROW_COUNT;

  DELETE FROM loop_private.driver_phone_history
  WHERE last_deleted_at < now() - interval '180 days';
  GET DIAGNOSTICS history_deleted = ROW_COUNT;

  RETURN jsonb_build_object(
    'user_reports_deleted', user_deleted,
    'driver_reports_deleted', driver_deleted,
    'driver_history_deleted', history_deleted
  );
END;
$$;
REVOKE ALL ON FUNCTION public.purge_old_reports()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_reports() TO service_role;

-- 8. Tombstone preserves report/trust state (capture/restore restated
-- from 20261134 with state fields added; see header major 2) ----------
CREATE OR REPLACE FUNCTION public.capture_account_tombstone(
  p_user_id uuid,
  p_email text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hash text := public.account_email_hash(p_email);
  v_caps jsonb;
  v_bans uuid[];
  v_ban_expires timestamptz;
  v_votes jsonb;
  v_report_ids uuid[];
  v_blocked_by jsonb;
  v_reports_about jsonb;
  v_trust jsonb;
  v_expires timestamptz;
BEGIN
  IF v_hash IS NULL OR p_user_id IS NULL THEN
    RETURN;
  END IF;

  -- Opportunistic bounded reap of expired tombstones.
  DELETE FROM public.account_tombstones
  WHERE email_hash IN (
    SELECT email_hash FROM public.account_tombstones
    WHERE expires_at <= now()
    LIMIT 100
  );

  SELECT coalesce(
           jsonb_object_agg(kind, jsonb_build_object(
             'count', count, 'reset_at', reset_at)),
           '{}'::jsonb)
  INTO v_caps
  FROM (
    SELECT split_part(key, ':', 2) AS kind, count, reset_at
    FROM public.rate_limits
    WHERE key LIKE 'dbcap:%:' || p_user_id::text
      AND split_part(key, ':', 2) IN (
        'join', 'create', 'message', 'fare', 'intent',
        'shared_driver', 'shared_driver_vote', 'shared_driver_report',
        'user_report', 'user_block')
      AND reset_at > now()
      AND count > 0
  ) active_caps;

  SELECT coalesce(array_agg(b.loop_id), '{}'), max(l.expires_at)
  INTO v_bans, v_ban_expires
  FROM public.loop_bans b
  JOIN public.loops l ON l.id = b.loop_id
  WHERE b.user_id = p_user_id
    AND l.status IN ('open', 'started', 'active', 'in_progress')
    AND l.expires_at > now();

  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'driver_id', driver_id, 'vote', vote)),
           '[]'::jsonb)
  INTO v_votes
  FROM public.shared_driver_votes
  WHERE voter_id = p_user_id;

  -- Driver ids only: the reason text is scrubbed at deletion (M2b) and
  -- is never copied into the tombstone.
  SELECT coalesce(array_agg(driver_id), '{}')
  INTO v_report_ids
  FROM public.shared_driver_reports
  WHERE reporter_id = p_user_id;

  -- Blocks AGAINST the deleting user (blocker id + original time).
  -- Blocks the deleting user made are not carried: their own list is
  -- their preference and dies with the account (the user_block cap
  -- above still bounds re-blocking spam after re-registering).
  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'blocker_id', blocker_id, 'created_at', created_at)),
           '[]'::jsonb)
  INTO v_blocked_by
  FROM public.user_blocks
  WHERE blocked_id = p_user_id;

  -- Rider reports ABOUT the deleting user: reporter, category, ride,
  -- time and STATE (withdrawn/counted/resolved, cluster identity).
  -- The free-text note is never copied into the tombstone (same rule
  -- as shared-driver report reasons, 20261125). Preserving state is
  -- the FRESH4-2 fix: a withdrawn/dismissed/counted report must not
  -- come back fresh and warn a second time. reporter_id may already
  -- be NULL (reporter deleted first; anonymised, not erased).
  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'reporter_id', r.reporter_id, 'category', r.category,
             'loop_id', r.loop_id, 'created_at', r.created_at,
             'withdrawn_at', r.withdrawn_at, 'counted_at', r.counted_at,
             'resolved_at', r.resolved_at, 'resolution', r.resolution,
             'cluster_dedupe_key', ev.dedupe_key)),
           '[]'::jsonb)
  INTO v_reports_about
  FROM public.user_reports r
  LEFT JOIN public.trust_events ev ON ev.id = r.cluster_event_id
  WHERE r.reported_id = p_user_id;


  -- Trust state: EVERY event of the last 180 days, consumed and
  -- retracted included with original dedupe keys, plus warnings and
  -- any active sanction (62-day tombstone cap). Restoring consumed/
  -- retracted events keeps warning issuance and the no-show pair
  -- dedupe from resetting across delete + re-register.
  SELECT jsonb_build_object(
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'kind', kind, 'points', points, 'actor_id', actor_id,
        'loop_id', loop_id, 'dedupe_key', dedupe_key,
        'created_at', created_at, 'expires_at', expires_at,
        'consumed_at', consumed_at, 'retracted_at', retracted_at))
      FROM public.trust_events
      WHERE subject_id = p_user_id
        AND created_at > now() - interval '180 days'), '[]'::jsonb),
    'warnings', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'points_at_warning', points_at_warning,
        'source_kinds', source_kinds, 'created_at', created_at,
        'acknowledged_at', acknowledged_at))
      FROM public.trust_warnings WHERE subject_id = p_user_id), '[]'::jsonb),
    'sanction', (
      SELECT jsonb_build_object('reason', reason, 'expires_at', expires_at)
      FROM public.user_sanctions
      WHERE user_id = p_user_id AND lifted_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())
      ORDER BY created_at DESC LIMIT 1))
  INTO v_trust;

  SELECT greatest(
           (SELECT max((value ->> 'reset_at')::timestamptz)
            FROM jsonb_each(v_caps)),
           v_ban_expires,
           CASE WHEN jsonb_array_length(v_votes) > 0
                  OR cardinality(v_report_ids) > 0
                  OR jsonb_array_length(v_blocked_by) > 0
                  OR jsonb_array_length(v_reports_about) > 0
                OR jsonb_array_length(v_trust -> 'events') > 0
                OR jsonb_array_length(v_trust -> 'warnings') > 0
                OR (v_trust -> 'sanction') IS NOT NULL
                     AND (v_trust -> 'sanction') <> 'null'::jsonb
                THEN now() + interval '62 days' END)
  INTO v_expires;

  -- Nothing active to carry: leave no record of the deletion at all.
  IF v_expires IS NULL OR v_expires <= now() THEN
    RETURN;
  END IF;

  -- Bounded retention: never past the longest ride lifetime.
  v_expires := least(v_expires, now() + interval '62 days');

  INSERT INTO public.account_tombstones
    (email_hash, caps, banned_loop_ids, shared_driver_votes,
     shared_driver_report_ids, blocked_by, reports_about, trust_state,
     expires_at)
  VALUES (v_hash, v_caps, v_bans, v_votes, v_report_ids,
          v_blocked_by, v_reports_about, v_trust, v_expires)
  ON CONFLICT (email_hash) DO UPDATE SET
    -- Merge per kind taking the larger count and later reset (the safe,
    -- slightly over-restoring direction); union the banned loops, the
    -- reported drivers, and the votes (newest capture wins per driver,
    -- so the profile-delete capture is not erased by the later
    -- auth-delete capture after the vote rows are already gone).
    caps = (
      SELECT coalesce(jsonb_object_agg(k, jsonb_build_object(
               'count', greatest(
                 coalesce((public.account_tombstones.caps -> k ->> 'count')::integer, 0),
                 coalesce((EXCLUDED.caps -> k ->> 'count')::integer, 0)),
               'reset_at', greatest(
                 (public.account_tombstones.caps -> k ->> 'reset_at')::timestamptz,
                 (EXCLUDED.caps -> k ->> 'reset_at')::timestamptz))),
             '{}'::jsonb)
      FROM (
        SELECT key AS k FROM jsonb_each(public.account_tombstones.caps)
        UNION
        SELECT key FROM jsonb_each(EXCLUDED.caps)
      ) kinds
    ),
    banned_loop_ids = (
      SELECT coalesce(array_agg(DISTINCT x), '{}')
      FROM unnest(public.account_tombstones.banned_loop_ids
                  || EXCLUDED.banned_loop_ids) AS x
    ),
    shared_driver_votes = (
      SELECT coalesce(jsonb_agg(v), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON (v ->> 'driver_id') v
        FROM (
          SELECT jsonb_array_elements(EXCLUDED.shared_driver_votes) AS v,
                 0 AS priority
          UNION ALL
          SELECT jsonb_array_elements(
                   public.account_tombstones.shared_driver_votes) AS v,
                 1 AS priority
        ) merged
        ORDER BY v ->> 'driver_id', priority
      ) deduped
    ),
    shared_driver_report_ids = (
      SELECT coalesce(array_agg(DISTINCT x), '{}')
      FROM unnest(public.account_tombstones.shared_driver_report_ids
                  || EXCLUDED.shared_driver_report_ids) AS x
    ),
    -- Union, newest capture wins per blocker / per report identity,
    -- so the auth-delete capture (after the rows have cascaded away)
    -- never erases what the profile-delete capture recorded.
    blocked_by = (
      SELECT coalesce(jsonb_agg(v), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON (v ->> 'blocker_id') v
        FROM (
          SELECT jsonb_array_elements(EXCLUDED.blocked_by) AS v,
                 0 AS priority
          UNION ALL
          SELECT jsonb_array_elements(
                   public.account_tombstones.blocked_by) AS v,
                 1 AS priority
        ) merged
        ORDER BY v ->> 'blocker_id', priority
      ) deduped
    ),
    reports_about = (
      SELECT coalesce(jsonb_agg(v), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON (
                 coalesce(v ->> 'reporter_id', ''),
                 v ->> 'category',
                 coalesce(v ->> 'loop_id', ''),
                 v ->> 'created_at') v
        FROM (
          SELECT jsonb_array_elements(EXCLUDED.reports_about) AS v,
                 0 AS priority
          UNION ALL
          SELECT jsonb_array_elements(
                   public.account_tombstones.reports_about) AS v,
                 1 AS priority
        ) merged
        ORDER BY coalesce(v ->> 'reporter_id', ''),
                 v ->> 'category',
                 coalesce(v ->> 'loop_id', ''),
                 v ->> 'created_at', priority
      ) deduped
    ),
    -- Newest non-empty trust capture wins; the auth-delete capture
    -- (after trust rows cascaded away) must not erase it.
    trust_state = CASE
      WHEN jsonb_array_length(coalesce(EXCLUDED.trust_state -> 'events', '[]'::jsonb)) > 0
        OR jsonb_array_length(coalesce(EXCLUDED.trust_state -> 'warnings', '[]'::jsonb)) > 0
        OR ((EXCLUDED.trust_state -> 'sanction') IS NOT NULL
            AND (EXCLUDED.trust_state -> 'sanction') <> 'null'::jsonb)
      THEN EXCLUDED.trust_state
      ELSE public.account_tombstones.trust_state END,
    expires_at = greatest(public.account_tombstones.expires_at,
                          EXCLUDED.expires_at);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.capture_account_tombstone(uuid, text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.restore_tombstone_on_profile_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text;
  v_hash text;
  v_tombstone public.account_tombstones%ROWTYPE;
  v_report_driver uuid;
  v_anon_report uuid;
BEGIN
  SELECT email INTO v_email FROM auth.users WHERE id = NEW.id;
  v_hash := public.account_email_hash(v_email);
  IF v_hash IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_tombstone
  FROM public.account_tombstones
  WHERE email_hash = v_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF v_tombstone.expires_at <= now() THEN
    DELETE FROM public.account_tombstones WHERE email_hash = v_hash;
    RETURN NEW;
  END IF;

  INSERT INTO public.rate_limits (key, count, reset_at)
  SELECT 'dbcap:' || kind || ':' || NEW.id::text,
         (value ->> 'count')::integer,
         (value ->> 'reset_at')::timestamptz
  FROM jsonb_each(v_tombstone.caps) AS cap(kind, value)
  WHERE kind IN (
          'join', 'create', 'message', 'fare', 'intent',
          'shared_driver', 'shared_driver_vote', 'shared_driver_report',
          'user_report', 'user_block')
    AND (value ->> 'reset_at')::timestamptz > now()
    AND (value ->> 'count')::integer > 0
  ON CONFLICT (key) DO UPDATE
    SET count = greatest(public.rate_limits.count, EXCLUDED.count),
        reset_at = greatest(public.rate_limits.reset_at, EXCLUDED.reset_at);

  INSERT INTO public.loop_bans (loop_id, user_id, banned_by)
  SELECT l.id, NEW.id, NULL
  FROM public.loops l
  WHERE l.id = ANY (v_tombstone.banned_loop_ids)
    AND l.status IN ('open', 'started', 'active', 'in_progress')
    AND l.expires_at > now()
  ON CONFLICT (loop_id, user_id) DO NOTHING;

  -- Restored votes/reports are the same actions coming back, not new
  -- ones: the guard trigger skips the daily cap while this
  -- transaction-local flag is set (only this definer function sets it).
  PERFORM set_config('loop.tombstone_restore', 'on', true);

  -- Votes for drivers still listed (hidden included: the vote was cast
  -- when the driver was visible, and hiding is moderation's call).
  -- The (driver_id, voter_id) PK then blocks any second vote.
  INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
  SELECT d.id, NEW.id, (entry ->> 'vote')::smallint
  FROM jsonb_array_elements(v_tombstone.shared_driver_votes) AS entry
  JOIN public.shared_trusted_drivers d
    ON d.id = (entry ->> 'driver_id')::uuid
  WHERE (entry ->> 'vote')::smallint IN (-1, 1)
  ON CONFLICT (driver_id, voter_id) DO NOTHING;

  -- Reports: re-link the anonymised row left by the deletion if it is
  -- still there, otherwise re-insert one (reason stays NULL; it was
  -- scrubbed and never tombstoned). Either way the unique
  -- (driver_id, reporter_id) constraint blocks a duplicate report.
  FOREACH v_report_driver IN ARRAY v_tombstone.shared_driver_report_ids
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.shared_trusted_drivers
      WHERE id = v_report_driver
    ) THEN
      CONTINUE;
    END IF;
    SELECT id INTO v_anon_report
    FROM public.shared_driver_reports
    WHERE driver_id = v_report_driver
      AND reporter_id IS NULL
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE;
    IF v_anon_report IS NOT NULL THEN
      UPDATE public.shared_driver_reports
      SET reporter_id = NEW.id
      WHERE id = v_anon_report;
    ELSE
      INSERT INTO public.shared_driver_reports (driver_id, reporter_id, reason)
      VALUES (v_report_driver, NEW.id, NULL)
      ON CONFLICT (driver_id, reporter_id) DO NOTHING;
    END IF;
    v_anon_report := NULL;
  END LOOP;

  -- Blocks against the old account apply to the new one, original
  -- timestamp kept, for blockers who still have an account. The
  -- guard trigger skips the blocker's daily/total caps while the
  -- restore flag is set: this is the same block coming back, not a
  -- new one, and it must not fail (or consume quota) because the
  -- blocker has since filled their list.
  INSERT INTO public.user_blocks (blocker_id, blocked_id, created_at)
  SELECT (entry ->> 'blocker_id')::uuid, NEW.id,
         coalesce((entry ->> 'created_at')::timestamptz, now())
  FROM jsonb_array_elements(v_tombstone.blocked_by) AS entry
  JOIN public.profiles p
    ON p.id = (entry ->> 'blocker_id')::uuid
  WHERE (entry ->> 'blocker_id')::uuid <> NEW.id
  ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

  -- Rider reports about the old account are restored against the
  -- new one WITH their state (FRESH4-2): withdrawn stays withdrawn,
  -- counted stays counted, dismissed stays dismissed, so none of
  -- them can warn again. Note stays NULL (never tombstoned). A
  -- reporter who has since deleted, or a purged ride, degrades to
  -- anonymised / unlinked instead of failing the signup. The guard
  -- triggers preserve supplied state under the restore flag.
  INSERT INTO public.user_reports
    (reporter_id, reported_id, category, note, loop_id, created_at,
     withdrawn_at, counted_at, resolved_at, resolution)
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM public.profiles p
           WHERE p.id = (entry ->> 'reporter_id')::uuid
         ) THEN (entry ->> 'reporter_id')::uuid END,
         NEW.id,
         entry ->> 'category',
         NULL,
         CASE WHEN EXISTS (
           SELECT 1 FROM public.loops l
           WHERE l.id = (entry ->> 'loop_id')::uuid
         ) THEN (entry ->> 'loop_id')::uuid END,
         coalesce((entry ->> 'created_at')::timestamptz, now()),
         (entry ->> 'withdrawn_at')::timestamptz,
         (entry ->> 'counted_at')::timestamptz,
         (entry ->> 'resolved_at')::timestamptz,
         CASE WHEN (entry ->> 'resolution') IN ('actioned', 'dismissed')
                   AND (entry ->> 'resolved_at') IS NOT NULL
              THEN entry ->> 'resolution' END
  FROM jsonb_array_elements(v_tombstone.reports_about) AS entry
  WHERE (entry ->> 'category') IN
          ('harassment', 'unsafe', 'no_show', 'spam_scam', 'other')
    AND ((entry ->> 'reporter_id') IS NULL
         OR (entry ->> 'reporter_id')::uuid <> NEW.id);


  -- Trust events come back with original dedupe keys and consumed/
  -- retracted state, so warning issuance and no-show pair dedupe do
  -- not reset. Original ages/expiries kept; deleted actors/loops
  -- degrade to NULL. consumed_by_warning_id is not restored (the
  -- warning row is recreated without its old id); consumed_at alone
  -- is what keeps the point spent.
  INSERT INTO public.trust_events
    (subject_id, actor_id, kind, points, loop_id, dedupe_key,
     created_at, expires_at, consumed_at, retracted_at)
  SELECT NEW.id,
         CASE WHEN EXISTS (SELECT 1 FROM public.profiles p
                           WHERE p.id = (entry ->> 'actor_id')::uuid)
              THEN (entry ->> 'actor_id')::uuid END,
         entry ->> 'kind',
         (entry ->> 'points')::integer,
         CASE WHEN EXISTS (SELECT 1 FROM public.loops l
                           WHERE l.id = (entry ->> 'loop_id')::uuid)
              THEN (entry ->> 'loop_id')::uuid END,
         coalesce(nullif(entry ->> 'dedupe_key', ''),
                  'tombstone:' || v_hash || ':' || entry_idx::text),
         coalesce((entry ->> 'created_at')::timestamptz, now()),
         coalesce((entry ->> 'expires_at')::timestamptz,
                  now() + interval '180 days'),
         (entry ->> 'consumed_at')::timestamptz,
         (entry ->> 'retracted_at')::timestamptz
  FROM jsonb_array_elements(
         coalesce(v_tombstone.trust_state -> 'events', '[]'::jsonb))
       WITH ORDINALITY AS t(entry, entry_idx)
  WHERE (entry ->> 'kind') IN ('report_cluster', 'no_show', 'late_cancel')
    AND (entry ->> 'points')::integer BETWEEN 1 AND 3
  ON CONFLICT (dedupe_key) DO NOTHING;

  -- Relink counted reports to their restored cluster event.
  UPDATE public.user_reports r
  SET cluster_event_id = ev.id
  FROM jsonb_array_elements(v_tombstone.reports_about) AS entry
  JOIN public.trust_events ev
    ON ev.dedupe_key = entry ->> 'cluster_dedupe_key'
   AND ev.subject_id = NEW.id
  WHERE r.reported_id = NEW.id
    AND r.cluster_event_id IS NULL
    AND r.counted_at IS NOT NULL
    AND r.reporter_id IS NOT DISTINCT FROM
          (entry ->> 'reporter_id')::uuid
    AND r.created_at = (entry ->> 'created_at')::timestamptz;

  INSERT INTO public.trust_warnings
    (subject_id, points_at_warning, source_kinds, created_at, acknowledged_at)
  SELECT NEW.id,
         greatest((entry ->> 'points_at_warning')::integer, 3),
         coalesce(ARRAY(SELECT jsonb_array_elements_text(
                          coalesce(entry -> 'source_kinds', '[]'::jsonb))), '{}'),
         coalesce((entry ->> 'created_at')::timestamptz, now()),
         (entry ->> 'acknowledged_at')::timestamptz
  FROM jsonb_array_elements(
         coalesce(v_tombstone.trust_state -> 'warnings', '[]'::jsonb)) AS entry;

  IF (v_tombstone.trust_state -> 'sanction') IS NOT NULL
     AND (v_tombstone.trust_state -> 'sanction') <> 'null'::jsonb THEN
    INSERT INTO public.user_sanctions (user_id, reason, expires_at)
    VALUES (NEW.id,
            v_tombstone.trust_state -> 'sanction' ->> 'reason',
            (v_tombstone.trust_state -> 'sanction' ->> 'expires_at')::timestamptz);
  END IF;

  PERFORM set_config('loop.tombstone_restore', 'off', true);

  DELETE FROM public.account_tombstones WHERE email_hash = v_hash;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.restore_tombstone_on_profile_insert()
  FROM PUBLIC, anon, authenticated;


-- Report insert guards: supplied state is stripped for every writer
-- EXCEPT tombstone restore, which must preserve withdrawn/counted/
-- resolved exactly (FRESH4-2). Only the definer restore function sets
-- the flag.
CREATE OR REPLACE FUNCTION public.guard_user_report_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  restoring boolean :=
    coalesce(current_setting('loop.tombstone_restore', true), '') = 'on';
BEGIN
  IF NEW.reporter_id = NEW.reported_id THEN
    RAISE EXCEPTION 'You cannot report yourself.';
  END IF;
  NEW.note := nullif(trim(coalesce(NEW.note, '')), '');
  IF restoring THEN
    NEW.created_at := coalesce(NEW.created_at, clock_timestamp());
  ELSE
    NEW.created_at := clock_timestamp();
    NEW.withdrawn_at := NULL;
    NEW.counted_at := NULL;
    NEW.cluster_event_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_user_report_insert()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.force_report_open()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF coalesce(current_setting('loop.tombstone_restore', true), '') = 'on'
     AND TG_TABLE_NAME = 'user_reports' THEN
    RETURN NEW;
  END IF;
  NEW.resolved_at := NULL;
  NEW.resolution := NULL;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.force_report_open()
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
