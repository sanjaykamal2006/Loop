-- ==============================================================================
-- Migration: 20261128_reminders_route_alerts.sql
-- Departure reminders + private route alerts ("notify me").
--
-- New tables (public tables 18 -> 21 before any parallel round tables):
-- Combined with the parallel fresh-round migrations (20261127-20261129):
-- final schema is 23 public tables, 56 policies, 53 migrations.
--   1. public.route_alerts            -- owner-only private alerts
--   2. public.departure_reminder_log  -- service-role-only dedupe claims
--   3. public.route_alert_notifications -- service-role-only dedupe claims
-- Policies: +3 (route_alerts select/insert/delete). The two log tables
-- deliberately have NO policies: RLS on + no policy + no client grants
-- means only service_role can touch them (same pattern as rate_limits).
--
-- How dispatch works (and what this migration does NOT do):
--   Web Push needs VAPID keys + an HTTPS POST to the push service, which
--   lives in the Next.js app (src/lib/webPush.ts), not in Postgres.
--   pg_cron therefore cannot send reminders. Dispatch is:
--     * POST /api/cron/reminders   -- departure reminders; an external
--       scheduler must call it every ~5 minutes with
--       Authorization: Bearer $REMINDERS_CRON_SECRET (owner deploy step:
--       set the secret in Vercel and add the schedule; .github/workflows
--       is owner-managed). The route fails closed (503) until the
--       secret is set, exactly like /api/cleanup.
--     * POST /api/push/notify-route-alert -- called by the host's client
--       right after ride creation (same pattern as notify-join); the
--       server re-derives matching alerts from the database.
--   What pg_cron CAN do is housekeeping, scheduled below following the
--   20261024 pattern: a daily job reaps expired route alerts and old
--   dedupe-log rows via purge_reminder_data(). The reminders route also
--   purges opportunistically, so expiry holds even without pg_cron.
--
-- Privacy: route alerts are NOT a public board (the removed Ride Wanted
-- feature stays removed). Only the owner can read/write their alerts;
-- matching happens server-side under service_role and the ride host is
-- never told who was alerted.
--
-- Deploy order: apply this migration BEFORE shipping the app build that
-- queries route_alerts (the Home panel and both routes read these
-- tables). The old app against the new schema is unaffected.
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application (apply after 20261126; 20261127 is the
-- parallel security round and has no dependency either way).
-- ==============================================================================

-- 1. Private route alerts ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.route_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  from_location text NOT NULL,
  to_location text NOT NULL,
  -- Calendar date the student wants to travel (Asia/Kolkata). The alert
  -- expires after this date: matching requires the ride's IST departure
  -- date to equal it, and purge_reminder_data() deletes past rows.
  travel_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT check_route_alerts_from_len
    CHECK (length(trim(from_location)) BETWEEN 2 AND 80),
  CONSTRAINT check_route_alerts_to_len
    CHECK (length(trim(to_location)) BETWEEN 2 AND 80),
  CONSTRAINT check_route_alerts_route_differs
    CHECK (
      lower(trim(regexp_replace(from_location, '[^A-Za-z0-9]+', ' ', 'g')))
      <> lower(trim(regexp_replace(to_location, '[^A-Za-z0-9]+', ' ', 'g')))
    )
);

-- One identical alert per student: re-adding the same route+date is a
-- duplicate, not a second slot against the cap. Normalisation here is
-- the SQL-side approximation (case/punctuation/spacing); matching itself
-- is done in the app with the fuller normaliser in src/lib/reminders.ts.
CREATE UNIQUE INDEX IF NOT EXISTS route_alerts_owner_route_date_key
  ON public.route_alerts (
    user_id,
    lower(trim(regexp_replace(from_location, '[^A-Za-z0-9]+', ' ', 'g'))),
    lower(trim(regexp_replace(to_location, '[^A-Za-z0-9]+', ' ', 'g'))),
    travel_date
  );

-- Matching reads by travel_date; the cap check and the owner's list read
-- by user_id.
CREATE INDEX IF NOT EXISTS idx_route_alerts_travel_date
  ON public.route_alerts (travel_date);
CREATE INDEX IF NOT EXISTS idx_route_alerts_user
  ON public.route_alerts (user_id, travel_date);

ALTER TABLE public.route_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.route_alerts FROM PUBLIC, anon;
-- Least privilege on top of RLS: alerts are create/read/delete only.
-- Editing one is delete + re-add, which re-runs the cap/date guard.
REVOKE UPDATE ON TABLE public.route_alerts FROM authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.route_alerts TO authenticated;
GRANT ALL ON TABLE public.route_alerts TO service_role;

DROP POLICY IF EXISTS "route_alerts_select" ON public.route_alerts;
CREATE POLICY "route_alerts_select" ON public.route_alerts
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "route_alerts_insert" ON public.route_alerts;
CREATE POLICY "route_alerts_insert" ON public.route_alerts
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "route_alerts_delete" ON public.route_alerts;
CREATE POLICY "route_alerts_delete" ON public.route_alerts
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- 1b. Write guard: server timestamp, trims, date bounds, active cap -----------
-- SECURITY DEFINER so the cap count sees all of the owner's rows even
-- though the inserting client could only see its own under RLS (same
-- rows here, but the count must not depend on policy shape). The
-- advisory lock serialises concurrent inserts for one student so two
-- parallel requests cannot both pass a count of 4 and land at 6.
CREATE OR REPLACE FUNCTION public.guard_route_alert_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_active integer;
BEGIN
  -- BEFORE triggers run before the RLS WITH CHECK, so without this a
  -- forged insert (someone else's user_id) would hit the cap/date
  -- errors below and leak the victim's alert count instead of the
  -- generic RLS rejection. Service-role inserts have no auth.uid()
  -- and are unaffected.
  IF (SELECT auth.uid()) IS NOT NULL
     AND (SELECT auth.uid()) <> '00000000-0000-0000-0000-000000000000'::uuid
     AND (SELECT auth.uid()) <> NEW.user_id THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "route_alerts"'
      USING ERRCODE = '42501';
  END IF;

  NEW.from_location := trim(regexp_replace(NEW.from_location, '\s+', ' ', 'g'));
  NEW.to_location := trim(regexp_replace(NEW.to_location, '\s+', ' ', 'g'));
  NEW.created_at := clock_timestamp();

  IF NEW.travel_date < v_today THEN
    RAISE EXCEPTION 'Route alert date cannot be in the past.';
  END IF;
  IF NEW.travel_date > v_today + 60 THEN
    RAISE EXCEPTION 'Route alerts can be set at most 60 days ahead.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0));

  SELECT count(*) INTO v_active
  FROM public.route_alerts
  WHERE user_id = NEW.user_id
    AND travel_date >= v_today;

  IF v_active >= 5 THEN
    RAISE EXCEPTION 'You can have at most 5 active route alerts. Delete one to add another.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_route_alert_write()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_route_alert_write ON public.route_alerts;
CREATE TRIGGER trg_guard_route_alert_write
  BEFORE INSERT ON public.route_alerts
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_route_alert_write();

-- 2. Departure reminder dedupe log ---------------------------------------------
-- One row per (ride, member, kind) ever: the cron route INSERTs claims
-- with ON CONFLICT DO NOTHING and only pushes to rows it actually
-- claimed, so overlapping/retried cron calls cannot double-send. On a
-- total send failure the route deletes its claims so the next tick can
-- retry inside the window. Keyed without departure_time on purpose:
-- a host moving departure back and forth must not re-ping every member
-- each edit (the 15m reminder still fires off the new time if unsent).
CREATE TABLE IF NOT EXISTS public.departure_reminder_log (
  loop_id uuid NOT NULL REFERENCES public.loops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (loop_id, user_id, kind),
  CONSTRAINT check_departure_reminder_log_kind
    CHECK (kind IN ('60m', '15m'))
);

ALTER TABLE public.departure_reminder_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.departure_reminder_log
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.departure_reminder_log TO service_role;

-- 3. Route-alert notification dedupe log ----------------------------------------
-- One row per (alert, ride): a retried notify-route-alert call (or a
-- host double-tap) cannot push the same student twice for one ride.
CREATE TABLE IF NOT EXISTS public.route_alert_notifications (
  alert_id uuid NOT NULL REFERENCES public.route_alerts(id) ON DELETE CASCADE,
  loop_id uuid NOT NULL REFERENCES public.loops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_id, loop_id)
);

CREATE INDEX IF NOT EXISTS idx_route_alert_notifications_loop
  ON public.route_alert_notifications (loop_id);

ALTER TABLE public.route_alert_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.route_alert_notifications
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.route_alert_notifications TO service_role;

-- 4. Housekeeping purge ----------------------------------------------------------
-- Expired alerts (travel_date before today IST) and dedupe rows older
-- than 30 days. Called by pg_cron below and opportunistically by
-- POST /api/cron/reminders. Service-role only, like purge_old_data().
CREATE OR REPLACE FUNCTION public.purge_reminder_data()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.route_alerts
  WHERE travel_date < (now() AT TIME ZONE 'Asia/Kolkata')::date;

  DELETE FROM public.departure_reminder_log
  WHERE sent_at < now() - interval '30 days';

  DELETE FROM public.route_alert_notifications
  WHERE sent_at < now() - interval '30 days';
END;
$$;

REVOKE ALL ON FUNCTION public.purge_reminder_data()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_reminder_data() TO service_role;

-- 5. pg_cron housekeeping schedule (guarded; plain Postgres/CI skips) ----------
-- Daily 03:40 UTC, after the existing 03:33 purge. This schedules ONLY
-- the SQL housekeeping above — reminder pushes still need the external
-- 5-minute caller for /api/cron/reminders (see header).
DO $outer$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'loop-purge-reminders') THEN
      PERFORM cron.schedule(
        'loop-purge-reminders', '40 3 * * *',
        'select public.purge_reminder_data()'
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'cron.schedule unavailable: % (reminders route purges opportunistically)', SQLERRM;
  END;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron extension unavailable; skipping schedule (reminders route purges opportunistically)';
END
$outer$;

NOTIFY pgrst, 'reload schema';
