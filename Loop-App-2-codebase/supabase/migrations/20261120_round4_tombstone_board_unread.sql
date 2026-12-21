-- ==============================================================================
-- Migration: 20261120_round4_tombstone_board_unread.sql
-- Round-4 residuals 2, 4, 5, 6 (from FIXES_ROUND3_SUMMARY.md). Independent
-- of 20261119: nothing here references objects from that migration, and it
-- applies cleanly directly after 20261118 (fresh chain + prod ledger 43).
--
--   2. Delete+recreate reset every daily cap and every loop ban, so phone
--      harvesting (bounded by the create/join caps) and ban evasion were
--      one account deletion away. Now a hashed-email tombstone carries the
--      still-active cap consumption and bans across deletion:
--        * BEFORE DELETE on profiles (the app deletion route deletes the
--          profile first, which cascade-deletes loop_bans) and BEFORE
--          DELETE on auth.users (direct admin deletion) both capture into
--          public.account_tombstones: sha256(lower(trim(email))) hex only,
--          the unexpired dbcap:* rate_limits consumption (join/create/
--          message/fare/intent), and the loop ids the user is banned from
--          on still-live rides. Nothing is stored when no cap or ban is
--          active, so an ordinary deletion leaves no tombstone at all.
--        * AFTER INSERT on profiles (the app creates the profile right
--          after signup; every capped write needs a profile row) restores
--          the caps under the new user id and re-inserts the bans for
--          rides still live, then deletes the tombstone (one-time use).
--          A brand-new email has no tombstone and signup is untouched;
--          the whitelist/email-domain trigger is not modified.
--        * Retention is bounded by the thing being carried: caps expire
--          with their 24h windows, bans with the ride, hard cap 62 days.
--          Expired tombstones are reaped opportunistically on capture /
--          restore (purge_old_data is deliberately not redefined here).
--        * Capture is fail-open: if writing the tombstone errors, account
--          deletion still proceeds (erasure must never be blocked by an
--          anti-abuse record). Restore is fail-closed only for an email
--          that actually has a tombstone; new users cannot hit it.
--      Privacy: hash only, no email/name/phone, RLS on with no policies
--      and no anon/authenticated grants (service-role/definer only).
--      Honest residuals: an unsalted sha256 of a patterned student email
--      is dictionary-reversible if the table itself leaks (bounded
--      retention + service-role-only access are the mitigations); a
--      different email, or changing email before deleting, still evades;
--      delay/mutual-consent phone reveal remains an open product
--      decision and is NOT implemented here.
--
--   4. Board in-place edit churn: updating an existing expected_fares /
--      ride_intents row now consumes the same daily quota as inserting
--      one (20/24h each, same append-only counters), when a content field
--      actually changes. No-op updates (same values, or only the
--      server-forced created_at) stay free, so legitimate retries and
--      system writes do not burn quota. Note expected_fares still has no
--      authenticated UPDATE policy, so fare edits are owner/service-only
--      today; the trigger bound applies regardless of write path.
--
--   5. Creator-delete mismatch: the UI disables a ride-want creator's
--      Delete once others joined, but undo_ride_intent had no such guard
--      (and a direct table DELETE bypassed the RPC entirely). The guard
--      now lives in undo_ride_intent AND in a BEFORE DELETE trigger, and
--      the equivalent UPDATE evasions (moving the row to another
--      destination/date, or expiring it in place) are rejected in
--      guard_ride_intent_bounds. Creator = earliest unexpired row in the
--      destination+date group, matching get_ride_intent_board. Joiners
--      can always undo their own spot; solo creators can always delete;
--      service-role/purge/account-deletion cascades are exempt (caller
--      is not the row owner, or the profile is already gone). A per-group
--      advisory lock serializes creator-delete against a concurrent join.
--
--   6. Unread last_read_at was a client clock. mark_chat_read(loop_id)
--      is a SECURITY DEFINER, caller-only RPC that stamps
--      clock_timestamp() server-side (monotonic via GREATEST) for a loop
--      the caller created or joined. Direct client writes to
--      chat_read_state are revoked (SELECT-own policy kept for
--      get_unread_loop_ids, which is SECURITY INVOKER), so the client
--      clock can no longer write the column at all.
--
-- Schema count changes: public tables 15 -> 16 (+account_tombstones, RLS
-- on, no policies); policies 39 -> 39 (chat_read_state owner-all replaced
-- by select-own). All statements idempotent / guarded for plain-Postgres
-- CI rebuilds and production application after 20261118.
-- ==============================================================================

-- ---------------------------------------------------------------------------
-- 2a. Tombstone table: service-role/definer only, hash only, bounded life.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_tombstones (
  email_hash text PRIMARY KEY
    CONSTRAINT check_account_tombstones_email_hash
    CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  -- { "<kind>": {"count": n, "reset_at": iso}, ... } for dbcap kinds.
  caps jsonb NOT NULL DEFAULT '{}'::jsonb,
  banned_loop_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_account_tombstones_expires_at
  ON public.account_tombstones (expires_at);

ALTER TABLE public.account_tombstones ENABLE ROW LEVEL SECURITY;
-- No policies on purpose. Default privileges (20260901) grant table
-- access to authenticated on creation, so revoke explicitly.
REVOKE ALL ON TABLE public.account_tombstones FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.account_tombstones TO service_role;

-- sha256(lower(trim(email))) hex; NULL for missing/malformed email.
CREATE OR REPLACE FUNCTION public.account_email_hash(p_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_email IS NULL OR lower(trim(p_email)) NOT LIKE '%@%' THEN NULL
    ELSE encode(sha256(convert_to(lower(trim(p_email)), 'UTF8')), 'hex')
  END
$$;

REVOKE EXECUTE ON FUNCTION public.account_email_hash(text)
  FROM PUBLIC, anon, authenticated;

-- Capture active cap consumption + live-ride bans for a deleting account.
-- Internal only; the delete triggers below call it fail-open.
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
      AND split_part(key, ':', 2) IN ('join', 'create', 'message', 'fare', 'intent')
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

  SELECT greatest(
           (SELECT max((value ->> 'reset_at')::timestamptz)
            FROM jsonb_each(v_caps)),
           v_ban_expires)
  INTO v_expires;

  -- Nothing active to carry: leave no record of the deletion at all.
  IF v_expires IS NULL OR v_expires <= now() THEN
    RETURN;
  END IF;

  -- Bounded retention: never past the longest ride lifetime.
  v_expires := least(v_expires, now() + interval '62 days');

  INSERT INTO public.account_tombstones
    (email_hash, caps, banned_loop_ids, expires_at)
  VALUES (v_hash, v_caps, v_bans, v_expires)
  ON CONFLICT (email_hash) DO UPDATE SET
    -- Merge per kind taking the larger count and later reset (the safe,
    -- slightly over-restoring direction); union the banned loops.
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
    expires_at = greatest(public.account_tombstones.expires_at,
                          EXCLUDED.expires_at);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.capture_account_tombstone(uuid, text)
  FROM PUBLIC, anon, authenticated;

-- The app deletion route deletes the profile before the auth user, and
-- the profile delete cascade-deletes loop_bans, so capture must happen
-- here as well as on auth.users deletion. Fail-open: erasure wins.
CREATE OR REPLACE FUNCTION public.capture_tombstone_on_profile_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text;
BEGIN
  BEGIN
    SELECT email INTO v_email FROM auth.users WHERE id = OLD.id;
    PERFORM public.capture_account_tombstone(OLD.id, v_email);
  EXCEPTION WHEN OTHERS THEN
    NULL; -- never block account deletion on the anti-abuse record
  END;
  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.capture_tombstone_on_profile_delete()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_capture_tombstone_on_profile_delete
  ON public.profiles;
CREATE TRIGGER trg_capture_tombstone_on_profile_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.capture_tombstone_on_profile_delete();

CREATE OR REPLACE FUNCTION public.capture_tombstone_on_auth_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    PERFORM public.capture_account_tombstone(OLD.id, OLD.email);
  EXCEPTION WHEN OTHERS THEN
    NULL; -- never block account deletion on the anti-abuse record
  END;
  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.capture_tombstone_on_auth_delete()
  FROM PUBLIC, anon, authenticated;

-- Guarded like the email-domain trigger (20261117): fresh chain creates
-- the auth stub in 20260901, production has the real auth.users.
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'auth' AND table_name = 'users'
         AND column_name = 'email'
     ) THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_capture_tombstone_on_auth_delete
               ON auth.users';
    EXECUTE 'CREATE TRIGGER trg_capture_tombstone_on_auth_delete
               BEFORE DELETE ON auth.users
               FOR EACH ROW
               EXECUTE FUNCTION public.capture_tombstone_on_auth_delete()';
  END IF;
END $$;

-- Restore on profile creation: caps under the new id, bans on rides still
-- live, then the tombstone is consumed. No tombstone = untouched signup.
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
  WHERE kind IN ('join', 'create', 'message', 'fare', 'intent')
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

  DELETE FROM public.account_tombstones WHERE email_hash = v_hash;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restore_tombstone_on_profile_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_restore_tombstone_on_profile_insert
  ON public.profiles;
CREATE TRIGGER trg_restore_tombstone_on_profile_insert
  AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.restore_tombstone_on_profile_insert();

-- ---------------------------------------------------------------------------
-- 5a. Creator-delete guard helper (board definition of creator).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ride_intent_creator_delete_blocked(
  p_user_id uuid,
  p_destination_key text,
  p_depart_date date
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.ride_intents mine
    WHERE mine.user_id = p_user_id
      AND mine.destination_key = p_destination_key
      AND mine.depart_date = p_depart_date
      AND mine.expires_at > now()
      -- The board (and its Delete button) only shows today-or-later
      -- groups; a past-date row is cleanup, not a plan others rely on.
      AND mine.depart_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date
      AND mine.id = (
        SELECT r.id
        FROM public.ride_intents r
        WHERE r.destination_key = p_destination_key
          AND r.depart_date = p_depart_date
          AND r.expires_at > now()
        ORDER BY r.created_at ASC, r.id ASC
        LIMIT 1
      )
      AND EXISTS (
        SELECT 1
        FROM public.ride_intents other
        WHERE other.destination_key = p_destination_key
          AND other.depart_date = p_depart_date
          AND other.expires_at > now()
          AND other.user_id <> p_user_id
      )
  )
$$;

REVOKE EXECUTE ON FUNCTION
  public.ride_intent_creator_delete_blocked(uuid, text, date)
  FROM PUBLIC, anon, authenticated;

-- Direct table DELETE must not bypass the RPC guard. Exempt: anyone but
-- the owner deleting (service role, purge), and account-deletion cascade
-- (profile row already gone when the cascade reaches ride_intents).
CREATE OR REPLACE FUNCTION public.guard_ride_intent_creator_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (SELECT auth.uid()) IS DISTINCT FROM OLD.user_id THEN
    RETURN OLD;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.user_id) THEN
    RETURN OLD;
  END IF;

  -- Serialize against a concurrent join of the same group.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'ride-intent-group:' || OLD.destination_key || ':' || OLD.depart_date::text,
    0));

  IF public.ride_intent_creator_delete_blocked(
       OLD.user_id, OLD.destination_key, OLD.depart_date) THEN
    RAISE EXCEPTION 'Others have joined this ride plan, so it can''t be deleted.';
  END IF;
  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_ride_intent_creator_delete()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_ride_intent_creator_delete
  ON public.ride_intents;
CREATE TRIGGER trg_guard_ride_intent_creator_delete
  BEFORE DELETE ON public.ride_intents
  FOR EACH ROW EXECUTE FUNCTION public.guard_ride_intent_creator_delete();

-- undo_ride_intent with the creator guard the UI already assumes.
CREATE OR REPLACE FUNCTION public.undo_ride_intent(
  p_destination_key text,
  p_depart_date date
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid;
  v_clean text;
  v_deleted integer;
BEGIN
  v_caller_id := public.current_caller_id();

  IF v_caller_id = '00000000-0000-0000-0000-000000000000'::uuid THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_clean := lower(trim(coalesce(p_destination_key, '')));
  IF v_clean = '' OR p_depart_date IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'ride-intent-group:' || v_clean || ':' || p_depart_date::text, 0));

  IF public.ride_intent_creator_delete_blocked(
       v_caller_id, v_clean, p_depart_date) THEN
    RAISE EXCEPTION 'Others have joined this ride plan, so it can''t be deleted.';
  END IF;

  DELETE FROM public.ride_intents
  WHERE user_id = v_caller_id
    AND destination_key = v_clean
    AND depart_date = p_depart_date;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN coalesce(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.undo_ride_intent(text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.undo_ride_intent(text, date) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4a + 5b. ride_intents bounds: edit quota + creator-leave-via-update guard.
-- Body otherwise unchanged from 20261118.
-- ---------------------------------------------------------------------------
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
  content_changed boolean := false;
  caller_is_owner boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    date_changed := NEW.depart_date IS DISTINCT FROM OLD.depart_date;
    newly_active := NEW.user_id IS DISTINCT FROM OLD.user_id
      OR OLD.expires_at <= now();
    content_changed := NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.destination_key IS DISTINCT FROM OLD.destination_key
      OR NEW.depart_date IS DISTINCT FROM OLD.depart_date
      OR NEW.depart_time IS DISTINCT FROM OLD.depart_time
      OR NEW.note IS DISTINCT FROM OLD.note
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at;
  END IF;

  caller_is_owner := (SELECT auth.uid()) IS NOT DISTINCT FROM NEW.user_id
    OR (TG_OP = 'UPDATE'
        AND (SELECT auth.uid()) IS NOT DISTINCT FROM OLD.user_id);

  -- Serialize self-service joins/edits against creator-delete of the
  -- same group(s). Old and new group keys are locked in sorted order so
  -- two rows swapping groups cannot deadlock. Service/owner writes
  -- (purge, seeds, migrations) skip the lock.
  IF caller_is_owner THEN
    IF TG_OP = 'UPDATE'
       AND (NEW.destination_key, NEW.depart_date)
           IS DISTINCT FROM (OLD.destination_key, OLD.depart_date) THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'ride-intent-group:' || least(
          OLD.destination_key || ':' || OLD.depart_date::text,
          NEW.destination_key || ':' || NEW.depart_date::text), 0));
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'ride-intent-group:' || greatest(
          OLD.destination_key || ':' || OLD.depart_date::text,
          NEW.destination_key || ':' || NEW.depart_date::text), 0));
    ELSE
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'ride-intent-group:' || NEW.destination_key || ':'
          || NEW.depart_date::text, 0));
    END IF;
  END IF;

  -- Creator leaving via UPDATE (move group, or expire in place) is the
  -- same act as the blocked Delete; note/time edits stay allowed.
  IF TG_OP = 'UPDATE'
     AND (SELECT auth.uid()) IS NOT DISTINCT FROM OLD.user_id
     AND OLD.expires_at > now()
     AND ((NEW.destination_key, NEW.depart_date)
            IS DISTINCT FROM (OLD.destination_key, OLD.depart_date)
          OR NEW.expires_at <= now())
     AND public.ride_intent_creator_delete_blocked(
           OLD.user_id, OLD.destination_key, OLD.depart_date) THEN
    RAISE EXCEPTION 'Others have joined this ride plan, so it can''t be deleted.';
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

  -- Append-only: deleting a ride want never refunds the daily post
  -- quota, and editing one in place consumes quota like a new post.
  -- No-op updates are free.
  IF (TG_OP = 'INSERT' OR content_changed)
     AND NOT public.consume_db_rate_limit('intent', NEW.user_id, 20, 86400000) THEN
    RAISE EXCEPTION 'Too many ride wants posted in the last 24 hours (edits count too). Please try again later.';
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

-- ---------------------------------------------------------------------------
-- 4b. expected_fares: content edits consume the daily quota like inserts.
-- Body otherwise unchanged from 20261118; trigger now fires on any UPDATE
-- (was UPDATE OF user_id) and the row cap is only re-checked when the row
-- is new or changes owner, so editing at the row cap still works.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_expected_fares_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_count integer;
  content_changed boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    content_changed := NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.from_location IS DISTINCT FROM OLD.from_location
      OR NEW.to_location IS DISTINCT FROM OLD.to_location
      OR NEW.expected_fare IS DISTINCT FROM OLD.expected_fare
      OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.user_id::text, 0)
  );

  -- Row cap first so hitting it does not burn daily quota.
  IF TG_OP = 'INSERT'
     OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    SELECT count(*) INTO existing_count
    FROM public.expected_fares
    WHERE user_id = NEW.user_id
      AND id <> NEW.id;

    IF existing_count >= 20 THEN
      RAISE EXCEPTION 'Too many expected-fare entries (max 20). Delete an old one first.';
    END IF;
  END IF;

  -- Append-only: deleting a fare never refunds the daily post quota,
  -- and editing one in place consumes quota like a new post. No-op
  -- updates are free.
  IF (TG_OP = 'INSERT' OR content_changed)
     AND NOT public.consume_db_rate_limit('fare', NEW.user_id, 20, 86400000) THEN
    RAISE EXCEPTION 'Too many expected-fare entries posted in the last 24 hours (edits count too). Please try again later.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_expected_fares_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_expected_fares_cap ON public.expected_fares;
CREATE TRIGGER trg_expected_fares_cap
  BEFORE INSERT OR UPDATE ON public.expected_fares
  FOR EACH ROW EXECUTE FUNCTION public.enforce_expected_fares_cap();

-- ---------------------------------------------------------------------------
-- 6. Server-timestamp mark-read; client clock can no longer write.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_chat_read(p_loop_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid := public.current_caller_id();
  v_result timestamptz;
BEGIN
  IF v_caller_id = '00000000-0000-0000-0000-000000000000'::uuid THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- Caller-only, and only for a ride the caller created or joined.
  -- Anything else is a silent no-op (NULL), never another user's row.
  IF p_loop_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_caller_id)
     OR NOT EXISTS (
       SELECT 1 FROM public.loops l
       WHERE l.id = p_loop_id
         AND (l.creator_id = v_caller_id
              OR EXISTS (SELECT 1 FROM public.loop_members lm
                         WHERE lm.loop_id = l.id
                           AND lm.user_id = v_caller_id))
     ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.chat_read_state (user_id, loop_id, last_read_at)
  VALUES (v_caller_id, p_loop_id, clock_timestamp())
  ON CONFLICT (user_id, loop_id) DO UPDATE
    SET last_read_at = greatest(public.chat_read_state.last_read_at,
                                EXCLUDED.last_read_at)
  RETURNING last_read_at INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_chat_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_chat_read(uuid) TO authenticated;

-- Direct writes are revoked so last_read_at is server-stamped only;
-- SELECT-own stays for the SECURITY INVOKER get_unread_loop_ids().
DROP POLICY IF EXISTS chat_read_state_owner_all ON public.chat_read_state;
DROP POLICY IF EXISTS chat_read_state_select_own ON public.chat_read_state;
CREATE POLICY chat_read_state_select_own ON public.chat_read_state
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

REVOKE ALL ON TABLE public.chat_read_state FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.chat_read_state
  FROM authenticated;
GRANT SELECT ON TABLE public.chat_read_state TO authenticated;

NOTIFY pgrst, 'reload schema';
