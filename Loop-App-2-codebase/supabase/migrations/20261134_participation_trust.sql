-- =============================================================================
-- Migration: 20261134_participation_trust.sql
-- Tomorrow round (decisions 3, 8, 12): unified warning points.
--
-- One points system, 3 active points = a warning:
--   * Rider reports: only co-riders who were both present at departure
--     (participation ledger below) can report, within 30 days after
--     departure, via submit_report() — direct INSERT on user_reports is
--     revoked, so the eligibility rule cannot be bypassed through the
--     API. Undo via undo_report(). When 5 DIFFERENT reporters have active
--     reports about one person, that cluster is worth 3 points: a warning
--     is issued at once, the subject is notified in-app (push via the
--     notification outbox), and each of the 5 reporters is notified that
--     action was taken. The owner can then ban (admin_ban_user, service
--     role): a sanction row freezes the account in the DB (no creating /
--     joining / posting / fare or driver writes as that user), the admin
--     route also bans the Auth user, whitelist sync never lifts a
--     sanction ban, and reporters are notified.
--   * No-show: the host marks a member who was present at departure as a
--     no-show within 7 days after departure = 1 point. The same
--     host->person pair can only score once per 180 days. Unmark retracts.
--   * Late host cancel: cancelling a live ride with other participants
--     less than 2 hours before departure (or after departure) = 1 point,
--     by trigger on every cancel path (app RPC, direct update, account
--     deletion). Evasion guards: the earliest departure the ride ever
--     had is what counts (moving departure later does not dodge it), and
--     participants who left/were removed inside the 2-hour window still
--     count (removing everyone first does not dodge it).
-- Points expire 180 days after they are earned. A warning consumes the
-- oldest active points totalling at least 3. Retracting a point (undo
-- report / unmark no-show / dismissed report) removes it from the active
-- count; a warning already issued stays on record (notifications already
-- sent cannot be unsent) but its points never count twice.
-- Delete + re-register with the same email within the 62-day tombstone
-- window carries active points, warnings and any active sanction.
--
-- New public tables (29 total): ride_participation, trust_events,
-- trust_warnings, user_notifications, user_sanctions (+ ride_waitlist in
-- 20261135). Each has RLS + a select-own policy (62 policies total with
-- the waitlist's); clients cannot write them directly.
-- Idempotent / guarded; production application after 20261133.
-- =============================================================================

-- 1. Tables ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ride_participation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loop_id uuid REFERENCES public.loops(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('host', 'member')),
  departure_time timestamptz NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ride_participation_loop_user_key
  ON public.ride_participation (loop_id, user_id) WHERE loop_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ride_participation_user
  ON public.ride_participation (user_id, departure_time DESC);

CREATE TABLE IF NOT EXISTS public.trust_warnings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  points_at_warning integer NOT NULL CHECK (points_at_warning >= 3),
  source_kinds text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_trust_warnings_subject
  ON public.trust_warnings (subject_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.trust_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('report_cluster', 'no_show', 'late_cancel')),
  points integer NOT NULL CHECK (points BETWEEN 1 AND 3),
  loop_id uuid REFERENCES public.loops(id) ON DELETE SET NULL,
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '180 days'),
  consumed_at timestamptz,
  consumed_by_warning_id uuid REFERENCES public.trust_warnings(id)
    ON DELETE SET NULL,
  retracted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_trust_events_subject_active
  ON public.trust_events (subject_id, created_at)
  WHERE consumed_at IS NULL AND retracted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.user_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'warning', 'report_outcome', 'waitlist_offer', 'waitlist_expired',
    'sanction', 'sanction_lifted')),
  loop_id uuid REFERENCES public.loops(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text UNIQUE,
  read_at timestamptz,
  push_status text NOT NULL DEFAULT 'pending'
    CHECK (push_status IN ('pending', 'sent', 'failed', 'skipped')),
  push_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_notifications_user
  ON public.user_notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_push_pending
  ON public.user_notifications (created_at) WHERE push_status = 'pending';

CREATE TABLE IF NOT EXISTS public.user_sanctions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'ban' CHECK (kind = 'ban'),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  lifted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_user_sanctions_user_active
  ON public.user_sanctions (user_id) WHERE lifted_at IS NULL;

ALTER TABLE public.ride_participation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trust_warnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trust_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sanctions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ride_participation, public.trust_warnings,
  public.trust_events, public.user_notifications, public.user_sanctions
  FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.ride_participation,
  public.trust_warnings, public.trust_events, public.user_notifications,
  public.user_sanctions FROM authenticated;
GRANT SELECT ON TABLE public.ride_participation, public.trust_warnings,
  public.trust_events, public.user_notifications, public.user_sanctions
  TO authenticated;
GRANT ALL ON TABLE public.ride_participation, public.trust_warnings,
  public.trust_events, public.user_notifications, public.user_sanctions
  TO service_role;

DROP POLICY IF EXISTS "ride_participation_select_own" ON public.ride_participation;
CREATE POLICY "ride_participation_select_own" ON public.ride_participation
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "trust_warnings_select_own" ON public.trust_warnings;
CREATE POLICY "trust_warnings_select_own" ON public.trust_warnings
  FOR SELECT TO authenticated USING (subject_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "trust_events_select_own" ON public.trust_events;
CREATE POLICY "trust_events_select_own" ON public.trust_events
  FOR SELECT TO authenticated USING (subject_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "user_notifications_select_own" ON public.user_notifications;
CREATE POLICY "user_notifications_select_own" ON public.user_notifications
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "user_sanctions_select_own" ON public.user_sanctions;
CREATE POLICY "user_sanctions_select_own" ON public.user_sanctions
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- Reports gain undo + cluster-counting state.
ALTER TABLE public.user_reports
  ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz,
  ADD COLUMN IF NOT EXISTS counted_at timestamptz,
  ADD COLUMN IF NOT EXISTS cluster_event_id uuid
    REFERENCES public.trust_events(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_user_reports_reported_active
  ON public.user_reports (reported_id, created_at)
  WHERE withdrawn_at IS NULL AND counted_at IS NULL;

-- Earliest departure a ride ever had (late-cancel evasion guard).
ALTER TABLE public.loops
  ADD COLUMN IF NOT EXISTS min_departure_time timestamptz;
UPDATE public.loops
SET min_departure_time = departure_time
WHERE min_departure_time IS NULL;

-- 2. Participation ledger ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_participation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_departure timestamptz;
BEGIN
  IF TG_TABLE_NAME = 'loops' THEN
    IF NEW.creator_id IS NULL THEN RETURN NEW; END IF;
    INSERT INTO public.ride_participation
      (loop_id, user_id, role, departure_time, joined_at)
    VALUES (NEW.id, NEW.creator_id, 'host',
            coalesce(NEW.departure_time, NEW.expires_at - interval '5 hours'),
            coalesce(NEW.created_at, now()))
    ON CONFLICT (loop_id, user_id) WHERE loop_id IS NOT NULL
    DO UPDATE SET role = 'host',
                  departure_time = EXCLUDED.departure_time;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT coalesce(departure_time, expires_at - interval '5 hours')
      INTO v_departure FROM public.loops WHERE id = NEW.loop_id;
    IF v_departure IS NULL THEN RETURN NEW; END IF;
    INSERT INTO public.ride_participation
      (loop_id, user_id, role, departure_time, joined_at, left_at)
    VALUES (NEW.loop_id, NEW.user_id, 'member', v_departure,
            coalesce(NEW.joined_at, now()), NULL)
    ON CONFLICT (loop_id, user_id) WHERE loop_id IS NOT NULL
    DO UPDATE SET joined_at = EXCLUDED.joined_at, left_at = NULL,
                  departure_time = EXCLUDED.departure_time;
    RETURN NEW;
  END IF;

  -- DELETE: leaving / removal / account cleanup all stamp left_at.
  -- Present-at-departure is derived from joined_at/left_at vs departure,
  -- so a post-departure leave still counts as present.
  UPDATE public.ride_participation
  SET left_at = clock_timestamp()
  WHERE loop_id = OLD.loop_id AND user_id = OLD.user_id AND left_at IS NULL;
  RETURN OLD;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_participation()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_record_participation_loop ON public.loops;
CREATE TRIGGER trg_record_participation_loop
  AFTER INSERT ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.record_participation();
DROP TRIGGER IF EXISTS trg_record_participation_join ON public.loop_members;
CREATE TRIGGER trg_record_participation_join
  AFTER INSERT ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.record_participation();
DROP TRIGGER IF EXISTS trg_record_participation_leave ON public.loop_members;
CREATE TRIGGER trg_record_participation_leave
  AFTER DELETE ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.record_participation();

-- Keep departure snapshots + min_departure_time current on schedule edits.
CREATE OR REPLACE FUNCTION public.track_loop_departure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.departure_time IS NULL THEN
    NEW.departure_time := NEW.expires_at - interval '5 hours';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.min_departure_time := NEW.departure_time;
  ELSE
    NEW.min_departure_time := least(
      coalesce(OLD.min_departure_time, NEW.departure_time), NEW.departure_time);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.track_loop_departure()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_track_loop_departure ON public.loops;
CREATE TRIGGER trg_track_loop_departure
  BEFORE INSERT OR UPDATE OF departure_time ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.track_loop_departure();

CREATE OR REPLACE FUNCTION public.sync_participation_departure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.ride_participation
  SET departure_time = NEW.departure_time
  WHERE loop_id = NEW.id;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.sync_participation_departure()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_sync_participation_departure ON public.loops;
CREATE TRIGGER trg_sync_participation_departure
  AFTER UPDATE OF departure_time ON public.loops
  FOR EACH ROW
  WHEN (NEW.departure_time IS DISTINCT FROM OLD.departure_time)
  EXECUTE FUNCTION public.sync_participation_departure();

-- Backfill from current memberships/hosts (best available history:
-- members who already left a past ride have no row and cannot report
-- about it — stated in copy/docs, not hidden).
INSERT INTO public.ride_participation
  (loop_id, user_id, role, departure_time, joined_at)
SELECT l.id, l.creator_id, 'host',
       coalesce(l.departure_time, l.expires_at - interval '5 hours'),
       coalesce(l.created_at, now())
FROM public.loops l WHERE l.creator_id IS NOT NULL
ON CONFLICT (loop_id, user_id) WHERE loop_id IS NOT NULL DO NOTHING;

INSERT INTO public.ride_participation
  (loop_id, user_id, role, departure_time, joined_at)
SELECT lm.loop_id, lm.user_id, 'member',
       coalesce(l.departure_time, l.expires_at - interval '5 hours'),
       coalesce(lm.joined_at, now())
FROM public.loop_members lm JOIN public.loops l ON l.id = lm.loop_id
ON CONFLICT (loop_id, user_id) WHERE loop_id IS NOT NULL DO NOTHING;

-- 3. Notifications + points engine (private) -------------------------------------
CREATE OR REPLACE FUNCTION loop_private.notify_user(
  p_user uuid, p_kind text, p_loop uuid, p_dedupe text,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.user_notifications (user_id, kind, loop_id, payload, dedupe_key)
  SELECT p_user, p_kind, p_loop, coalesce(p_payload, '{}'::jsonb), p_dedupe
  WHERE p_user IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user)
  ON CONFLICT (dedupe_key) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION loop_private.is_sanctioned(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_sanctions s
    WHERE s.user_id = p_user AND s.lifted_at IS NULL
      AND (s.expires_at IS NULL OR s.expires_at > now())
  );
$$;

-- Award points (idempotent on dedupe_key); issue a warning at 3 active
-- points, consuming the oldest active events totalling >= 3.
CREATE OR REPLACE FUNCTION loop_private.award_trust_points(
  p_subject uuid, p_actor uuid, p_kind text, p_points integer,
  p_loop uuid, p_dedupe text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event uuid;
  v_total integer;
  v_warning uuid;
  v_consumed uuid[];
  v_kinds text[];
  v_running integer := 0;
  r record;
BEGIN
  IF p_subject IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_subject) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.trust_events
    (subject_id, actor_id, kind, points, loop_id, dedupe_key)
  VALUES (p_subject, p_actor, p_kind, p_points, p_loop, p_dedupe)
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_event;
  IF v_event IS NULL THEN
    SELECT id INTO v_event FROM public.trust_events WHERE dedupe_key = p_dedupe;
    RETURN v_event;
  END IF;

  -- Serialise warning issuance per subject.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-trust:' || p_subject::text, 0));

  SELECT coalesce(sum(points), 0) INTO v_total
  FROM public.trust_events
  WHERE subject_id = p_subject AND consumed_at IS NULL
    AND retracted_at IS NULL AND expires_at > now();
  IF v_total < 3 THEN RETURN v_event; END IF;

  v_consumed := '{}';
  v_kinds := '{}';
  FOR r IN
    SELECT id, kind, points FROM public.trust_events
    WHERE subject_id = p_subject AND consumed_at IS NULL
      AND retracted_at IS NULL AND expires_at > now()
    ORDER BY created_at ASC, id ASC
  LOOP
    v_consumed := v_consumed || r.id;
    IF NOT (r.kind = ANY (v_kinds)) THEN v_kinds := v_kinds || r.kind; END IF;
    v_running := v_running + r.points;
    EXIT WHEN v_running >= 3;
  END LOOP;

  INSERT INTO public.trust_warnings (subject_id, points_at_warning, source_kinds)
  VALUES (p_subject, v_running, v_kinds)
  RETURNING id INTO v_warning;

  UPDATE public.trust_events
  SET consumed_at = clock_timestamp(), consumed_by_warning_id = v_warning
  WHERE id = ANY (v_consumed);

  PERFORM loop_private.notify_user(
    p_subject, 'warning', p_loop, 'warning:' || v_warning::text,
    jsonb_build_object('warning_id', v_warning, 'source_kinds', v_kinds));

  -- Reporters whose reports formed a consumed cluster hear action was taken.
  PERFORM loop_private.notify_user(
    rep.reporter_id, 'report_outcome', rep.loop_id,
    'report-outcome:' || rep.id::text || ':warning',
    jsonb_build_object('outcome', 'warning_issued'))
  FROM public.user_reports rep
  WHERE rep.cluster_event_id = ANY (v_consumed)
    AND rep.reporter_id IS NOT NULL;

  RETURN v_event;
END;
$$;

CREATE OR REPLACE FUNCTION loop_private.retract_trust_event(p_event uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.trust_events
  SET retracted_at = clock_timestamp()
  WHERE id = p_event AND retracted_at IS NULL;
$$;

REVOKE ALL ON FUNCTION loop_private.notify_user(uuid, text, uuid, text, jsonb),
  loop_private.is_sanctioned(uuid),
  loop_private.award_trust_points(uuid, uuid, text, integer, uuid, text),
  loop_private.retract_trust_event(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.notify_user(uuid, text, uuid, text, jsonb),
  loop_private.is_sanctioned(uuid),
  loop_private.award_trust_points(uuid, uuid, text, integer, uuid, text),
  loop_private.retract_trust_event(uuid)
  TO service_role;

-- 4. Sanction freeze: a banned account cannot participate -------------------------
-- Only client writes as the sanctioned user are frozen; service-role
-- moderation/cleanup and reads, blocking, reporting, export and account
-- deletion keep working.
CREATE OR REPLACE FUNCTION public.guard_sanctioned_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  actor uuid;
  row_json jsonb := to_jsonb(NEW);
BEGIN
  IF caller IS NULL
     OR caller = '00000000-0000-0000-0000-000000000000'::uuid THEN
    RETURN NEW;
  END IF;
  -- Cancelling your own ride stays allowed while suspended.
  IF TG_TABLE_NAME = 'loops' AND (row_json ->> 'status') = 'cancelled' THEN
    RETURN NEW;
  END IF;
  actor := coalesce(
    (row_json ->> 'creator_id')::uuid,
    (row_json ->> 'user_id')::uuid,
    (row_json ->> 'added_by')::uuid,
    (row_json ->> 'voter_id')::uuid,
    (row_json ->> 'reporter_id')::uuid);
  IF actor = caller AND loop_private.is_sanctioned(caller) THEN
    RAISE EXCEPTION 'Your account is suspended by Loop moderation. You cannot create or join rides, post in chat, or add listings while suspended.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_sanctioned_write()
  FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'loops', 'loop_members', 'messages', 'expected_fares',
    'shared_trusted_drivers', 'shared_driver_votes',
    'shared_driver_reports', 'route_alerts', 'trusted_vehicles']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_guard_sanctioned_write ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_guard_sanctioned_write BEFORE INSERT OR UPDATE ON public.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION public.guard_sanctioned_write()', t);
  END LOOP;
END $$;

-- 5. Co-rider eligibility ----------------------------------------------------------
-- Both present at departure: joined by departure and not left before it,
-- and the ride was not cancelled at or before departure.
CREATE OR REPLACE FUNCTION loop_private.co_riders_present(
  p_a uuid, p_b uuid, p_loop uuid
)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pa.departure_time
  FROM public.ride_participation pa
  JOIN public.ride_participation pb
    ON pb.loop_id = pa.loop_id AND pb.user_id = p_b
  LEFT JOIN public.loops l ON l.id = pa.loop_id
  WHERE pa.loop_id = p_loop AND pa.user_id = p_a AND p_a <> p_b
    AND pa.joined_at <= pa.departure_time
    AND (pa.left_at IS NULL OR pa.left_at > pa.departure_time)
    AND pb.joined_at <= pb.departure_time
    AND (pb.left_at IS NULL OR pb.left_at > pb.departure_time)
    AND NOT (l.status = 'cancelled'
             AND coalesce(l.status_changed_at, pa.departure_time)
                   <= pa.departure_time)
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION loop_private.co_riders_present(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.co_riders_present(uuid, uuid, uuid)
  TO service_role;

-- Cluster check after a report lands / is uncounted: 5 distinct active
-- reporters (uncounted, not withdrawn, not dismissed, filed within
-- 180 days) form one 3-point report_cluster event.
CREATE OR REPLACE FUNCTION loop_private.maybe_award_report_cluster(p_reported uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_report_ids uuid[];
  v_event uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-report-cluster:' || p_reported::text, 0));
  SELECT array_agg(id) INTO v_report_ids FROM (
    SELECT DISTINCT ON (reporter_id) id, reporter_id, created_at
    FROM public.user_reports
    WHERE reported_id = p_reported
      AND reporter_id IS NOT NULL
      AND withdrawn_at IS NULL
      AND counted_at IS NULL
      AND resolution IS DISTINCT FROM 'dismissed'
      AND created_at > now() - interval '180 days'
    ORDER BY reporter_id, created_at ASC
  ) firsts;
  IF coalesce(cardinality(v_report_ids), 0) < 5 THEN RETURN; END IF;
  v_report_ids := v_report_ids[1:5];

  v_event := loop_private.award_trust_points(
    p_reported, NULL, 'report_cluster', 3, NULL,
    'report_cluster:' || p_reported::text || ':'
      || md5(array_to_string(v_report_ids, ',')));
  UPDATE public.user_reports
  SET counted_at = clock_timestamp(), cluster_event_id = v_event
  WHERE id = ANY (v_report_ids);
  -- award_trust_points may have issued the warning before the reports
  -- were marked counted, so notify the cluster reporters here too
  -- (notify_user dedupe makes this idempotent).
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

-- Uncount a report (undo / dismissed). If it belonged to a cluster, the
-- cluster point is retracted and its other reports become countable
-- again, so 4 remaining reporters plus a new 5th can still form one.
CREATE OR REPLACE FUNCTION loop_private.uncount_report(p_report uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cluster uuid;
BEGIN
  SELECT cluster_event_id INTO v_cluster
  FROM public.user_reports WHERE id = p_report;
  IF v_cluster IS NULL THEN RETURN; END IF;
  UPDATE public.user_reports
  SET counted_at = NULL, cluster_event_id = NULL
  WHERE cluster_event_id = v_cluster;
  PERFORM loop_private.retract_trust_event(v_cluster);
END;
$$;
REVOKE ALL ON FUNCTION loop_private.uncount_report(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.uncount_report(uuid) TO service_role;

-- 6. Report submit / undo RPCs (the only client write path) ----------------------
REVOKE INSERT ON TABLE public.user_reports FROM authenticated;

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
  IF v_departure > now() THEN
    RAISE EXCEPTION 'You can report a co-rider after the ride departs.';
  END IF;
  IF v_departure < now() - interval '30 days' THEN
    RAISE EXCEPTION 'Reports close 30 days after the ride departs.';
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

CREATE OR REPLACE FUNCTION public.undo_report(p_report_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  v_reported uuid;
BEGIN
  SELECT reported_id INTO v_reported FROM public.user_reports
  WHERE id = p_report_id AND reporter_id = caller
    AND withdrawn_at IS NULL AND resolved_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM loop_private.uncount_report(p_report_id);
  UPDATE public.user_reports
  SET withdrawn_at = clock_timestamp()
  WHERE id = p_report_id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.undo_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.undo_report(uuid) TO authenticated;

-- Own report state for the UI (undo button): latest active report by the
-- caller about a person on a ride, or null.
CREATE OR REPLACE FUNCTION public.my_active_report(p_reported_id uuid, p_loop_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM public.user_reports
  WHERE reporter_id = (SELECT auth.uid())
    AND reported_id = p_reported_id
    AND loop_id = p_loop_id
    AND withdrawn_at IS NULL AND resolved_at IS NULL
  ORDER BY created_at DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.my_active_report(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_active_report(uuid, uuid) TO authenticated;

-- Admin resolve restated: dismissed uncounts (retracting any cluster),
-- actioned notifies the reporter. Withdrawn reports are not resolvable.
CREATE OR REPLACE FUNCTION public.admin_resolve_user_report(
  p_report_id uuid, p_resolution text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reporter uuid;
  v_loop uuid;
  updated int;
BEGIN
  IF p_resolution NOT IN ('actioned', 'dismissed') THEN
    RAISE EXCEPTION 'Invalid resolution.';
  END IF;
  SELECT reporter_id, loop_id INTO v_reporter, v_loop
  FROM public.user_reports
  WHERE id = p_report_id AND resolved_at IS NULL AND withdrawn_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_resolution = 'dismissed' THEN
    PERFORM loop_private.uncount_report(p_report_id);
  END IF;
  UPDATE public.user_reports
  SET resolved_at = clock_timestamp(), resolution = p_resolution
  WHERE id = p_report_id AND resolved_at IS NULL AND withdrawn_at IS NULL;
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated > 0 AND p_resolution = 'actioned' AND v_reporter IS NOT NULL THEN
    PERFORM loop_private.notify_user(
      v_reporter, 'report_outcome', v_loop,
      'report-outcome:' || p_report_id::text || ':actioned',
      jsonb_build_object('outcome', 'actioned'));
  END IF;
  RETURN updated > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_resolve_user_report(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_user_report(uuid, text)
  TO service_role;

-- 7. Owner ban / lift (service role; admin route also bans Auth) ------------------
CREATE OR REPLACE FUNCTION public.admin_ban_user(
  p_user_id uuid, p_reason text DEFAULT NULL, p_days integer DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sanction uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'User not found.';
  END IF;
  SELECT id INTO v_sanction FROM public.user_sanctions
  WHERE user_id = p_user_id AND lifted_at IS NULL
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY created_at DESC LIMIT 1;
  IF v_sanction IS NULL THEN
    INSERT INTO public.user_sanctions (user_id, reason, expires_at)
    VALUES (p_user_id, nullif(trim(coalesce(p_reason, '')), ''),
            CASE WHEN p_days IS NOT NULL AND p_days > 0
                 THEN now() + make_interval(days => p_days) END)
    RETURNING id INTO v_sanction;
  END IF;
  PERFORM loop_private.notify_user(
    p_user_id, 'sanction', NULL, 'sanction:' || v_sanction::text,
    jsonb_build_object('sanction_id', v_sanction));
  -- Reporters hear action was taken; open reports close as actioned.
  PERFORM loop_private.notify_user(
    rep.reporter_id, 'report_outcome', rep.loop_id,
    'report-outcome:' || rep.id::text || ':banned',
    jsonb_build_object('outcome', 'banned'))
  FROM public.user_reports rep
  WHERE rep.reported_id = p_user_id AND rep.reporter_id IS NOT NULL
    AND rep.withdrawn_at IS NULL
    AND rep.created_at > now() - interval '180 days';
  UPDATE public.user_reports
  SET resolved_at = clock_timestamp(), resolution = 'actioned'
  WHERE reported_id = p_user_id AND resolved_at IS NULL
    AND withdrawn_at IS NULL;
  RETURN v_sanction;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_ban_user(uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_ban_user(uuid, text, integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.admin_lift_ban(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE updated int;
BEGIN
  UPDATE public.user_sanctions
  SET lifted_at = clock_timestamp()
  WHERE user_id = p_user_id AND lifted_at IS NULL;
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated > 0 THEN
    PERFORM loop_private.notify_user(
      p_user_id, 'sanction_lifted', NULL,
      'sanction-lifted:' || p_user_id::text || ':'
        || extract(epoch FROM clock_timestamp())::bigint::text, '{}'::jsonb);
  END IF;
  RETURN updated > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_lift_ban(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_lift_ban(uuid) TO service_role;

-- Report guard restated: eligibility + caps live in submit_report (the
-- only client path); the trigger keeps self-report rejection, note
-- trimming and server timestamps for every writer, and the tombstone
-- restore bypass (original age kept, caps already served).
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
  END IF;
  NEW.withdrawn_at := NULL;
  NEW.counted_at := NULL;
  NEW.cluster_event_id := NULL;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_user_report_insert()
  FROM PUBLIC, anon, authenticated;


-- Warning check shared by re-marked no-shows (award_trust_points carries
-- the same logic inline after inserting a fresh event).
CREATE OR REPLACE FUNCTION loop_private.maybe_issue_warning(
  p_subject uuid, p_loop uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer; v_warning uuid; v_consumed uuid[] := '{}';
  v_kinds text[] := '{}'; v_running integer := 0; r record;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-trust:' || p_subject::text, 0));
  SELECT coalesce(sum(points), 0) INTO v_total FROM public.trust_events
  WHERE subject_id = p_subject AND consumed_at IS NULL
    AND retracted_at IS NULL AND expires_at > now();
  IF v_total < 3 THEN RETURN; END IF;
  FOR r IN
    SELECT id, kind, points FROM public.trust_events
    WHERE subject_id = p_subject AND consumed_at IS NULL
      AND retracted_at IS NULL AND expires_at > now()
    ORDER BY created_at ASC, id ASC
  LOOP
    v_consumed := v_consumed || r.id;
    IF NOT (r.kind = ANY (v_kinds)) THEN v_kinds := v_kinds || r.kind; END IF;
    v_running := v_running + r.points;
    EXIT WHEN v_running >= 3;
  END LOOP;
  INSERT INTO public.trust_warnings (subject_id, points_at_warning, source_kinds)
  VALUES (p_subject, v_running, v_kinds) RETURNING id INTO v_warning;
  UPDATE public.trust_events
  SET consumed_at = clock_timestamp(), consumed_by_warning_id = v_warning
  WHERE id = ANY (v_consumed);
  PERFORM loop_private.notify_user(
    p_subject, 'warning', p_loop, 'warning:' || v_warning::text,
    jsonb_build_object('warning_id', v_warning, 'source_kinds', v_kinds));
  PERFORM loop_private.notify_user(
    rep.reporter_id, 'report_outcome', rep.loop_id,
    'report-outcome:' || rep.id::text || ':warning',
    jsonb_build_object('outcome', 'warning_issued'))
  FROM public.user_reports rep
  WHERE rep.cluster_event_id = ANY (v_consumed)
    AND rep.reporter_id IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION loop_private.maybe_issue_warning(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.maybe_issue_warning(uuid, uuid)
  TO service_role;

-- 8. No-show mark / unmark ---------------------------------------------------------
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
  -- Same host->person pair scores at most once per 180 days.
  IF EXISTS (
    SELECT 1 FROM public.trust_events
    WHERE kind = 'no_show' AND actor_id = caller AND subject_id = p_user_id
      AND retracted_at IS NULL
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
    -- Re-mark after unmark: revive the same event, fresh expiry.
    UPDATE public.trust_events
    SET retracted_at = NULL, consumed_at = NULL,
        consumed_by_warning_id = NULL, created_at = clock_timestamp(),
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

CREATE OR REPLACE FUNCTION public.unmark_no_show(p_loop_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  updated int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.loops
                 WHERE id = p_loop_id AND creator_id = caller) THEN
    RAISE EXCEPTION 'Only the ride host can unmark a no-show.';
  END IF;
  UPDATE public.trust_events
  SET retracted_at = clock_timestamp()
  WHERE dedupe_key = 'no_show:' || p_loop_id::text || ':' || p_user_id::text
    AND retracted_at IS NULL;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.unmark_no_show(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unmark_no_show(uuid, uuid) TO authenticated;

-- Host's no-show marks for one ride (UI state; host only).
CREATE OR REPLACE FUNCTION public.my_no_show_marks(p_loop_id uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.subject_id FROM public.trust_events e
  JOIN public.loops l ON l.id = e.loop_id
  WHERE e.loop_id = p_loop_id AND e.kind = 'no_show'
    AND e.retracted_at IS NULL AND l.creator_id = (SELECT auth.uid());
$$;
REVOKE ALL ON FUNCTION public.my_no_show_marks(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_no_show_marks(uuid) TO authenticated;

-- 9. Late host cancel point ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.award_late_cancel_point()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_host uuid := coalesce(NEW.creator_id, OLD.creator_id);
  v_earliest timestamptz := coalesce(OLD.min_departure_time, OLD.departure_time,
                                     NEW.departure_time);
BEGIN
  IF v_host IS NULL OR v_earliest IS NULL THEN RETURN NEW; END IF;
  -- Less than 2 hours before the earliest departure ever set, or after it.
  IF clock_timestamp() < v_earliest - interval '2 hours' THEN
    RETURN NEW;
  END IF;
  -- Other participants who were in the ride into the late window count,
  -- even if the host removed them (or they left) inside it.
  IF NOT EXISTS (
    SELECT 1 FROM public.ride_participation p
    WHERE p.loop_id = NEW.id AND p.user_id <> v_host
      AND p.joined_at <= clock_timestamp()
      AND (p.left_at IS NULL
           OR p.left_at >= v_earliest - interval '2 hours')
  ) THEN
    RETURN NEW;
  END IF;
  PERFORM loop_private.award_trust_points(
    v_host, v_host, 'late_cancel', 1, NEW.id,
    'late_cancel:' || NEW.id::text);
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.award_late_cancel_point()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_award_late_cancel_point ON public.loops;
CREATE TRIGGER trg_award_late_cancel_point
  AFTER UPDATE OF status ON public.loops
  FOR EACH ROW
  WHEN (OLD.status IN ('open', 'started', 'active', 'in_progress')
        AND NEW.status = 'cancelled')
  EXECUTE FUNCTION public.award_late_cancel_point();

-- 10. Warning ack / notification read / trust status --------------------------------
CREATE OR REPLACE FUNCTION public.acknowledge_warning(p_warning_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE updated int;
BEGIN
  UPDATE public.trust_warnings
  SET acknowledged_at = clock_timestamp()
  WHERE id = p_warning_id AND subject_id = (SELECT auth.uid())
    AND acknowledged_at IS NULL;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.acknowledge_warning(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_warning(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_notifications_read(p_ids uuid[] DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE updated int;
BEGIN
  UPDATE public.user_notifications
  SET read_at = clock_timestamp()
  WHERE user_id = (SELECT auth.uid()) AND read_at IS NULL
    AND (p_ids IS NULL OR id = ANY (p_ids[1:200]));
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_notifications_read(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notifications_read(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.my_trust_status()
RETURNS TABLE (active_points integer, unacknowledged_warnings integer,
               sanctioned boolean, unread_notifications integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    coalesce((SELECT sum(points)::integer FROM public.trust_events
              WHERE subject_id = (SELECT auth.uid())
                AND consumed_at IS NULL AND retracted_at IS NULL
                AND expires_at > now()), 0),
    (SELECT count(*)::integer FROM public.trust_warnings
     WHERE subject_id = (SELECT auth.uid()) AND acknowledged_at IS NULL),
    loop_private.is_sanctioned((SELECT auth.uid())),
    (SELECT count(*)::integer FROM public.user_notifications
     WHERE user_id = (SELECT auth.uid()) AND read_at IS NULL);
$$;
REVOKE ALL ON FUNCTION public.my_trust_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_trust_status() TO authenticated;

-- Retention: expired points + 90d, notifications 180d, participation
-- 180d after departure (report window is 30d; pair dedupe uses events).
CREATE OR REPLACE FUNCTION public.purge_trust_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_events int; v_notifs int; v_part int;
BEGIN
  DELETE FROM public.trust_events
  WHERE expires_at < now() - interval '90 days';
  GET DIAGNOSTICS v_events = ROW_COUNT;
  DELETE FROM public.user_notifications
  WHERE created_at < now() - interval '180 days';
  GET DIAGNOSTICS v_notifs = ROW_COUNT;
  DELETE FROM public.ride_participation
  WHERE departure_time < now() - interval '180 days';
  GET DIAGNOSTICS v_part = ROW_COUNT;
  RETURN jsonb_build_object('trust_events_deleted', v_events,
    'notifications_deleted', v_notifs, 'participation_deleted', v_part);
END;
$$;
REVOKE ALL ON FUNCTION public.purge_trust_data()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_trust_data() TO service_role;

-- 11. Tombstone carries trust state -------------------------------------------------
ALTER TABLE public.account_tombstones
  ADD COLUMN IF NOT EXISTS trust_state jsonb NOT NULL DEFAULT '{}'::jsonb;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_account_tombstones_trust_state'
                   AND conrelid = 'public.account_tombstones'::regclass) THEN
    ALTER TABLE public.account_tombstones
      ADD CONSTRAINT check_account_tombstones_trust_state
      CHECK (jsonb_typeof(trust_state) = 'object');
  END IF;
END $$;

-- capture/restore restated from 20261130 + trust_state (see header).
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

  -- Rider reports ABOUT the deleting user: reporter, category, ride
  -- and time only. The free-text note is never copied into the
  -- tombstone (same rule as shared-driver report reasons, 20261125),
  -- so a restored report keeps its existence/category/age but loses
  -- its note. reporter_id may already be NULL (reporter deleted
  -- first; the row was anonymised, not erased).
  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'reporter_id', reporter_id, 'category', category,
             'loop_id', loop_id, 'created_at', created_at)),
           '[]'::jsonb)
  INTO v_reports_about
  FROM public.user_reports
  WHERE reported_id = p_user_id;


  -- Tomorrow round: active warning points, warnings and any active
  -- sanction carry across delete + re-register (same email, 62-day
  -- tombstone cap). No report notes / ride details are copied.
  SELECT jsonb_build_object(
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'kind', kind, 'points', points, 'actor_id', actor_id,
        'created_at', created_at, 'expires_at', expires_at))
      FROM public.trust_events
      WHERE subject_id = p_user_id AND retracted_at IS NULL
        AND consumed_at IS NULL AND expires_at > now()), '[]'::jsonb),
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
  -- new one (note stays NULL: it was never tombstoned). A reporter
  -- who has since deleted their account, or a ride that has since
  -- been purged, degrades to anonymised / unlinked instead of
  -- failing the signup. The guard trigger skips the duplicate
  -- window and daily cap under the restore flag and keeps the
  -- original created_at, so report age stays honest.
  INSERT INTO public.user_reports
    (reporter_id, reported_id, category, note, loop_id, created_at)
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
         coalesce((entry ->> 'created_at')::timestamptz, now())
  FROM jsonb_array_elements(v_tombstone.reports_about) AS entry
  WHERE (entry ->> 'category') IN
          ('harassment', 'unsafe', 'no_show', 'spam_scam', 'other')
    AND ((entry ->> 'reporter_id') IS NULL
         OR (entry ->> 'reporter_id')::uuid <> NEW.id);


  -- Tomorrow round: warning points / warnings / sanction come back
  -- with the same email. Original ages and expiries are kept; actors
  -- who deleted degrade to NULL.
  INSERT INTO public.trust_events
    (subject_id, actor_id, kind, points, dedupe_key, created_at, expires_at)
  SELECT NEW.id,
         CASE WHEN EXISTS (SELECT 1 FROM public.profiles p
                           WHERE p.id = (entry ->> 'actor_id')::uuid)
              THEN (entry ->> 'actor_id')::uuid END,
         entry ->> 'kind',
         (entry ->> 'points')::integer,
         'tombstone:' || v_hash || ':' || entry_idx::text,
         coalesce((entry ->> 'created_at')::timestamptz, now()),
         coalesce((entry ->> 'expires_at')::timestamptz,
                  now() + interval '180 days')
  FROM jsonb_array_elements(
         coalesce(v_tombstone.trust_state -> 'events', '[]'::jsonb))
       WITH ORDINALITY AS t(entry, entry_idx)
  WHERE (entry ->> 'kind') IN ('report_cluster', 'no_show', 'late_cancel')
    AND (entry ->> 'points')::integer BETWEEN 1 AND 3
    AND coalesce((entry ->> 'expires_at')::timestamptz, now()) > now()
  ON CONFLICT (dedupe_key) DO NOTHING;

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

NOTIFY pgrst, 'reload schema';
