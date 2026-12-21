-- ==============================================================================
-- Migration: 20261121_round5_decisions.sql
-- Round-5 approved product decisions (DB layer):
--
--   1. Phone reveal = mutual consent per ride + timing. loop_members gains
--      phone_shared (boolean NOT NULL DEFAULT false; existing rows default
--      false = nobody reveals anything until they opt in on that ride; the
--      host's member row follows the same rule, no host exception). A
--      member's phone is visible only when ALL hold: viewer and target are
--      members of the same ride, the ride is live (status open/started/
--      active/in_progress) and unexpired (expires_at > now(), the existing
--      end bound), BOTH phone_shared flags are true, and
--      now() >= departure_time - 2 hours. This replaces the 20261118 rule
--      (48h window, host sees all, earlier joiner sees later joiners) in
--      BOTH phone paths: get_loop_contacts() and the profile_contacts
--      SELECT policy. Traced phone paths, complete list: profile_contacts
--      (these two), profiles.phone_number (forced NULL by trigger since
--      20261115, untouched), trusted_vehicles.phone_number (owner-only
--      private book, untouched), emergency_contacts.phone (owner-only,
--      untouched). No view or other RPC returns a phone number.
--      get_loop_contacts returns the caller's own row only under the same
--      mutual rule (sharing + window); a non-sharing caller gets zero rows.
--      Direct profile_contacts reads always allow the owner's own row
--      (profile page), everyone else only under the mutual rule.
--      Toggling: members_update policy (own row only; there was previously
--      no UPDATE policy on loop_members at all) + a guard trigger making
--      loop_id/user_id immutable, so the new UPDATE path cannot forge or
--      move a membership. set_loop_phone_sharing() is the app contract; it
--      also repairs a missing host member row on a live ride. Host rows
--      missing on live rides are backfilled here (auto-enrolment exists
--      since 20261015, so this should be a no-op in practice).
--   2. Chat push cap: NO DB change. The app worker dedupes/caps server-side
--      via the existing service-role-only check_rate_limit(p_key text,
--      p_max_requests integer, p_window_ms integer) -> (allowed, count,
--      remaining, reset_in_seconds) (20261022; fixed window from first hit,
--      key truncated to 256 chars). Suggested key shape:
--      'chatpush:' || loop_id || ':' || recipient_id, max 1 per window.
--      Message inserts are already capped at 30/min/user in the DB
--      (20261117), so push fan-out is bounded even without the app cap.
--   3. Shared trusted-driver directory (private trusted_vehicles is
--      untouched): shared_trusted_drivers (name, vehicle_type, plate;
--      plate_normalized is a generated column -- upper-case alphanumerics
--      only -- with a UNIQUE constraint, so the same plate in any
--      spacing/case is the same driver; NO phone column exists, so none
--      can be published), shared_driver_votes (PK (driver_id, voter_id):
--      one vote per student, changeable by UPDATE, retractable by DELETE),
--      shared_driver_reports (one report per student per driver, insert/
--      read own only, no public read; moderation hides via is_hidden,
--      service-role only -- there is no authenticated UPDATE/DELETE policy
--      on drivers, so entries and votes cannot be rewritten or wiped by
--      clients). get_shared_trusted_drivers() returns counts and
--      rating_percent NULL until at least 5 votes (server-enforced).
--      Individual vote rows are readable only by their voter; everyone
--      else sees aggregates only. Insert caps via consume_db_rate_limit:
--      add driver 5/24h, vote 30/24h, report 10/24h. Residual: these new
--      cap kinds are not carried by the 20261120 account tombstone, so
--      delete+recreate resets them (bounded by student-email signup).
--   4. Ride links: NO DB change. loops_select (20261115) already gives:
--      creator/members can read their ride in any status (until purge);
--      any other signed-in student can read it only while live+unexpired
--      (and female-only rides only for female callers). A link to a
--      cancelled/ended/expired ride therefore returns no row to a
--      non-member -- indistinguishable from a bad id -- so the landing
--      copy must say "ended, cancelled, or no longer available", never
--      claim a specific state it cannot see. Members/host get the real
--      status from the row.
--
-- Schema count changes: 16 -> 19 tables; loop_members +1 column.
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application (ledger 45, through 20261120).
-- ==============================================================================

-- 1a. Per-ride phone-sharing consent flag ------------------------------------
ALTER TABLE public.loop_members
  ADD COLUMN IF NOT EXISTS phone_shared boolean NOT NULL DEFAULT false;

-- 1b. Backfill missing host member rows on live rides -------------------------
-- The host follows the same consent rule, which needs a row to hold the
-- flag. Join-cap/capacity triggers are disabled for the backfill only: the
-- host is not "joining" and must not burn join quota or be blocked by a
-- ride that filled up while their row was missing.
ALTER TABLE public.loop_members DISABLE TRIGGER trg_join_rate_cap;
ALTER TABLE public.loop_members DISABLE TRIGGER trg_check_loop_capacity;

INSERT INTO public.loop_members (loop_id, user_id)
SELECT l.id, l.creator_id
FROM public.loops l
WHERE l.creator_id IS NOT NULL
  AND l.status IN ('open', 'started', 'active', 'in_progress')
  AND l.expires_at > now()
ON CONFLICT (loop_id, user_id) DO NOTHING;

ALTER TABLE public.loop_members ENABLE TRIGGER trg_join_rate_cap;
ALTER TABLE public.loop_members ENABLE TRIGGER trg_check_loop_capacity;

-- 1c. Own-row UPDATE (toggle own flag) + immutable membership keys ------------
DROP POLICY IF EXISTS "members_update" ON public.loop_members;
CREATE POLICY "members_update" ON public.loop_members
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE OR REPLACE FUNCTION public.guard_loop_member_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- The UPDATE policy exists so a member can toggle phone_shared. The
  -- membership identity itself is immutable for every write path, so the
  -- policy can never be used to forge a membership in another ride or to
  -- hand a row to another user. (joined_at is already forced immutable by
  -- trg_force_server_timestamp.)
  IF NEW.loop_id IS DISTINCT FROM OLD.loop_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Ride membership cannot be moved or transferred.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_loop_member_update()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_loop_member_update ON public.loop_members;
CREATE TRIGGER trg_guard_loop_member_update
  BEFORE UPDATE ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_loop_member_update();

-- 1d. App contract: set own consent for one ride ------------------------------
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

  UPDATE public.loop_members
  SET phone_shared = p_shared
  WHERE loop_id = p_loop_id AND user_id = caller;
  IF FOUND THEN
    RETURN p_shared;
  END IF;

  -- No member row: only the host of a live ride may be repaired into one
  -- (auto-enrolment normally guarantees the row; see 1b). Anyone else is
  -- simply not a member and cannot consent their way in. The insert still
  -- passes the join-cap and capacity triggers.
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

-- 1e. get_loop_contacts: mutual consent + 2h-before-departure window ----------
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
    AND owner_m.phone_shared;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.get_loop_contacts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_contacts(uuid) TO authenticated, service_role;

-- 1f. Direct profile_contacts reads mirror the same rule ----------------------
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
        AND now() >= l.departure_time - interval '2 hours'
        AND viewer_m.phone_shared
        AND owner_m.phone_shared
    )
  );

-- 3a. Shared trusted-driver directory -----------------------------------------
CREATE TABLE IF NOT EXISTS public.shared_trusted_drivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_name text NOT NULL,
  vehicle_type text NOT NULL,
  plate_number text,
  plate_normalized text GENERATED ALWAYS AS (
    upper(regexp_replace(plate_number, '[^A-Za-z0-9]', '', 'g'))
  ) STORED,
  added_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Name length + no phone number smuggled into the name field (a run of
  -- 10+ digits, separators allowed): the directory publishes no phones.
  CONSTRAINT check_shared_drivers_name_len
    CHECK (
      length(trim(driver_name)) BETWEEN 1 AND 80
      AND driver_name !~ '(\d[\s\-()+]*){10,}'
    ),
  CONSTRAINT check_shared_drivers_vehicle_type
    CHECK (vehicle_type IN ('bike', 'auto', 'share_auto', 'car')),
  -- Plate is optional; when present it must normalize to 4-15 chars.
  CONSTRAINT check_shared_drivers_plate_len
    CHECK (
      plate_number IS NULL
      OR (
        length(trim(plate_number)) BETWEEN 4 AND 20
        AND length(upper(regexp_replace(plate_number, '[^A-Za-z0-9]', '', 'g')))
              BETWEEN 4 AND 15
      )
    )
);

-- Same normalized plate = same driver. Partial: plateless entries are
-- allowed and never dedupe against each other.
CREATE UNIQUE INDEX IF NOT EXISTS shared_trusted_drivers_plate_normalized_key
  ON public.shared_trusted_drivers (plate_normalized)
  WHERE plate_normalized IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.shared_driver_votes (
  driver_id uuid NOT NULL
    REFERENCES public.shared_trusted_drivers(id) ON DELETE CASCADE,
  voter_id uuid NOT NULL
    REFERENCES public.profiles(id) ON DELETE CASCADE,
  vote smallint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (driver_id, voter_id),
  CONSTRAINT check_shared_driver_votes_vote CHECK (vote IN (-1, 1))
);

CREATE INDEX IF NOT EXISTS idx_shared_driver_votes_voter
  ON public.shared_driver_votes (voter_id);

CREATE TABLE IF NOT EXISTS public.shared_driver_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL
    REFERENCES public.shared_trusted_drivers(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL
    REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT check_shared_driver_reports_reason_len
    CHECK (reason IS NULL OR length(trim(reason)) BETWEEN 1 AND 500),
  CONSTRAINT shared_driver_reports_driver_reporter_key
    UNIQUE (driver_id, reporter_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_driver_reports_driver
  ON public.shared_driver_reports (driver_id);

ALTER TABLE public.shared_trusted_drivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shared_driver_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shared_driver_reports ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.shared_trusted_drivers FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.shared_driver_votes FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.shared_driver_reports FROM PUBLIC, anon;
-- Least privilege on top of RLS: no UPDATE/DELETE on drivers or reports
-- for clients at all (moderation is service-role only).
REVOKE UPDATE, DELETE ON TABLE public.shared_trusted_drivers FROM authenticated;
REVOKE UPDATE, DELETE ON TABLE public.shared_driver_reports FROM authenticated;
GRANT SELECT, INSERT ON TABLE public.shared_trusted_drivers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.shared_driver_votes TO authenticated;
GRANT SELECT, INSERT ON TABLE public.shared_driver_reports TO authenticated;
GRANT ALL ON TABLE public.shared_trusted_drivers TO service_role;
GRANT ALL ON TABLE public.shared_driver_votes TO service_role;
GRANT ALL ON TABLE public.shared_driver_reports TO service_role;

DROP POLICY IF EXISTS "shared_drivers_select" ON public.shared_trusted_drivers;
CREATE POLICY "shared_drivers_select" ON public.shared_trusted_drivers
  FOR SELECT TO authenticated
  USING (is_hidden = false);

DROP POLICY IF EXISTS "shared_drivers_insert" ON public.shared_trusted_drivers;
CREATE POLICY "shared_drivers_insert" ON public.shared_trusted_drivers
  FOR INSERT TO authenticated
  WITH CHECK (
    added_by = (SELECT auth.uid())
    AND is_hidden = false
  );

DROP POLICY IF EXISTS "shared_driver_votes_select" ON public.shared_driver_votes;
CREATE POLICY "shared_driver_votes_select" ON public.shared_driver_votes
  FOR SELECT TO authenticated
  USING (voter_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "shared_driver_votes_insert" ON public.shared_driver_votes;
CREATE POLICY "shared_driver_votes_insert" ON public.shared_driver_votes
  FOR INSERT TO authenticated
  WITH CHECK (
    voter_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.shared_trusted_drivers d
      WHERE d.id = shared_driver_votes.driver_id AND d.is_hidden = false
    )
  );

DROP POLICY IF EXISTS "shared_driver_votes_update" ON public.shared_driver_votes;
CREATE POLICY "shared_driver_votes_update" ON public.shared_driver_votes
  FOR UPDATE TO authenticated
  USING (voter_id = (SELECT auth.uid()))
  WITH CHECK (voter_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "shared_driver_votes_delete" ON public.shared_driver_votes;
CREATE POLICY "shared_driver_votes_delete" ON public.shared_driver_votes
  FOR DELETE TO authenticated
  USING (voter_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "shared_driver_reports_select" ON public.shared_driver_reports;
CREATE POLICY "shared_driver_reports_select" ON public.shared_driver_reports
  FOR SELECT TO authenticated
  USING (reporter_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "shared_driver_reports_insert" ON public.shared_driver_reports;
CREATE POLICY "shared_driver_reports_insert" ON public.shared_driver_reports
  FOR INSERT TO authenticated
  WITH CHECK (
    reporter_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.shared_trusted_drivers d
      WHERE d.id = shared_driver_reports.driver_id
    )
  );

-- 3b. Write guard: server timestamps, trims, insert caps, immutable keys ------
CREATE OR REPLACE FUNCTION public.guard_shared_driver_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'shared_trusted_drivers' THEN
    NEW.driver_name := trim(NEW.driver_name);
    NEW.plate_number := nullif(upper(trim(coalesce(NEW.plate_number, ''))), '');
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
      IF NOT public.consume_db_rate_limit(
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
    IF NOT public.consume_db_rate_limit(
         'shared_driver_report', NEW.reporter_id, 10, 86400000) THEN
      RAISE EXCEPTION 'Too many driver reports in the last 24 hours. Please try again later.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_shared_driver_write()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_shared_drivers_write
  ON public.shared_trusted_drivers;
CREATE TRIGGER trg_guard_shared_drivers_write
  BEFORE INSERT ON public.shared_trusted_drivers
  FOR EACH ROW EXECUTE FUNCTION public.guard_shared_driver_write();

DROP TRIGGER IF EXISTS trg_guard_shared_driver_votes_write
  ON public.shared_driver_votes;
CREATE TRIGGER trg_guard_shared_driver_votes_write
  BEFORE INSERT OR UPDATE ON public.shared_driver_votes
  FOR EACH ROW EXECUTE FUNCTION public.guard_shared_driver_write();

DROP TRIGGER IF EXISTS trg_guard_shared_driver_reports_write
  ON public.shared_driver_reports;
CREATE TRIGGER trg_guard_shared_driver_reports_write
  BEFORE INSERT ON public.shared_driver_reports
  FOR EACH ROW EXECUTE FUNCTION public.guard_shared_driver_write();

-- 3c. App contract: add-or-get a driver by plate (dedupe) ---------------------
-- Returns the existing row (created = false) when the normalized plate is
-- already in the directory, without consuming the add cap. A hidden
-- (moderated) driver is returned as-is; the directory RPC still excludes
-- it and voting on it is rejected by policy.
CREATE OR REPLACE FUNCTION public.add_shared_trusted_driver(
  p_driver_name text,
  p_vehicle_type text,
  p_plate_number text
)
RETURNS TABLE (id uuid, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  normalized text := upper(regexp_replace(
    coalesce(p_plate_number, ''), '[^A-Za-z0-9]', '', 'g'));
  existing_id uuid;
BEGIN
  IF caller IS NULL THEN
    RAISE EXCEPTION 'Not signed in.';
  END IF;

  IF normalized <> '' THEN
    SELECT d.id INTO existing_id
    FROM public.shared_trusted_drivers d
    WHERE d.plate_normalized = normalized;
  END IF;
  IF existing_id IS NOT NULL THEN
    RETURN QUERY SELECT existing_id, false;
    RETURN;
  END IF;

  BEGIN
    RETURN QUERY
    INSERT INTO public.shared_trusted_drivers
      (driver_name, vehicle_type, plate_number, added_by)
    VALUES (p_driver_name, p_vehicle_type, p_plate_number, caller)
    RETURNING shared_trusted_drivers.id, true;
  EXCEPTION WHEN unique_violation THEN
    -- Lost a concurrent add of the same plate; return the winner's row.
    RETURN QUERY
    SELECT d.id, false
    FROM public.shared_trusted_drivers d
    WHERE d.plate_normalized = normalized;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.add_shared_trusted_driver(text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_shared_trusted_driver(text, text, text)
  TO authenticated;

-- 3d. App contract: directory with aggregates, rating hidden below 5 votes ----
CREATE OR REPLACE FUNCTION public.get_shared_trusted_drivers()
RETURNS TABLE (
  id uuid,
  driver_name text,
  vehicle_type text,
  plate_number text,
  plate_normalized text,
  added_by uuid,
  is_mine boolean,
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
    d.plate_number,
    d.plate_normalized,
    d.added_by,
    coalesce(d.added_by = (SELECT auth.uid()), false),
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

NOTIFY pgrst, 'reload schema';
