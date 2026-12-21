-- =============================================================================
-- Migration: 20261132_reports_whitelist.sql
-- REPORT_FRESH2 M7 + M8 + M11 (minor 11 is app-side: /api/admin/stats no
-- longer accepts CLEANUP_CRON_SECRET).
--
-- M7/M8 Reports operation. Rider reports (user_reports) and shared-driver
-- reports (shared_driver_reports) gain a resolution state so a real
-- review queue exists: resolved_at + resolution, set ONLY through the
-- service-role RPCs below (clients still have no UPDATE/DELETE grant on
-- either table, and a BEFORE INSERT trigger forces every new report to
-- start unresolved, so a reporter cannot pre-resolve their own report).
-- The queue itself is GET/POST /api/admin/reports (dedicated
-- ADMIN_REPORTS_SECRET bearer, service-role reads/writes; see
-- docs/OPERATIONS.md runbook). Review is best-effort with no SLA; the
-- in-app copy now says exactly that.
--
--   * admin_resolve_user_report(id, 'actioned'|'dismissed')
--   * admin_moderate_driver(driver_id, 'restore'|'remove'|'keep_hidden')
--       restore     = unhide listing + resolve all its open reports
--                     as 'restored'
--       remove      = delete listing (votes cascade; reports detach and
--                     reasons scrub via the 20261127 delete guard) +
--                     resolve its open reports as 'removed'
--       keep_hidden = listing stays hidden, open reports resolved as
--                     'dismissed' (admin can still restore/remove later
--                     from the hidden-listings queue)
--   * admin_resolve_driver_report(id, resolution) -- per-report entry
--     point; delegates to admin_moderate_driver when the listing still
--     exists so sibling open reports cannot be left dangling over a
--     restored/removed listing.
--   All three are EXECUTE-granted to service_role only.
--
-- Retention (purge_old_reports, service-role only; scheduled daily via
-- pg_cron when available and also called by POST /api/cleanup):
--   * resolved reports: deleted 90 days after resolved_at
--   * unresolved reports: deleted 180 days after created_at
-- Purging a driver report never unhides the listing; a hidden listing
-- whose reports aged out stays in the admin hidden-listings queue until
-- an admin restores or removes it (or the adder deletes it).
--
-- Instant-hide abuse cap: shared_driver_report drops 10 -> 3 reports /
-- 24h per reporter (guard_shared_driver_write restated from 20261125
-- with only that number changed; tombstone-restore bypass preserved).
-- Because the first report hides a listing, one account can now hide at
-- most 3 listings a day. Residuals, stated plainly: coordinated
-- accounts can still hide 3 listings each per day, and an adder who
-- deletes a hidden listing and re-adds the same number gets a fresh
-- visible listing with no report linkage (reports stay detached and
-- reason-scrubbed by design, so no phone linkage is retained to
-- re-attach; the add cap and a fresh report are the bounds). Unhiding
-- is now a queue action instead of raw SQL, which is the mitigation.
--
-- M11 Whitelist revocation: no schema change. Enforcement is app-side
-- (validate-email now checks login too, the session check signs out a
-- revoked external account, and syncWhitelistToDatabase bans auth users
-- whose external email is no longer allowed / unbans re-allowed ones).
-- Manual rows in allowed_external_emails (e.g. the seeded founder row)
-- are still never touched by env sync; deleting a manual row denies
-- login immediately and the next sync/cleanup bans the auth user.
--
-- Schema counts: tables/policies unchanged (columns, indexes, triggers
-- and functions only). Idempotent / guarded for plain-Postgres CI
-- rebuilds and production application after 20261131.
-- =============================================================================

-- 1. Resolution state ---------------------------------------------------------
ALTER TABLE public.user_reports
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolution text;
ALTER TABLE public.shared_driver_reports
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolution text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_user_reports_resolution'
                   AND conrelid = 'public.user_reports'::regclass) THEN
    ALTER TABLE public.user_reports
      ADD CONSTRAINT check_user_reports_resolution
      CHECK ((resolved_at IS NULL) = (resolution IS NULL)
             AND (resolution IS NULL
                  OR resolution IN ('actioned', 'dismissed')));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_shared_driver_reports_resolution'
                   AND conrelid = 'public.shared_driver_reports'::regclass) THEN
    ALTER TABLE public.shared_driver_reports
      ADD CONSTRAINT check_shared_driver_reports_resolution
      CHECK ((resolved_at IS NULL) = (resolution IS NULL)
             AND (resolution IS NULL
                  OR resolution IN ('restored', 'removed', 'dismissed')));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_user_reports_open
  ON public.user_reports (created_at)
  WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_shared_driver_reports_open
  ON public.shared_driver_reports (created_at)
  WHERE resolved_at IS NULL;

-- New reports always start open, whoever inserts them (a client that
-- supplies resolved_at/resolution has them stripped, not honoured).
CREATE OR REPLACE FUNCTION public.force_report_open()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.resolved_at := NULL;
  NEW.resolution := NULL;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.force_report_open()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_force_user_report_open ON public.user_reports;
CREATE TRIGGER trg_force_user_report_open
  BEFORE INSERT ON public.user_reports
  FOR EACH ROW EXECUTE FUNCTION public.force_report_open();

DROP TRIGGER IF EXISTS trg_force_driver_report_open
  ON public.shared_driver_reports;
CREATE TRIGGER trg_force_driver_report_open
  BEFORE INSERT ON public.shared_driver_reports
  FOR EACH ROW EXECUTE FUNCTION public.force_report_open();

-- 2. Driver-report cap 10 -> 3 / 24h (body from 20261125, cap only) -----------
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
      NEW.created_at := clock_timestamp();
      NEW.updated_at := clock_timestamp();
      IF NOT restoring AND NOT public.consume_db_rate_limit(
           'shared_driver_vote', NEW.voter_id, 30, 86400000) THEN
        RAISE EXCEPTION 'Too many driver votes in the last 24 hours. Please try again later.';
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
    -- 3/24h (was 10): the first report hides a listing, so this bounds
    -- one account to hiding at most 3 listings a day.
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

-- 3. Admin review RPCs (service-role only) -------------------------------------
CREATE OR REPLACE FUNCTION public.admin_resolve_user_report(
  p_report_id uuid,
  p_resolution text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  updated int;
BEGIN
  IF p_resolution NOT IN ('actioned', 'dismissed') THEN
    RAISE EXCEPTION 'Invalid resolution.';
  END IF;
  UPDATE public.user_reports
  SET resolved_at = clock_timestamp(), resolution = p_resolution
  WHERE id = p_report_id AND resolved_at IS NULL;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_resolve_user_report(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_user_report(uuid, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.admin_moderate_driver(
  p_driver_id uuid,
  p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  report_ids uuid[];
  resolved_count int;
BEGIN
  IF p_action NOT IN ('restore', 'remove', 'keep_hidden') THEN
    RAISE EXCEPTION 'Invalid action.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.shared_trusted_drivers
                 WHERE id = p_driver_id) THEN
    RETURN jsonb_build_object('found', false, 'reports_resolved', 0);
  END IF;

  SELECT coalesce(array_agg(id), '{}') INTO report_ids
  FROM public.shared_driver_reports
  WHERE driver_id = p_driver_id AND resolved_at IS NULL;

  IF p_action = 'restore' THEN
    UPDATE public.shared_trusted_drivers
    SET is_hidden = false WHERE id = p_driver_id;
  ELSIF p_action = 'remove' THEN
    -- Delete guard scrubs reasons; FK detaches the report rows.
    DELETE FROM public.shared_trusted_drivers WHERE id = p_driver_id;
  END IF;
  -- keep_hidden: listing untouched, reports resolved as dismissed.

  UPDATE public.shared_driver_reports
  SET resolved_at = clock_timestamp(),
      resolution = CASE p_action
                     WHEN 'restore' THEN 'restored'
                     WHEN 'remove' THEN 'removed'
                     ELSE 'dismissed'
                   END
  WHERE id = ANY (report_ids) AND resolved_at IS NULL;
  GET DIAGNOSTICS resolved_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'found', true,
    'action', p_action,
    'reports_resolved', resolved_count
  );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_moderate_driver(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_moderate_driver(uuid, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.admin_resolve_driver_report(
  p_report_id uuid,
  p_resolution text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_driver_id uuid;
  updated int;
BEGIN
  IF p_resolution NOT IN ('restored', 'removed', 'dismissed') THEN
    RAISE EXCEPTION 'Invalid resolution.';
  END IF;
  SELECT driver_id INTO v_driver_id
  FROM public.shared_driver_reports
  WHERE id = p_report_id AND resolved_at IS NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'reports_resolved', 0);
  END IF;
  IF v_driver_id IS NULL THEN
    -- Detached report (listing already deleted): resolve just this row.
    UPDATE public.shared_driver_reports
    SET resolved_at = clock_timestamp(), resolution = p_resolution
    WHERE id = p_report_id AND resolved_at IS NULL;
    GET DIAGNOSTICS updated = ROW_COUNT;
    RETURN jsonb_build_object('found', updated > 0,
                              'reports_resolved', updated);
  END IF;
  RETURN public.admin_moderate_driver(
    v_driver_id,
    CASE p_resolution
      WHEN 'restored' THEN 'restore'
      WHEN 'removed' THEN 'remove'
      ELSE 'keep_hidden'
    END
  );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_resolve_driver_report(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_driver_report(uuid, text)
  TO service_role;

-- 4. Retention purge ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_old_reports()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  user_deleted int;
  driver_deleted int;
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

  RETURN jsonb_build_object(
    'user_reports_deleted', user_deleted,
    'driver_reports_deleted', driver_deleted
  );
END;
$$;
REVOKE ALL ON FUNCTION public.purge_old_reports()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_reports() TO service_role;

-- Daily 03:45 UTC, after the existing purges (guarded; plain Postgres/CI
-- skips, and POST /api/cleanup calls the same RPC as the fallback).
DO $outer$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM cron.job
                   WHERE jobname = 'loop-purge-reports') THEN
      PERFORM cron.schedule(
        'loop-purge-reports', '45 3 * * *',
        'select public.purge_old_reports()'
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'cron.schedule unavailable: % (cleanup route purges opportunistically)', SQLERRM;
  END;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron extension unavailable; skipping schedule (cleanup route purges opportunistically)';
END
$outer$;

NOTIFY pgrst, 'reload schema';
