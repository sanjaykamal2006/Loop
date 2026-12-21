-- ==============================================================================
-- Migration: 20261122_shared_driver_phone.sql
-- Shared trusted-driver directory: plate -> phone (owner decision).
--
-- The plate was only there to stop the same driver being listed twice; the
-- phone number students actually call is now the listing identity instead.
-- shared_trusted_drivers drops plate_number / plate_normalized (and their
-- constraint + unique index) and gains:
--   phone_number     text NOT NULL -- as entered, trimmed by the guard
--                      trigger to the canonical 10-digit form on insert
--   phone_normalized text GENERATED ALWAYS AS (...) STORED -- digits only
--                      with +91 / 0091 / trunk-0 prefixes stripped, so
--                      '+91 98765 43210', '09876543210' and '9876543210'
--                      are the same driver; UNIQUE, so dedupe holds even
--                      for direct table writes that bypass the RPC.
-- Format is enforced by a validated CHECK (not NOT VALID): the normalized
-- form must be a 10-digit Indian mobile (^[6-9][0-9]{9}$). Production's
-- shared_trusted_drivers table is empty (verified before this change) and
-- a fresh migration chain reaches this file with an empty table, so the
-- validated CHECK and SET NOT NULL apply cleanly; if rows ever existed,
-- this migration would fail loudly instead of inventing phone numbers for
-- plate-only listings.
--
-- The driver phone IS published to signed-in students (that is the point:
-- students call the driver). The add form carries one plain line: only add
-- drivers who agreed to share their number with students. The name
-- digit-run guard from 20261121 stays: the phone has its own field now, so
-- a second number smuggled into the name is still rejected.
--
-- RPC signatures change in meaning (p_plate_number -> p_phone_number;
-- directory rows carry phone_number/phone_normalized instead of plate
-- fields), so both functions are dropped and recreated; grants stay
-- least-privilege (authenticated EXECUTE only, PUBLIC/anon revoked). RLS
-- policies, vote/report tables, guard triggers and insert caps are
-- unchanged apart from the guard's plate trim becoming a phone trim.
-- add_shared_trusted_driver dedupes on the normalized phone: re-adding
-- the same number in any format returns the existing row with
-- created = false, does not consume the add cap, and preserves its votes.
--
-- Deploy order: this migration and the matching app must ship together.
-- The old app calls add_shared_trusted_driver(p_plate_number := ...) and
-- reads plate fields from get_shared_trusted_drivers(); after this
-- migration those calls fail (named-argument mismatch / missing fields),
-- and the new app fails the same way against the old schema. There is no
-- compatibility window in either direction; apply the migration and
-- deploy the app in the same release, migration first, accepting that
-- the shared directory (only) errors between the two steps.
--
-- Schema counts unchanged: 19 tables, 48 policies. Migrations 46 -> 47.
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application (ledger 46, through 20261121).
-- ==============================================================================

-- 1. Drop the plate-era RPCs (recreated with phone semantics in 4/5) -------
DROP FUNCTION IF EXISTS public.add_shared_trusted_driver(text, text, text);
DROP FUNCTION IF EXISTS public.get_shared_trusted_drivers();

-- 2. Retire the plate columns, constraint and unique index ------------------
DROP INDEX IF EXISTS public.shared_trusted_drivers_plate_normalized_key;
ALTER TABLE public.shared_trusted_drivers
  DROP CONSTRAINT IF EXISTS check_shared_drivers_plate_len;
ALTER TABLE public.shared_trusted_drivers
  DROP COLUMN IF EXISTS plate_normalized;
ALTER TABLE public.shared_trusted_drivers
  DROP COLUMN IF EXISTS plate_number;

-- 3. Phone columns: raw (trimmed by guard) + generated normalized identity --
ALTER TABLE public.shared_trusted_drivers
  ADD COLUMN IF NOT EXISTS phone_number text;
ALTER TABLE public.shared_trusted_drivers
  ADD COLUMN IF NOT EXISTS phone_normalized text GENERATED ALWAYS AS (
    CASE
      WHEN length(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g')) = 15
           AND regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') LIKE '00910%'
        THEN substring(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') FROM 6)
      WHEN length(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g')) = 14
           AND regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') LIKE '0091%'
        THEN substring(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') FROM 5)
      WHEN length(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g')) = 13
           AND regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') LIKE '910%'
        THEN substring(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') FROM 4)
      WHEN length(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g')) = 12
           AND regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') LIKE '91%'
        THEN substring(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') FROM 3)
      WHEN length(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g')) = 11
           AND regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') LIKE '0%'
        THEN substring(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g') FROM 2)
      ELSE regexp_replace(coalesce(phone_number, ''), '\D', '', 'g')
    END
  ) STORED;

-- Validated format CHECK on the normalized identity (empty table, see
-- header; deliberately not NOT VALID).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_shared_drivers_phone_format'
      AND conrelid = 'public.shared_trusted_drivers'::regclass
  ) THEN
    ALTER TABLE public.shared_trusted_drivers
      ADD CONSTRAINT check_shared_drivers_phone_format
      CHECK (phone_normalized ~ '^[6-9][0-9]{9}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'shared_trusted_drivers_phone_normalized_key'
      AND conrelid = 'public.shared_trusted_drivers'::regclass
  ) THEN
    ALTER TABLE public.shared_trusted_drivers
      ADD CONSTRAINT shared_trusted_drivers_phone_normalized_key
      UNIQUE (phone_normalized);
  END IF;
END $$;

ALTER TABLE public.shared_trusted_drivers
  ALTER COLUMN phone_number SET NOT NULL;

-- 4. Write guard: plate trim becomes phone canonicalisation -----------------
-- Same caps/timestamps/immutability as 20261121; only the drivers branch
-- changes. The stored phone_number is rewritten to the canonical 10-digit
-- form (same prefix rules as the generated column), so what students see
-- and dial is uniform however the number was typed. A malformed number is
-- left as-is here and rejected by check_shared_drivers_phone_format.
CREATE OR REPLACE FUNCTION public.guard_shared_driver_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  digits text;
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

-- 5. App contract: add-or-get a driver by normalized phone (dedupe) ---------
-- Returns the existing row (created = false) when the normalized phone is
-- already in the directory, without consuming the add cap; its votes are
-- untouched. A hidden (moderated) driver is returned as-is; the directory
-- RPC still excludes it and voting on it is rejected by policy.
CREATE FUNCTION public.add_shared_trusted_driver(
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
  existing_id uuid;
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

  SELECT d.id INTO existing_id
  FROM public.shared_trusted_drivers d
  WHERE d.phone_normalized = normalized;
  IF existing_id IS NOT NULL THEN
    RETURN QUERY SELECT existing_id, false;
    RETURN;
  END IF;

  BEGIN
    RETURN QUERY
    INSERT INTO public.shared_trusted_drivers
      (driver_name, vehicle_type, phone_number, added_by)
    VALUES (p_driver_name, p_vehicle_type, normalized, caller)
    RETURNING shared_trusted_drivers.id, true;
  EXCEPTION WHEN unique_violation THEN
    -- Lost a concurrent add of the same number; return the winner's row.
    RETURN QUERY
    SELECT d.id, false
    FROM public.shared_trusted_drivers d
    WHERE d.phone_normalized = normalized;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.add_shared_trusted_driver(text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_shared_trusted_driver(text, text, text)
  TO authenticated;

-- 6. App contract: directory with aggregates, rating hidden below 5 votes ---
-- phone_number is the canonical 10-digit form (phone_normalized), shown to
-- signed-in students so they can call the driver.
CREATE FUNCTION public.get_shared_trusted_drivers()
RETURNS TABLE (
  id uuid,
  driver_name text,
  vehicle_type text,
  phone_number text,
  phone_normalized text,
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
    d.phone_normalized,
    d.phone_normalized,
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
