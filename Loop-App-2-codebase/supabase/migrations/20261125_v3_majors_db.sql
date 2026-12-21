-- ==============================================================================
-- Migration: 20261125_v3_majors_db.sql
-- V3 review majors M1-M3 (DB layer). Independent of the ride-wants removal
-- (20261126): this file can ship before the app build that removes wants.
--
--   M1. Host departure edit defeated phone consent. Consent was given for a
--       departure time; moving departure earlier opened the 2h reveal window
--       instantly with the old consent still on. Now ANY update path (direct
--       API, app, service role) that moves departure_time earlier resets
--       phone_shared=false for every member of that ride, in the same
--       transaction (AFTER UPDATE trigger). Stretching the reveal window
--       from the other end is covered too: extending expires_at so the
--       expires-minus-departure gap grows also resets consent. Moving
--       departure later (with expires following, same gap) does not reset:
--       reveal only gets later, which is what members consented to or
--       safer. Members re-opt-in against the new time if they still want
--       to share. Residual: a share toggle already in flight in a
--       concurrent transaction can land after the reset; the toggle is
--       still that member's own explicit action, just possibly taken
--       against the pre-edit time shown in their UI.
--       Past departure: an authenticated (direct-API/app) insert of a live
--       ride, or an edit that changes departure_time on a live ride, is
--       rejected when departure is more than 5 minutes in the past (clock
--       skew / slow submit grace; inside the grace the window is open but
--       members only share after seeing that departure time). Non-schedule
--       edits to an existing ride whose departure has since passed, edits
--       to ended/cancelled rides, and service-role/owner writes (cron,
--       cleanup, seeds, history) are untouched, so existing rides keep
--       working. Authenticated schedule writes also bound expires_at to
--       (departure, departure + 24h]: the app invariant is departure + 5h,
--       the old CHECK allowed departure + 48h, which let a host stretch
--       post-ride phone access to two days. The 48h CHECK stays as the
--       outer bound for service/owner writes.
--
--   M2. Adder-delete reset shared-driver moderation. The delete policy now
--       requires is_hidden = false, and a BEFORE DELETE trigger rejects an
--       adder deleting a driver that has any report (reports are not
--       readable by the adder under RLS, so the trigger is SECURITY
--       DEFINER; the policy alone could not see other students' reports).
--       Service-role moderation deletes are unaffected. Reports also
--       survive the reporter's account deletion: reporter_id becomes
--       ON DELETE SET NULL and the free-text reason is scrubbed on profile
--       delete, so a reported driver cannot be un-reported by the reporter
--       deleting their account, and no reporter identity or text is kept.
--       The surviving row is just "this driver was reported" until
--       moderation removes the driver or the report. get_shared_trusted_
--       drivers() gains can_delete (is_mine AND no reports; hidden drivers
--       are already excluded) so the UI can hide/disable Delete instead of
--       offering an action the DB will reject. can_delete necessarily
--       reveals to the adder that at least one report exists; it reveals
--       no reporter, count, or reason. Residual: an unreported, unhidden
--       driver can still be deleted by its adder and re-added fresh
--       (votes cascade) -- that is the approved adder-delete feature.
--
--   M3. Delete+recreate reset shared-driver caps and votes. The account
--       tombstone (20261120) now also carries: the shared-driver cap
--       kinds (shared_driver 5/24h, shared_driver_vote 30/24h,
--       shared_driver_report 10/24h), the user's votes as
--       [{driver_id, vote}], and the driver ids they reported (no reason
--       text). On profile creation with the same email, caps are restored
--       under the new id, votes are re-inserted for drivers still listed
--       (the one-vote PK then blocks a second vote), and reports are
--       re-linked to the new id (or re-inserted if the anonymised row is
--       gone), so re-reporting the same driver is blocked by the unique
--       constraint. Restored votes/reports do not consume the daily caps
--       again (guard trigger honours a transaction-local restore flag
--       that only the definer restore function sets; PostgREST clients
--       cannot set custom GUCs). Expiry, honestly: caps keep their own
--       24h windows, bans keep the ride bound, and carried votes/reports
--       extend the tombstone to the existing 62-day hard cap. A voter or
--       reporter who deletes their account therefore leaves a hashed-email
--       tombstone for up to 62 days even with no active cap or ban; after
--       it expires (reaped opportunistically, as before) a recreated
--       account can vote/report again -- but the original vote/report was
--       already removed/anonymised at deletion, so this never stacks two
--       votes for one email at the same time. A different email still
--       evades, as with the existing tombstone.
--
-- Schema counts: 19 tables (unchanged), policies 49 (unchanged; the delete
-- policy is replaced in place), account_tombstones +2 columns.
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application (ledger 48, through 20261124).
-- ==============================================================================

-- ---------------------------------------------------------------------------
-- M1a. Lifecycle guard: past-departure + expires bound for client writes.
-- Body otherwise unchanged from 20261118.
-- ---------------------------------------------------------------------------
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
  departure_changed boolean := false;
  -- Real signed-in caller (app or direct API). Service-role/owner writes
  -- have no user id (NULL in production, zero uuid in the local stub) and
  -- stay exempt from the client schedule bounds below.
  client_write boolean := (SELECT auth.uid()) IS NOT NULL
    AND (SELECT auth.uid()) <> '00000000-0000-0000-0000-000000000000'::uuid;
BEGIN
  -- Direct writes that omit departure_time get the app invariant derived,
  -- instead of a NULL that cleanup/purge can never key off.
  IF NEW.departure_time IS NULL THEN
    NEW.departure_time := NEW.expires_at - interval '5 hours';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Server-forced, never client-writable.
    NEW.status_changed_at := clock_timestamp();
    departure_changed := true;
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
    departure_changed := NEW.departure_time IS DISTINCT FROM OLD.departure_time;
  END IF;

  IF TG_OP = 'INSERT' OR schedule_changed OR reactivating THEN
    IF NEW.departure_time > now() + interval '60 days' THEN
      RAISE EXCEPTION 'Departure time is too far in the future (max 60 days ahead).';
    END IF;
    IF NEW.expires_at > now() + interval '62 days' THEN
      RAISE EXCEPTION 'Ride expiry is too far in the future.';
    END IF;
  END IF;

  -- M1: a client cannot create a live ride already departed, or move a
  -- live ride's departure into the past, to open the phone-reveal window
  -- on consent given for a later time. Only schedule writes are checked,
  -- so editing an in-progress ride (departure already passed, unchanged)
  -- and touching ended/cancelled rides keep working.
  IF client_write
     AND NEW.status = ANY (live_statuses)
     AND departure_changed
     AND NEW.departure_time < clock_timestamp() - interval '5 minutes' THEN
    RAISE EXCEPTION 'Departure time is in the past. Pick a future departure time.';
  END IF;

  -- M1: bound the reveal window's far end for client schedule writes.
  -- App invariant is expires = departure + 5h; allow up to 24h of slack,
  -- not the 48h the outer CHECK permits.
  IF client_write
     AND NEW.status = ANY (live_statuses)
     AND (TG_OP = 'INSERT' OR schedule_changed)
     AND (NEW.expires_at <= NEW.departure_time
          OR NEW.expires_at > NEW.departure_time + interval '24 hours') THEN
    RAISE EXCEPTION 'Ride expiry must be after departure and within 24 hours of it.';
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

-- ---------------------------------------------------------------------------
-- M1b. Consent reset: departure moved earlier, or the expires gap stretched,
-- turns phone sharing OFF for every member, whoever made the edit.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reset_phone_consent_on_schedule_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.loop_members
  SET phone_shared = false
  WHERE loop_id = NEW.id
    AND phone_shared;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reset_phone_consent_on_schedule_change()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_reset_phone_consent_on_schedule_change
  ON public.loops;
CREATE TRIGGER trg_reset_phone_consent_on_schedule_change
  AFTER UPDATE OF departure_time, expires_at ON public.loops
  FOR EACH ROW
  WHEN (
    NEW.departure_time < OLD.departure_time
    OR (
      NEW.expires_at > OLD.expires_at
      AND (NEW.expires_at - NEW.departure_time)
          > (OLD.expires_at - OLD.departure_time)
    )
  )
  EXECUTE FUNCTION public.reset_phone_consent_on_schedule_change();

-- ---------------------------------------------------------------------------
-- M2a. Adder-delete: not when hidden (policy), not when reported (trigger).
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "shared_drivers_delete" ON public.shared_trusted_drivers;
CREATE POLICY "shared_drivers_delete" ON public.shared_trusted_drivers
  FOR DELETE TO authenticated
  USING (
    added_by = (SELECT auth.uid())
    AND is_hidden = false
  );

CREATE OR REPLACE FUNCTION public.guard_shared_driver_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only the adder's own delete is restricted. Service-role moderation
  -- (no user id) and any other path that reaches here can still remove a
  -- reported/hidden driver; RLS already stops other students entirely.
  IF (SELECT auth.uid()) IS NOT NULL
     AND (SELECT auth.uid()) <> '00000000-0000-0000-0000-000000000000'::uuid
     AND (SELECT auth.uid()) = OLD.added_by
     AND (
       OLD.is_hidden
       OR EXISTS (
         SELECT 1 FROM public.shared_driver_reports r
         WHERE r.driver_id = OLD.id
       )
     ) THEN
    RAISE EXCEPTION 'This driver has been reported, so it cannot be deleted by the student who added it.';
  END IF;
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

-- ---------------------------------------------------------------------------
-- M2b. Reports survive reporter account deletion, anonymised.
-- ---------------------------------------------------------------------------
ALTER TABLE public.shared_driver_reports
  ALTER COLUMN reporter_id DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'shared_driver_reports_reporter_id_fkey'
      AND conrelid = 'public.shared_driver_reports'::regclass
  ) THEN
    ALTER TABLE public.shared_driver_reports
      DROP CONSTRAINT shared_driver_reports_reporter_id_fkey;
  END IF;
  ALTER TABLE public.shared_driver_reports
    ADD CONSTRAINT shared_driver_reports_reporter_id_fkey
    FOREIGN KEY (reporter_id) REFERENCES public.profiles(id)
    ON DELETE SET NULL;
END $$;

-- Scrub the free-text reason before the reporter link is nulled, so the
-- surviving moderation row carries no text the reporter wrote.
CREATE OR REPLACE FUNCTION public.scrub_driver_reports_on_profile_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.shared_driver_reports
  SET reason = NULL
  WHERE reporter_id = OLD.id
    AND reason IS NOT NULL;
  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.scrub_driver_reports_on_profile_delete()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_scrub_driver_reports_on_profile_delete
  ON public.profiles;
CREATE TRIGGER trg_scrub_driver_reports_on_profile_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.scrub_driver_reports_on_profile_delete();

-- ---------------------------------------------------------------------------
-- M2c. Directory RPC gains can_delete. Return type changes: drop + recreate.
-- Body otherwise unchanged from 20261122.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_shared_trusted_drivers();
CREATE FUNCTION public.get_shared_trusted_drivers()
RETURNS TABLE (
  id uuid,
  driver_name text,
  vehicle_type text,
  phone_number text,
  phone_normalized text,
  added_by uuid,
  is_mine boolean,
  can_delete boolean,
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
    d.added_by,
    coalesce(d.added_by = (SELECT auth.uid()), false),
    coalesce(d.added_by = (SELECT auth.uid()), false)
      AND NOT EXISTS (
        SELECT 1 FROM public.shared_driver_reports r
        WHERE r.driver_id = d.id
      ),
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
  WHERE d.is_hidden = false
    AND (SELECT auth.uid()) IS NOT NULL
  GROUP BY d.id
  ORDER BY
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

-- ---------------------------------------------------------------------------
-- M3a. Tombstone carries shared-driver votes + reported driver ids.
-- ---------------------------------------------------------------------------
ALTER TABLE public.account_tombstones
  ADD COLUMN IF NOT EXISTS shared_driver_votes jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.account_tombstones
  ADD COLUMN IF NOT EXISTS shared_driver_report_ids uuid[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_account_tombstones_driver_votes'
      AND conrelid = 'public.account_tombstones'::regclass
  ) THEN
    ALTER TABLE public.account_tombstones
      ADD CONSTRAINT check_account_tombstones_driver_votes
      CHECK (jsonb_typeof(shared_driver_votes) = 'array');
  END IF;
END $$;

-- Capture: 20261120 body + shared-driver cap kinds, votes, report ids.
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
        'shared_driver', 'shared_driver_vote', 'shared_driver_report')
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

  SELECT greatest(
           (SELECT max((value ->> 'reset_at')::timestamptz)
            FROM jsonb_each(v_caps)),
           v_ban_expires,
           CASE WHEN jsonb_array_length(v_votes) > 0
                  OR cardinality(v_report_ids) > 0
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
     shared_driver_report_ids, expires_at)
  VALUES (v_hash, v_caps, v_bans, v_votes, v_report_ids, v_expires)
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
    expires_at = greatest(public.account_tombstones.expires_at,
                          EXCLUDED.expires_at);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.capture_account_tombstone(uuid, text)
  FROM PUBLIC, anon, authenticated;

-- Restore: 20261120 body + shared-driver kinds, votes, reports.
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
          'shared_driver', 'shared_driver_vote', 'shared_driver_report')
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

  PERFORM set_config('loop.tombstone_restore', 'off', true);

  DELETE FROM public.account_tombstones WHERE email_hash = v_hash;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restore_tombstone_on_profile_insert()
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- M3b. Guard trigger: tombstone-restored votes/reports skip the daily cap.
-- Body otherwise unchanged from 20261122.
-- ---------------------------------------------------------------------------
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
      -- A vote can change value, never move to another driver or voter
      -- (moving would bypass the insert cap and the one-vote PK).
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
         'shared_driver_report', NEW.reporter_id, 10, 86400000) THEN
      RAISE EXCEPTION 'Too many driver reports in the last 24 hours. Please try again later.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_shared_driver_write()
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
