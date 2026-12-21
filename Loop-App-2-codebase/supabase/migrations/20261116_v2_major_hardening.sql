-- ==============================================================================
-- Migration: 20261116_v2_major_hardening.sql
-- V2 review majors N1-N4 (REPORT_V2.md):
--
--   N1  loops.expires_at / departure_time / status were unconstrained
--       direct-write fields: a host could set expires_at = '9999-01-01' and
--       keep a ride "live" forever, defeating every 20261115 privacy window
--       (roster/profile/phone visibility, expiry, purge). The app always
--       writes expires_at = departure_time + 5h (CreateView / EditLoopModal /
--       ReturnTripModal). Now: legacy rows are sanitized once (below), then
--       CHECKs bound status to the known set and expires_at <= departure+48h,
--       departure_time/status become NOT NULL, and a trigger bounds the
--       time-relative horizon (departure <= now()+60d, expires <= now()+62d)
--       on insert / when those fields change / on reactivation into a live
--       status. Unrelated updates to legacy rows (cancel, cron expire) are
--       not trapped by the horizon trigger.
--   N2  Female-only reactivation bypass: cancel -> member changes gender
--       away from female (allowed while not live) -> host sets status='open'
--       put a non-female member inside a female-only ride. A transition
--       guard now re-validates every member (and the creator) on entry into
--       a live status. Gender remains self-reported; this closes the
--       sequence, it does not verify anyone.
--   N3  ride_intents / expected_fares unbounded direct-write. CHECKs (NOT
--       VALID: legacy rows are not re-checked, every new write is) bound
--       text lengths, destination_key format (the RPC lower/trims; direct
--       writes must already be normalized, and phone-number-like keys are
--       rejected), expiry relative to depart_date, and fare range.
--       Triggers cap active ride_intents per user (20) and expected_fares
--       rows per user (20), and bound depart_date horizon (<= today+60).
--       expected_fares.created_at is now server-forced like the other
--       tables, and get_expected_fares() gains a LIMIT (it returned every
--       row ever posted). Direct INSERT stays: the app inserts
--       expected_fares directly (ExpectedFaresModal), so revoking it would
--       break the fare board; constraints+caps are the fix.
--   N4  Avatars (DB-side only): per-user object cap (20) on the avatars
--       bucket, UPDATE policy can no longer rename an object into another
--       user's prefix shape, and account-deletion erasure also matches the
--       'avatars/<uid>-...' / 'avatars/<uid>/...' shapes and owner match.
--       The bucket stays PUBLIC on purpose: the app stores getPublicUrl()
--       URLs in profiles.avatar_url and renders them directly
--       (ProfileView), so flipping the bucket private in this migration
--       would break every existing avatar. Private bucket + signed URLs is
--       an app change, still owed. avatar_url host is likewise NOT
--       restricted to the Supabase storage host: only-https is enforced
--       (20261115); legacy/OAuth-hosted URLs cannot be ruled out from the
--       DB side, and a host allowlist would break them silently.
--
-- Deliberately NOT done here:
--   * Validating the three pre-existing NOT VALID constraints (push
--     endpoint allowlist, avatar https, display_name): legacy prod rows
--     cannot be inspected from a migration, and a failed VALIDATE would
--     abort this whole hardening. They still enforce every new write.
--     Validate in a maintenance window after checking legacy rows.
--   * N6 reg_no: profiles_select is already scoped (self / co-member
--     within 7 days / live-ride host, 20261115), but it exposes the full
--     row including reg_no to that audience, and the app feed payload
--     selects creator reg_no. Column-level REVOKE would break the app's
--     own-profile and roster reads; removing reg_no from the feed payload
--     is an app change. No DB change is safe here alone.
--
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production (ledger 40) application.
-- ==============================================================================

-- 1. N1: sanitize legacy loops rows, then constrain ----------------------------
-- The quota trigger re-validates participants_limit/total_fare on every
-- update; a pre-trigger legacy row outside those ranges must not abort the
-- sanitize. It is re-enabled immediately after.
ALTER TABLE public.loops DISABLE TRIGGER trg_check_active_loops_quota;

-- Backfill departure_time from the app invariant (expires = departure + 5h)
-- so NULL-departure rides become purgeable instead of immortal.
UPDATE public.loops
SET departure_time = expires_at - interval '5 hours'
WHERE departure_time IS NULL;

-- Unknown/NULL status is already invisible to every live-ride policy;
-- normalize it to the terminal state it effectively is.
UPDATE public.loops
SET status = 'ended'
WHERE status IS NULL
   OR status NOT IN ('open', 'started', 'active', 'in_progress',
                     'ended', 'cancelled', 'completed');

-- Clamp far-future expiry: at most departure+48h (app writes +5h), and at
-- most now()+62d so even a legacy ride with a year-9999 departure stops
-- being "live" within the horizon instead of forever.
UPDATE public.loops
SET expires_at = LEAST(expires_at,
                       departure_time + interval '48 hours',
                       now() + interval '62 days')
WHERE expires_at > departure_time + interval '48 hours'
   OR expires_at > now() + interval '62 days';

ALTER TABLE public.loops ENABLE TRIGGER trg_check_active_loops_quota;

ALTER TABLE public.loops ALTER COLUMN departure_time SET NOT NULL;
ALTER TABLE public.loops ALTER COLUMN status SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_loops_status_valid'
      AND conrelid = 'public.loops'::regclass
  ) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_status_valid CHECK (
        status IN ('open', 'started', 'active', 'in_progress',
                   'ended', 'cancelled', 'completed')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_loops_expires_bounded'
      AND conrelid = 'public.loops'::regclass
  ) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_expires_bounded CHECK (
        expires_at <= departure_time + interval '48 hours'
      );
  END IF;
END $$;

-- Time-relative horizon (a CHECK cannot use now()). Enforced on insert,
-- when departure/expires actually change, and on reactivation into a live
-- status -- so cancel/expire/edit-other-fields on a legacy row still work,
-- but no write can (re)create a ride that stays live past the horizon.
CREATE OR REPLACE FUNCTION public.guard_loops_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  live_statuses CONSTANT text[] := ARRAY['open', 'started', 'active', 'in_progress'];
  reactivating boolean := false;
  schedule_changed boolean := false;
BEGIN
  -- Direct writes that omit departure_time get the app invariant derived,
  -- instead of a NULL that cleanup/purge can never key off.
  IF NEW.departure_time IS NULL THEN
    NEW.departure_time := NEW.expires_at - interval '5 hours';
  END IF;

  IF TG_OP = 'UPDATE' THEN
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

-- 2. N2: female-only reactivation guard -----------------------------------------
CREATE OR REPLACE FUNCTION public.guard_female_only_reactivation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_female_only IS TRUE
     AND NEW.status IN ('open', 'started', 'active', 'in_progress')
     AND NOT (OLD.status IN ('open', 'started', 'active', 'in_progress')) THEN
    IF EXISTS (
      SELECT 1
      FROM public.loop_members lm
      LEFT JOIN public.profiles p ON p.id = lm.user_id
      WHERE lm.loop_id = NEW.id
        AND coalesce(p.gender, '') <> 'female'
    ) OR EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = NEW.creator_id
        AND coalesce(p.gender, '') <> 'female'
    ) THEN
      RAISE EXCEPTION 'Cannot reopen this female-only ride while members who have not self-reported as female are enrolled. Remove them first or create a new ride.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_female_only_reactivation()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_female_only_reactivation ON public.loops;
CREATE TRIGGER trg_guard_female_only_reactivation
  BEFORE UPDATE OF status ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.guard_female_only_reactivation();

-- 3. N3a: ride_intents bounds ----------------------------------------------------
-- Clamp legacy expiry so no board entry is permanent (no unique-key risk:
-- only expires_at moves, and only downwards).
UPDATE public.ride_intents
SET expires_at = LEAST(expires_at,
                       (depart_date + interval '5 days')::timestamptz,
                       now() + interval '65 days')
WHERE expires_at > (depart_date + interval '5 days')::timestamptz
   OR expires_at > now() + interval '65 days';

DO $$
BEGIN
  -- destination_key is broadcast to every authenticated user on the board.
  -- The RPC normalizes to lower(trim(...)); direct writes must already be
  -- in that shape, bounded, and not a phone number / email in disguise
  -- (at most 6 digits total anywhere in the key).
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_ride_intents_destination_key'
      AND conrelid = 'public.ride_intents'::regclass
  ) THEN
    ALTER TABLE public.ride_intents
      ADD CONSTRAINT check_ride_intents_destination_key CHECK (
        length(destination_key) BETWEEN 1 AND 80
        AND destination_key = lower(trim(destination_key))
        AND destination_key !~ '[[:cntrl:]]'
        AND position('@' in destination_key) = 0
        AND length(regexp_replace(destination_key, '[^0-9]', '', 'g')) <= 6
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_ride_intents_note_len'
      AND conrelid = 'public.ride_intents'::regclass
  ) THEN
    ALTER TABLE public.ride_intents
      ADD CONSTRAINT check_ride_intents_note_len CHECK (
        note IS NULL OR length(note) <= 280
      ) NOT VALID;
  END IF;

  -- RPC writes expires_at = depart_date + 2 days; allow slack, not forever.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_ride_intents_expires_bounded'
      AND conrelid = 'public.ride_intents'::regclass
  ) THEN
    ALTER TABLE public.ride_intents
      ADD CONSTRAINT check_ride_intents_expires_bounded CHECK (
        expires_at <= (depart_date + interval '5 days')::timestamptz
      ) NOT VALID;
  END IF;
END $$;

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

  IF TG_OP = 'INSERT' OR date_changed THEN
    IF NEW.depart_date > current_date + 60 THEN
      RAISE EXCEPTION 'Ride-want date is too far in the future (max 60 days ahead).';
    END IF;
  END IF;

  -- Per-user cap on active (unexpired) intents. Re-posting an intent that
  -- already exists (RPC ON CONFLICT DO NOTHING dedup) is not a new row
  -- and must not trip the cap.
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

    SELECT count(*) INTO active_count
    FROM public.ride_intents
    WHERE user_id = NEW.user_id
      AND expires_at > now()
      AND id <> NEW.id;

    IF active_count >= 20 THEN
      RAISE EXCEPTION 'Too many active ride wants (max 20). Remove an old one first.';
    END IF;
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

-- 4. N3b: expected_fares bounds ---------------------------------------------------
-- Sanitize legacy values that are safe to clamp/truncate in place (no
-- unique key on this table, so no collision risk).
UPDATE public.expected_fares
SET expected_fare = LEAST(GREATEST(expected_fare, 0), 100000),
    from_location = left(from_location, 120),
    to_location = left(to_location, 120),
    vehicle_type = CASE
      WHEN vehicle_type IN ('auto', 'bike', 'share_auto', 'cab', 'car')
        THEN vehicle_type
      ELSE NULL
    END
WHERE expected_fare < 0 OR expected_fare > 100000
   OR length(from_location) > 120
   OR length(to_location) > 120
   OR (vehicle_type IS NOT NULL
       AND vehicle_type NOT IN ('auto', 'bike', 'share_auto', 'cab', 'car'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_expected_fares_fare_range'
      AND conrelid = 'public.expected_fares'::regclass
  ) THEN
    ALTER TABLE public.expected_fares
      ADD CONSTRAINT check_expected_fares_fare_range CHECK (
        expected_fare >= 0 AND expected_fare <= 100000
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_expected_fares_locations_len'
      AND conrelid = 'public.expected_fares'::regclass
  ) THEN
    ALTER TABLE public.expected_fares
      ADD CONSTRAINT check_expected_fares_locations_len CHECK (
        length(trim(from_location)) BETWEEN 1 AND 120
        AND length(trim(to_location)) BETWEEN 1 AND 120
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_expected_fares_vehicle_type'
      AND conrelid = 'public.expected_fares'::regclass
  ) THEN
    ALTER TABLE public.expected_fares
      ADD CONSTRAINT check_expected_fares_vehicle_type CHECK (
        vehicle_type IS NULL
        OR vehicle_type IN ('auto', 'bike', 'share_auto', 'cab', 'car')
      ) NOT VALID;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_expected_fares_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_count integer;
BEGIN
  SELECT count(*) INTO existing_count
  FROM public.expected_fares
  WHERE user_id = NEW.user_id
    AND id <> NEW.id;

  IF existing_count >= 20 THEN
    RAISE EXCEPTION 'Too many expected-fare entries (max 20). Delete an old one first.';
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

-- Server-force expected_fares.created_at (was the one table 20261114
-- missed; the fare board orders by it, so it was forgeable for pinning).
CREATE OR REPLACE FUNCTION public.force_server_timestamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'loop_members' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.joined_at := clock_timestamp();
    ELSE
      NEW.joined_at := OLD.joined_at;
    END IF;
  ELSIF TG_TABLE_NAME IN ('loops', 'messages', 'ride_intents', 'expected_fares') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.created_at := clock_timestamp();
    ELSE
      NEW.created_at := OLD.created_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.force_server_timestamp()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_force_server_timestamp ON public.expected_fares;
CREATE TRIGGER trg_force_server_timestamp
  BEFORE INSERT OR UPDATE ON public.expected_fares
  FOR EACH ROW EXECUTE FUNCTION public.force_server_timestamp();

-- Fare board: bound the result set (was every row ever posted, with names).
CREATE OR REPLACE FUNCTION public.get_expected_fares()
RETURNS TABLE (
  id uuid,
  user_id uuid,
  from_location text,
  to_location text,
  expected_fare numeric,
  vehicle_type text,
  created_at timestamptz,
  display_name text,
  avatar_url text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    f.id,
    CASE WHEN f.user_id = (SELECT auth.uid()) THEN f.user_id ELSE NULL::uuid END AS user_id,
    f.from_location,
    f.to_location,
    f.expected_fare,
    f.vehicle_type,
    f.created_at,
    p.display_name,
    p.avatar_url
  FROM public.expected_fares f
  LEFT JOIN public.profiles p ON p.id = f.user_id
  ORDER BY f.created_at DESC
  LIMIT 200;
$$;

REVOKE ALL ON FUNCTION public.get_expected_fares() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_expected_fares() TO authenticated;

-- 5. N4: avatars -- object cap, rename guard, erasure shapes ---------------------
-- UPDATE policy: USING may match by owner, but WITH CHECK must require the
-- NEW name to stay inside the caller's own prefix. Previously the
-- owner = auth.uid() branch in WITH CHECK let an owner rename their object
-- into another user's prefix shape.
DROP POLICY IF EXISTS "Users can update own avatars" ON storage.objects;
CREATE POLICY "Users can update own avatars" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (
      owner = auth.uid()
      OR name LIKE (auth.uid()::text || '-%')
      OR name LIKE ('avatars/' || auth.uid()::text || '-%')
      OR name LIKE (auth.uid()::text || '/%')
      OR name LIKE ('avatars/' || auth.uid()::text || '/%')
    )
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND (
      name LIKE (auth.uid()::text || '-%')
      OR name LIKE ('avatars/' || auth.uid()::text || '-%')
      OR name LIKE (auth.uid()::text || '/%')
      OR name LIKE ('avatars/' || auth.uid()::text || '/%')
    )
    AND lower(storage.extension(name)) IN ('jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'avif', 'jfif')
  );

-- Per-user object cap. The app uploads a fresh '<uid>-<ts>.<ext>' object per
-- avatar change and never deletes the old one, so the cap is generous (20);
-- it bounds 5MB-per-object storage spam, it is not a product limit. The
-- app should delete the previous avatar on replace.
CREATE OR REPLACE FUNCTION public.guard_avatar_object_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_uid_text text;
  v_count integer;
BEGIN
  IF NEW.bucket_id <> 'avatars' THEN
    RETURN NEW;
  END IF;

  -- Re-upload/upsert of the same object name is not a new object.
  IF EXISTS (
    SELECT 1 FROM storage.objects
    WHERE bucket_id = 'avatars' AND name = NEW.name
  ) THEN
    RETURN NEW;
  END IF;

  v_uid_text := lower(coalesce(
    substring(NEW.name from '^(?:avatars/)?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})[-/]'),
    NEW.owner::text
  ));

  -- Unattributable names can only come from service-role/admin paths (the
  -- INSERT policy requires the caller's uid prefix); do not block those.
  IF v_uid_text IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT count(*) INTO v_count
  FROM storage.objects
  WHERE bucket_id = 'avatars'
    AND (
      owner::text = v_uid_text
      OR name LIKE v_uid_text || '-%'
      OR name LIKE v_uid_text || '/%'
      OR name LIKE 'avatars/' || v_uid_text || '-%'
      OR name LIKE 'avatars/' || v_uid_text || '/%'
    );

  IF v_count >= 20 THEN
    RAISE EXCEPTION 'Too many avatar uploads for this account (max 20).';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_avatar_object_cap()
  FROM PUBLIC, anon, authenticated;

-- Guarded: storage.objects is a stub on plain-Postgres rebuilds and owned
-- by the storage admin role on Supabase. If trigger creation is not
-- permitted in some environment, log it instead of aborting N1-N3.
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    BEGIN
      EXECUTE 'DROP TRIGGER IF EXISTS trg_guard_avatar_object_cap ON storage.objects';
      EXECUTE 'CREATE TRIGGER trg_guard_avatar_object_cap
                 BEFORE INSERT ON storage.objects
                 FOR EACH ROW EXECUTE FUNCTION public.guard_avatar_object_cap()';
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE '20261116: could not create avatar object cap trigger on storage.objects (insufficient privilege); create it manually as the storage owner';
    END;
  END IF;
END $$;

-- Erasure: match every path shape the storage policies allow, plus owner.
-- (Still deletes storage.objects rows; removing the underlying object via
-- the Storage API remains an app/service-side duty, as before.)
CREATE OR REPLACE FUNCTION public.delete_user_avatars()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
BEGIN
  DELETE FROM storage.objects
  WHERE bucket_id = 'avatars'
    AND (
      owner = OLD.id
      OR name LIKE OLD.id::text || '/%'
      OR name LIKE OLD.id::text || '-%'
      OR name LIKE 'avatars/' || OLD.id::text || '/%'
      OR name LIKE 'avatars/' || OLD.id::text || '-%'
    );
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.tools_delete_user_assets(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user id required';
  END IF;

  DELETE FROM storage.objects
  WHERE bucket_id = 'avatars'
    AND (
      owner = p_user_id
      OR name LIKE p_user_id::text || '/%'
      OR name LIKE p_user_id::text || '-%'
      OR name LIKE 'avatars/' || p_user_id::text || '/%'
      OR name LIKE 'avatars/' || p_user_id::text || '-%'
    );

  UPDATE public.messages
  SET content = '[Message removed: account deleted]'
  WHERE user_id = p_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.tools_delete_user_assets(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.tools_delete_user_assets(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_avatars() TO service_role;
REVOKE EXECUTE ON FUNCTION public.delete_user_avatars() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
