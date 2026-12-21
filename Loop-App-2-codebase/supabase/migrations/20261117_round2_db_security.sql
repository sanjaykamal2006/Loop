-- ==============================================================================
-- Migration: 20261117_round2_db_security.sql
-- Round-2 DB/security majors M1-M5 + cheap minors (independent review):
--
--   M1  Join/create/message caps were delete-resettable (they counted rows
--       that still exist: leave+rejoin harvested host phones forever).
--       They now consume from the existing public.rate_limits table via
--       public.check_rate_limit() inside the BEFORE INSERT triggers, so
--       deleting the joined/created/message row never refunds quota.
--       The upsert in check_rate_limit is atomic on the key PK, and a
--       per-user advisory xact lock serializes same-user cap checks.
--       Semantics change, deliberate: fixed window anchored at the first
--       action in the window (was rolling), so a burst straddling a
--       window boundary can reach 2x the cap before locking; the daily
--       average is unchanged. A statement that fails later (RLS, another
--       trigger, PK conflict) rolls the consume back with it, so only
--       successful inserts count -- except a duplicate non-creator join
--       attempt (ON CONFLICT DO NOTHING) still consumes: attempts count.
--       Creator self-join (auto-add on loop creation + the app's duplicate
--       insert) is exempt: it harvests nobody's phone and previously
--       double-counted against the host. Existing in-window rows are
--       seeded into rate_limits below so the caps do not reset on deploy
--       (rows already deleted before this migration cannot be recovered;
--       that one-time undercount is unavoidable).
--   M2  Rolling renewal: host PATCHed departure/expires +60d forever.
--       loops.expires_at and departure_time are now CHECK-capped at
--       created_at + 62 days (created_at is server-forced on insert and
--       immutable on update since 20261114; legacy NULL/future values are
--       sanitized and the column becomes NOT NULL), and
--       ride_intents.depart_date at created date + 60 (NOT VALID: legacy
--       rows are not re-checked -- clamping them could collide on the
--       (user, destination, date) unique key -- but every new write,
--       including any update of a legacy row, is enforced).
--       This also caps legitimate rescheduling: a ride can be moved
--       around inside its first 62 days, never beyond. Create a new
--       ride after that.
--   M3  Remaining unbounded direct-write fields get length/range CHECKs
--       (NOT VALID where legacy rows could violate; safe values are
--       sanitized first), trusted_vehicles gets a 20/user row cap, and
--       every per-user count-cap trigger (join/create/message/
--       ride_intents/expected_fares/push/avatar/emergency/trusted, plus
--       the active-loops quota) takes a per-user advisory xact lock so
--       concurrent inserts cannot race past the count.
--   M4  Email-change Sybil: the auth.users domain trigger was INSERT-only,
--       so changing email to an external address bypassed it. It now
--       fires BEFORE INSERT OR UPDATE OF email with the same rules
--       (unchanged-email writes are passed through so legacy accounts are
--       not trapped by unrelated auth updates). is_student_verified was
--       claimable with ANY .edu/.ac.in address; app logic
--       (src/lib/authConfig.ts) only ever derives it from the two VIT-AP
--       domains (plus the external whitelist, which the DB already
--       refused), so the DB check is tightened to exactly those two
--       domains and existing non-VIT-AP claims are cleared.
--   M5  Zombie joins / cancelled chat / kicked-member rejoin:
--       members_insert + the capacity trigger now require a live status
--       AND expires_at > now() (creator auto-join exempt, so seeding an
--       already-expired ride still enrols its host). messages INSERT
--       (policy + trigger) requires the loop to be live and unexpired;
--       history SELECT for members is unchanged until purge, so a
--       cancelled ride's chat stays readable but read-only -- decision:
--       coordination history is evidence, new messages in a dead ride
--       are only a harassment channel. Host-initiated member removal
--       auto-bans via a DELETE trigger on loop_members (auth.uid() is
--       the creator and the removed user is not); self-leave, purge and
--       account-deletion deletes (no creator auth.uid()) never ban.
--       Bans live in the new public.loop_bans table, are checked in
--       members_insert (via a definer helper, since the banned user
--       cannot see the ban row under RLS) and in the capacity trigger,
--       and the creator can view/add/remove bans directly (unban path;
--       no app UI yet, and none is needed for the remove flow -- the
--       app's existing member DELETE now bans automatically).
--   Minors: get_expected_fares always includes the caller's own rows
--       (previously buried beyond LIMIT 200); the ride-intent board
--       excludes past depart_dates (Asia/Kolkata date, the campus TZ);
--       participants_limit cannot be lowered below the current roster;
--       direct hard-DELETE of loops is revoked for clients (the app
--       soft-cancels via delete_loop(); purge/service paths unaffected).
--
-- Schema count changes: public tables 14 -> 15 (+loop_bans);
-- public RLS policies 37 -> 39 (+3 loop_bans, -1 loops_delete).
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application.
-- ==============================================================================

-- 1. M5: loop_bans table -------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.loop_bans (
  loop_id uuid NOT NULL REFERENCES public.loops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  banned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz DEFAULT now(),
  PRIMARY KEY (loop_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_loop_bans_user_id
  ON public.loop_bans (user_id);
CREATE INDEX IF NOT EXISTS idx_loop_bans_banned_by
  ON public.loop_bans (banned_by);

ALTER TABLE public.loop_bans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.loop_bans FROM PUBLIC, anon;
REVOKE UPDATE ON TABLE public.loop_bans FROM authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.loop_bans TO authenticated;
GRANT ALL ON TABLE public.loop_bans TO service_role;

-- Creator-managed: the host can see, add and lift bans on their own ride.
-- The banned user gets no visibility (and needs none: the join is simply
-- rejected). No UPDATE policy: a ban row is immutable, lift = delete.
DROP POLICY IF EXISTS "loop_bans_select" ON public.loop_bans;
CREATE POLICY "loop_bans_select" ON public.loop_bans
  FOR SELECT TO authenticated
  USING (public.is_loop_creator(loop_id));

DROP POLICY IF EXISTS "loop_bans_insert" ON public.loop_bans;
CREATE POLICY "loop_bans_insert" ON public.loop_bans
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_loop_creator(loop_id)
    AND user_id <> (SELECT auth.uid())
  );

DROP POLICY IF EXISTS "loop_bans_delete" ON public.loop_bans;
CREATE POLICY "loop_bans_delete" ON public.loop_bans
  FOR DELETE TO authenticated
  USING (public.is_loop_creator(loop_id));

-- Ban check for members_insert: definer helper because the banned caller
-- cannot SELECT the ban row under the policies above.
CREATE OR REPLACE FUNCTION public.is_banned_from_loop(p_loop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.loop_bans
    WHERE loop_id = p_loop_id AND user_id = (SELECT auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION public.is_banned_from_loop(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_banned_from_loop(uuid) TO authenticated;

-- 2. M1: append-only caps via rate_limits ---------------------------------------
-- Internal consume helper: advisory lock (one per user across all caps, so
-- cross-cap lock ordering can never deadlock) + atomic check_rate_limit
-- upsert. Returns false when the cap is exhausted. NULL user (system rows
-- only; client policies require auth.uid() = owner) is not capped.
CREATE OR REPLACE FUNCTION public.consume_db_rate_limit(
  p_kind text,
  p_user_id uuid,
  p_max integer,
  p_window_ms integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allowed boolean;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN true;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || p_user_id::text, 0)
  );

  SELECT allowed INTO v_allowed
  FROM public.check_rate_limit(
    'dbcap:' || p_kind || ':' || p_user_id::text, p_max, p_window_ms
  );

  RETURN coalesce(v_allowed, false);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_db_rate_limit(text, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated;

-- Seed current in-window usage so deploy does not reset the caps.
INSERT INTO public.rate_limits (key, count, reset_at)
SELECT 'dbcap:join:' || lm.user_id::text,
       count(*)::integer,
       min(lm.joined_at) + interval '24 hours'
FROM public.loop_members lm
JOIN public.loops l ON l.id = lm.loop_id
WHERE lm.joined_at > now() - interval '24 hours'
  AND lm.user_id IS DISTINCT FROM l.creator_id
GROUP BY lm.user_id
ON CONFLICT (key) DO UPDATE
  SET count = GREATEST(public.rate_limits.count, EXCLUDED.count),
      reset_at = GREATEST(public.rate_limits.reset_at, EXCLUDED.reset_at);

INSERT INTO public.rate_limits (key, count, reset_at)
SELECT 'dbcap:create:' || creator_id::text,
       count(*)::integer,
       min(created_at) + interval '24 hours'
FROM public.loops
WHERE creator_id IS NOT NULL
  AND created_at > now() - interval '24 hours'
GROUP BY creator_id
ON CONFLICT (key) DO UPDATE
  SET count = GREATEST(public.rate_limits.count, EXCLUDED.count),
      reset_at = GREATEST(public.rate_limits.reset_at, EXCLUDED.reset_at);

INSERT INTO public.rate_limits (key, count, reset_at)
SELECT 'dbcap:message:' || user_id::text,
       count(*)::integer,
       min(created_at) + interval '60 seconds'
FROM public.messages
WHERE user_id IS NOT NULL
  AND created_at > now() - interval '60 seconds'
GROUP BY user_id
ON CONFLICT (key) DO UPDATE
  SET count = GREATEST(public.rate_limits.count, EXCLUDED.count),
      reset_at = GREATEST(public.rate_limits.reset_at, EXCLUDED.reset_at);

-- Join cap: 8 joins / 24 h, deletes do not refund. Creator exempt.
CREATE OR REPLACE FUNCTION public.enforce_join_rate_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_creator uuid;
BEGIN
  SELECT creator_id INTO v_creator
  FROM public.loops
  WHERE id = NEW.loop_id;

  IF v_creator IS NOT NULL AND v_creator = NEW.user_id THEN
    RETURN NEW;
  END IF;

  IF NOT public.consume_db_rate_limit('join', NEW.user_id, 8, 86400000) THEN
    RAISE EXCEPTION 'Too many rides joined in the last 24 hours. Please try again later.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_join_rate_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_join_rate_cap ON public.loop_members;
CREATE TRIGGER trg_join_rate_cap
  BEFORE INSERT ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_join_rate_cap();

-- Create cap: 6 loops / 24 h, hard-deleting a loop does not refund.
CREATE OR REPLACE FUNCTION public.enforce_loop_rate_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.consume_db_rate_limit('create', NEW.creator_id, 6, 86400000) THEN
    RAISE EXCEPTION 'Too many rides created in the last 24 hours. Please try again later.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_loop_rate_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_loop_rate_cap ON public.loops;
CREATE TRIGGER trg_loop_rate_cap
  BEFORE INSERT ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.enforce_loop_rate_cap();

-- Message cap: 30 / minute, deleting messages does not refund.
CREATE OR REPLACE FUNCTION public.enforce_message_rate_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.consume_db_rate_limit('message', NEW.user_id, 30, 60000) THEN
    RAISE EXCEPTION 'Sending too fast — take a breath and try again shortly.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_message_rate_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_message_rate_cap ON public.messages;
CREATE TRIGGER trg_message_rate_cap
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.enforce_message_rate_cap();

-- 3. M5: zombie joins, bans, cancelled chat, hard-delete block -----------------
-- Capacity trigger also becomes the join guard (it already row-locks the
-- loop, and fires before the join rate cap alphabetically, so a rejected
-- zombie/banned join never consumes quota). Creator exempt from the
-- status/expiry/ban checks so auto-enrolment on creation always works.
CREATE OR REPLACE FUNCTION public.check_loop_capacity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit int;
  v_status text;
  v_expires timestamptz;
  v_creator uuid;
  v_count int;
BEGIN
  SELECT participants_limit, status, expires_at, creator_id
  INTO v_limit, v_status, v_expires, v_creator
  FROM public.loops
  WHERE id = NEW.loop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride loop not found';
  END IF;

  IF v_creator IS NULL OR NEW.user_id <> v_creator THEN
    IF v_status NOT IN ('open', 'started', 'active', 'in_progress') THEN
      RAISE EXCEPTION 'Cannot join a ride that has ended or is closed';
    END IF;

    IF v_expires <= now() THEN
      RAISE EXCEPTION 'Cannot join a ride that has already expired';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.loop_bans
      WHERE loop_id = NEW.loop_id AND user_id = NEW.user_id
    ) THEN
      RAISE EXCEPTION 'You were removed from this ride by the host and cannot rejoin it.';
    END IF;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.loop_members
  WHERE loop_id = NEW.loop_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'This loop is already full';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_loop_capacity()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_check_loop_capacity ON public.loop_members;
CREATE TRIGGER trg_check_loop_capacity
  BEFORE INSERT ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.check_loop_capacity();

-- Auto-ban on host-initiated removal. auth.uid() distinguishes the cases:
-- host removing a member (caller = creator, removed <> creator) bans;
-- self-leave (caller = removed), purge/cron and account deletion
-- (caller NULL/service) do not. No app change needed: the existing
-- removeMember DELETE now bans, and rejoin is rejected above.
CREATE OR REPLACE FUNCTION public.auto_ban_removed_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
  v_creator uuid;
BEGIN
  IF v_caller IS NULL
     OR v_caller = '00000000-0000-0000-0000-000000000000'::uuid
     OR v_caller = OLD.user_id THEN
    RETURN OLD;
  END IF;

  SELECT creator_id INTO v_creator
  FROM public.loops
  WHERE id = OLD.loop_id;

  IF v_creator IS NOT NULL AND v_caller = v_creator THEN
    INSERT INTO public.loop_bans (loop_id, user_id, banned_by)
    VALUES (OLD.loop_id, OLD.user_id, v_caller)
    ON CONFLICT (loop_id, user_id) DO NOTHING;
  END IF;

  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.auto_ban_removed_member()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_auto_ban_removed_member ON public.loop_members;
CREATE TRIGGER trg_auto_ban_removed_member
  AFTER DELETE ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.auto_ban_removed_member();

-- members_insert: live + unexpired + not banned (female-only rule kept).
DROP POLICY IF EXISTS "members_insert" ON public.loop_members;
CREATE POLICY "members_insert" ON public.loop_members
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT public.is_banned_from_loop(loop_id)
    AND EXISTS (
      SELECT 1 FROM public.loops
      WHERE loops.id = loop_members.loop_id
        AND loops.status IN ('open', 'started', 'active', 'in_progress')
        AND loops.expires_at > now()
        AND (
          loops.is_female_only IS NOT TRUE
          OR loops.creator_id = (SELECT auth.uid())
          OR EXISTS (
            SELECT 1 FROM public.profiles
            WHERE profiles.id = (SELECT auth.uid())
              AND profiles.gender = 'female'
          )
        )
    )
  );

-- messages_insert: member/creator of a LIVE, unexpired loop only.
-- messages_select is deliberately unchanged (history readable to members
-- until purge; see header).
DROP POLICY IF EXISTS "messages_insert" ON public.messages;
CREATE POLICY "messages_insert" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND EXISTS (
      SELECT 1 FROM public.loops
      WHERE loops.id = messages.loop_id
        AND loops.status IN ('open', 'started', 'active', 'in_progress')
        AND loops.expires_at > now()
        AND (
          loops.creator_id = (SELECT auth.uid())
          OR EXISTS (
            SELECT 1 FROM public.loop_members
            WHERE loop_members.loop_id = messages.loop_id
              AND loop_members.user_id = (SELECT auth.uid())
          )
        )
    )
  );

-- Trigger twin of the policy live-check, so owner/service inserts cannot
-- post into a dead ride either. Membership stays policy-enforced (system
-- seeds legitimately insert as non-members). Fires before the message
-- rate cap alphabetically, so rejected posts never consume quota.
CREATE OR REPLACE FUNCTION public.guard_message_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.loops
    WHERE id = NEW.loop_id
      AND status IN ('open', 'started', 'active', 'in_progress')
      AND expires_at > now()
  ) THEN
    RAISE EXCEPTION 'This ride has ended or been cancelled. Chat is read-only now.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_message_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_message_insert ON public.messages;
CREATE TRIGGER trg_guard_message_insert
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.guard_message_insert();

-- Host hard-DELETE: the app soft-cancels (delete_loop RPC, with a direct
-- UPDATE fallback -- no .delete() on loops anywhere in src). Revoking
-- direct DELETE stops a host wiping roster/chat history out from under
-- members; purge_old_data (definer) and service_role are unaffected.
DROP POLICY IF EXISTS "loops_delete" ON public.loops;
REVOKE DELETE ON TABLE public.loops FROM PUBLIC, anon, authenticated;

-- 4. M2 + M3 (loops): rolling-renewal cap and text bounds -----------------------
-- Sanitize with the validating triggers disabled (quota re-validates
-- limit/fare, force-timestamp makes created_at immutable, lifecycle
-- re-checks the horizon), exactly as 20261116 did for its sanitize.
ALTER TABLE public.loops DISABLE TRIGGER trg_check_active_loops_quota;
ALTER TABLE public.loops DISABLE TRIGGER trg_force_server_timestamp;
ALTER TABLE public.loops DISABLE TRIGGER trg_guard_loops_lifecycle;

-- created_at: backfill NULLs from the schedule, clamp forged futures.
UPDATE public.loops
SET created_at = LEAST(
      coalesce(created_at, departure_time, expires_at - interval '5 hours'),
      now()
    )
WHERE created_at IS NULL OR created_at > now();

-- Clamp expiry to the 62-day lifetime (and the 20261116 now()+62d horizon
-- so a legacy row stops being live within the horizon either way).
UPDATE public.loops
SET expires_at = LEAST(expires_at,
                       created_at + interval '62 days',
                       now() + interval '62 days')
WHERE expires_at > created_at + interval '62 days'
   OR expires_at > now() + interval '62 days';

-- Departure beyond the lifetime is meaningless once expiry is capped;
-- restore the app invariant (departure = expires - 5h) for those rows.
UPDATE public.loops
SET departure_time = expires_at - interval '5 hours'
WHERE departure_time > created_at + interval '62 days';

-- Text bounds (UI: free-text locations, purpose is only 'return'/NULL,
-- category/gender_preference/vehicle_type/start_time_type are short
-- labels). Truncate legacy overflow in place.
UPDATE public.loops
SET destination = left(destination, 120),
    start_point = left(start_point, 120),
    purpose = left(purpose, 64),
    category = left(category, 64),
    gender_preference = left(gender_preference, 32),
    vehicle_type = left(vehicle_type, 32),
    start_time_type = left(start_time_type, 32)
WHERE length(destination) > 120
   OR length(coalesce(start_point, '')) > 120
   OR length(coalesce(purpose, '')) > 64
   OR length(coalesce(category, '')) > 64
   OR length(gender_preference) > 32
   OR length(coalesce(vehicle_type, '')) > 32
   OR length(coalesce(start_time_type, '')) > 32;

ALTER TABLE public.loops ENABLE TRIGGER trg_check_active_loops_quota;
ALTER TABLE public.loops ENABLE TRIGGER trg_force_server_timestamp;
ALTER TABLE public.loops ENABLE TRIGGER trg_guard_loops_lifecycle;

ALTER TABLE public.loops ALTER COLUMN created_at SET NOT NULL;

DO $$
BEGIN
  -- M2 lifetime caps: sanitized above, so these can be VALID. Together
  -- with server-forced immutable created_at they make rolling renewal
  -- impossible: no PATCH sequence extends a ride past created_at + 62d.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_expires_within_62d'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_expires_within_62d CHECK (
        expires_at <= created_at + interval '62 days'
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_departure_within_62d'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_departure_within_62d CHECK (
        departure_time <= created_at + interval '62 days'
      );
  END IF;

  -- M3 text lengths: NOT VALID (a legacy blank destination, for example,
  -- must not abort the migration; every new write is still enforced).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_destination_len'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_destination_len CHECK (
        length(trim(destination)) BETWEEN 1 AND 120
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_start_point_len'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_start_point_len CHECK (
        start_point IS NULL OR length(start_point) <= 120
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_purpose_len'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_purpose_len CHECK (
        purpose IS NULL OR length(purpose) <= 64
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_category_len'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_category_len CHECK (
        category IS NULL OR length(category) <= 64
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_gender_preference_len'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_gender_preference_len CHECK (
        length(gender_preference) BETWEEN 1 AND 32
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_vehicle_type_len'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_vehicle_type_len CHECK (
        vehicle_type IS NULL OR length(vehicle_type) <= 32
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_loops_start_time_type_len'
                   AND conrelid = 'public.loops'::regclass) THEN
    ALTER TABLE public.loops
      ADD CONSTRAINT check_loops_start_time_type_len CHECK (
        start_time_type IS NULL OR length(start_time_type) <= 32
      ) NOT VALID;
  END IF;

  -- M2 ride_intents: depart_date within 60 days of creation (campus TZ).
  -- NOT VALID, no sanitize: clamping could collide on the unique key.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_ride_intents_depart_within_60d'
                   AND conrelid = 'public.ride_intents'::regclass) THEN
    ALTER TABLE public.ride_intents
      ADD CONSTRAINT check_ride_intents_depart_within_60d CHECK (
        depart_date <= (created_at AT TIME ZONE 'Asia/Kolkata')::date + 60
      ) NOT VALID;
  END IF;
END $$;

-- 5. M3: remaining bounds + advisory-locked count caps --------------------------
-- messages.reactions: app shape is Record<string, string[]>; cap the
-- stored size. Oversized / non-object legacy values are abuse rows;
-- reset them rather than trapping every future edit of that message.
UPDATE public.messages
SET reactions = '{}'::jsonb
WHERE reactions IS NOT NULL
  AND (jsonb_typeof(reactions) <> 'object'
       OR pg_column_size(reactions) > 4096);

-- trusted_vehicles legacy clamp/truncate (no unique key, safe in place).
UPDATE public.trusted_vehicles
SET from_location = left(from_location, 120),
    to_location = left(to_location, 120),
    expected_fare = LEAST(GREATEST(expected_fare, 0), 100000)
WHERE length(coalesce(from_location, '')) > 120
   OR length(coalesce(to_location, '')) > 120
   OR expected_fare < 0
   OR expected_fare > 100000;

-- emergency_contacts.relation: UI offers Parent/Guardian/Sibling/Friend.
UPDATE public.emergency_contacts
SET relation = left(relation, 50)
WHERE length(coalesce(relation, '')) > 50;

-- profiles reg_no/theme: protect trigger locks verified reg_no against
-- change, so disable it for the sanitize (it is recreated in section 6).
ALTER TABLE public.profiles DISABLE TRIGGER trg_protect_profile_updates;
UPDATE public.profiles
SET reg_no = left(reg_no, 32),
    theme = CASE WHEN theme IN ('dark', 'light', 'paper') THEN theme
                 ELSE 'dark' END
WHERE length(coalesce(reg_no, '')) > 32
   OR (theme IS NOT NULL AND theme NOT IN ('dark', 'light', 'paper'));
ALTER TABLE public.profiles ENABLE TRIGGER trg_protect_profile_updates;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_messages_reactions_size'
                   AND conrelid = 'public.messages'::regclass) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT check_messages_reactions_size CHECK (
        reactions IS NULL
        OR (jsonb_typeof(reactions) = 'object'
            AND pg_column_size(reactions) <= 4096)
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_trusted_vehicles_locations_len'
                   AND conrelid = 'public.trusted_vehicles'::regclass) THEN
    ALTER TABLE public.trusted_vehicles
      ADD CONSTRAINT check_trusted_vehicles_locations_len CHECK (
        (from_location IS NULL OR length(from_location) <= 120)
        AND (to_location IS NULL OR length(to_location) <= 120)
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_trusted_vehicles_expected_fare_range'
                   AND conrelid = 'public.trusted_vehicles'::regclass) THEN
    ALTER TABLE public.trusted_vehicles
      ADD CONSTRAINT check_trusted_vehicles_expected_fare_range CHECK (
        expected_fare IS NULL
        OR (expected_fare >= 0 AND expected_fare <= 100000)
      ) NOT VALID;
  END IF;

  -- Real Web Push keys: p256dh is ~87 base64url chars, auth ~22.
  -- NOT VALID and not sanitized: truncating a key breaks the
  -- subscription silently; legacy rows keep working until re-registered.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_push_subscription_keys_len'
                   AND conrelid = 'public.push_subscriptions'::regclass) THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT check_push_subscription_keys_len CHECK (
        length(p256dh) BETWEEN 1 AND 256
        AND length(auth) BETWEEN 1 AND 128
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_profiles_reg_no_len'
                   AND conrelid = 'public.profiles'::regclass) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT check_profiles_reg_no_len CHECK (
        reg_no IS NULL OR length(reg_no) <= 32
      ) NOT VALID;
  END IF;

  -- AppTheme is exactly dark/light/paper (src/lib/types.ts).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_profiles_theme_valid'
                   AND conrelid = 'public.profiles'::regclass) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT check_profiles_theme_valid CHECK (
        theme IS NULL OR theme IN ('dark', 'light', 'paper')
      ) NOT VALID;
  END IF;

  -- App stores 10-digit Indian numbers; allow an optional leading +
  -- and up to E.164 length for direct writes. NOT VALID, not sanitized:
  -- rewriting a stored phone number from a migration is not safe.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_profile_contacts_phone_format'
                   AND conrelid = 'public.profile_contacts'::regclass) THEN
    ALTER TABLE public.profile_contacts
      ADD CONSTRAINT check_profile_contacts_phone_format CHECK (
        phone_number ~ '^\+?[0-9]{10,15}$'
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'check_emergency_contact_relation_len'
                   AND conrelid = 'public.emergency_contacts'::regclass) THEN
    ALTER TABLE public.emergency_contacts
      ADD CONSTRAINT check_emergency_contact_relation_len CHECK (
        relation IS NULL OR length(relation) <= 50
      ) NOT VALID;
  END IF;
END $$;

-- trusted_vehicles row cap: 20/user (UI already stops at 5; this bounds
-- direct-write spam of a table whose rows carry driver phone numbers).
CREATE OR REPLACE FUNCTION public.enforce_trusted_vehicles_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.user_id::text, 0)
  );

  SELECT count(*) INTO existing_count
  FROM public.trusted_vehicles
  WHERE user_id = NEW.user_id
    AND id <> NEW.id;

  IF existing_count >= 20 THEN
    RAISE EXCEPTION 'Too many trusted vehicles (max 20). Delete an old one first.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_trusted_vehicles_cap()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_trusted_vehicles_cap ON public.trusted_vehicles;
CREATE TRIGGER trg_trusted_vehicles_cap
  BEFORE INSERT OR UPDATE OF user_id ON public.trusted_vehicles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_trusted_vehicles_cap();

-- Advisory locks added to the pre-existing count-cap triggers (function
-- bodies otherwise unchanged from 20261116 / 20261114 / 20260917).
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

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_ride_intent_bounds()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.enforce_expected_fares_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.user_id::text, 0)
  );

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

CREATE OR REPLACE FUNCTION public.enforce_push_subscription_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.user_id::text, 0)
  );

  IF TG_OP = 'INSERT' AND EXISTS (
    SELECT 1 FROM public.push_subscriptions WHERE endpoint = NEW.endpoint
  ) THEN
    RETURN NEW;
  END IF;

  SELECT count(*) INTO existing_count
  FROM public.push_subscriptions
  WHERE user_id = NEW.user_id
    AND (TG_OP = 'INSERT' OR id <> OLD.id);

  IF existing_count >= 10 THEN
    RAISE EXCEPTION 'Too many push subscriptions for this account (max 10). Remove an old device first.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_push_subscription_cap()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.check_emergency_contacts_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_count int;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.user_id::text, 0)
  );

  SELECT count(*) INTO current_count
  FROM public.emergency_contacts
  WHERE user_id = NEW.user_id
    AND id <> NEW.id;

  IF current_count >= 3 THEN
    RAISE EXCEPTION 'A user cannot have more than 3 emergency contacts';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_emergency_contacts_limit()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_check_emergency_contacts_limit ON public.emergency_contacts;
CREATE TRIGGER trg_check_emergency_contacts_limit
  BEFORE INSERT OR UPDATE OF user_id ON public.emergency_contacts
  FOR EACH ROW EXECUTE FUNCTION public.check_emergency_contacts_limit();

-- Avatar object cap: same body as 20261116 plus the per-user lock
-- (taken before the exists/count checks so concurrent uploads of new
-- names serialize; the storage trigger already points at this function).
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

  v_uid_text := lower(coalesce(
    substring(NEW.name from '^(?:avatars/)?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})[-/]'),
    NEW.owner::text
  ));

  IF v_uid_text IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || v_uid_text, 0)
  );

  IF EXISTS (
    SELECT 1 FROM storage.objects
    WHERE bucket_id = 'avatars' AND name = NEW.name
  ) THEN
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

-- Active-loops quota: same body as 20260916 plus advisory lock on the
-- count branch and the roster floor on participants_limit (minor: the
-- limit cannot be lowered below the riders already enrolled; raising it
-- toward/above the roster stays allowed, and unrelated updates to a
-- legacy over-full loop are not trapped).
CREATE OR REPLACE FUNCTION public.check_active_loops_quota()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  active_count int;
  roster_count int;
BEGIN
  IF NEW.participants_limit < 1 OR NEW.participants_limit > 10 THEN
    RAISE EXCEPTION 'Passenger capacity must be between 1 and 10';
  END IF;

  IF NEW.total_fare IS NOT NULL AND (NEW.total_fare < 0 OR NEW.total_fare > 20000) THEN
    RAISE EXCEPTION 'Total fare must be between 0 and 20000';
  END IF;

  IF NEW.destination IS NOT NULL AND length(trim(NEW.destination)) = 0 THEN
    RAISE EXCEPTION 'Destination cannot be empty';
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.participants_limit < OLD.participants_limit THEN
    SELECT count(*) INTO roster_count
    FROM public.loop_members
    WHERE loop_id = NEW.id;

    IF NEW.participants_limit < roster_count THEN
      RAISE EXCEPTION 'Passenger capacity cannot be below the current number of riders (%). Remove riders first.', roster_count;
    END IF;
  END IF;

  IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.status != NEW.status)) THEN
    IF NEW.status IN ('open', 'started', 'active', 'in_progress')
       AND NEW.creator_id IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(
        hashtextextended('loop-user-cap:' || NEW.creator_id::text, 0)
      );

      SELECT count(*) INTO active_count
      FROM public.loops
      WHERE creator_id = NEW.creator_id
        AND id != coalesce(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
        AND status IN ('open', 'started', 'active', 'in_progress');

      IF active_count >= 5 THEN
        RAISE EXCEPTION 'You cannot have more than 5 active rides at the same time';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_active_loops_quota()
  FROM PUBLIC, anon, authenticated;

-- 6. M4: email-change domain validation + student-verified tightening ----------
-- Same rules as 20260927 (plus addressing, VIT-AP domains, dynamic
-- whitelist), now also on email UPDATE. Unchanged-email writes pass so
-- legacy accounts are not trapped by unrelated auth updates that happen
-- to set the email column.
CREATE OR REPLACE FUNCTION public.check_auth_user_email_domain()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  clean_email text;
  local_part text;
  email_domain text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.email IS NOT DISTINCT FROM OLD.email THEN
    RETURN NEW;
  END IF;

  clean_email := lower(trim(coalesce(NEW.email, '')));

  IF clean_email = '' OR clean_email NOT LIKE '%@%' THEN
    RAISE EXCEPTION 'Email domain not authorized for LOOP signup';
  END IF;

  local_part := split_part(clean_email, '@', 1);
  email_domain := split_part(clean_email, '@', 2);

  IF local_part LIKE '%+%' THEN
    RAISE EXCEPTION 'Plus-addressing (+) is not allowed in email addresses.';
  END IF;

  IF email_domain IN ('vitapstudent.ac.in', 'vitap.ac.in') THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.allowed_external_emails
    WHERE email = clean_email
  ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Email domain not authorized for LOOP signup';
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_auth_user_email_domain() TO PUBLIC, service_role;

-- Guarded for environments without the auth stub (fresh chain creates it
-- in 20260901; production has the real auth.users).
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'auth' AND table_name = 'users'
         AND column_name = 'email'
     ) THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_validate_auth_user_email ON auth.users';
    EXECUTE 'CREATE TRIGGER trg_validate_auth_user_email
               BEFORE INSERT OR UPDATE OF email ON auth.users
               FOR EACH ROW
               EXECUTE FUNCTION public.check_auth_user_email_domain()';
  END IF;
END $$;

-- is_student_verified: only the two VIT-AP domains confer it (app derives
-- it the same way; whitelist externals were already refused here).
-- Reg-no lock and female-only gender pin preserved from 20260924.
CREATE OR REPLACE FUNCTION public.protect_profile_updates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  caller_email text;
  active_female_rides int;
BEGIN
  IF NEW.is_student_verified = true THEN
    SELECT email INTO caller_email FROM auth.users WHERE id = NEW.id;
    caller_email := lower(coalesce(caller_email, ''));

    IF split_part(caller_email, '@', 2)
         NOT IN ('vitapstudent.ac.in', 'vitap.ac.in') THEN
      NEW.is_student_verified := false;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.is_student_verified = true AND OLD.reg_no IS NOT NULL AND length(trim(OLD.reg_no)) > 0 THEN
      IF NEW.reg_no IS DISTINCT FROM OLD.reg_no THEN
        RAISE EXCEPTION 'Verified student registration numbers cannot be modified';
      END IF;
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

-- Clear existing claims that only the old any-.edu rule allowed.
UPDATE public.profiles p
SET is_student_verified = false
WHERE p.is_student_verified = true
  AND NOT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p.id
      AND split_part(lower(coalesce(u.email, '')), '@', 2)
            IN ('vitapstudent.ac.in', 'vitap.ac.in')
  );

-- 7. Minors: fare board own rows + board past-date exclusion --------------------
-- Own rows always returned (they were invisible to their author once 200
-- newer rows existed); everyone else's rows stay capped at the newest
-- 200. Caller user_id exposure unchanged (own rows only).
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
  WITH ranked AS (
    SELECT
      f.*,
      row_number() OVER (ORDER BY f.created_at DESC) AS rn
    FROM public.expected_fares f
  )
  SELECT
    r.id,
    CASE WHEN r.user_id = (SELECT auth.uid()) THEN r.user_id ELSE NULL::uuid END AS user_id,
    r.from_location,
    r.to_location,
    r.expected_fare,
    r.vehicle_type,
    r.created_at,
    p.display_name,
    p.avatar_url
  FROM ranked r
  LEFT JOIN public.profiles p ON p.id = r.user_id
  WHERE r.rn <= 200
     OR r.user_id = (SELECT auth.uid())
  ORDER BY r.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.get_expected_fares() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_expected_fares() TO authenticated;

-- Board: past depart_dates excluded even if expires_at is still ahead
-- (direct writes could set expiry = depart + 5d). Campus timezone date.
CREATE OR REPLACE FUNCTION public.get_ride_intent_board()
RETURNS TABLE (
  destination_key text,
  depart_date date,
  intent_count integer,
  has_mine boolean,
  first_depart_time time,
  is_creator boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid;
BEGIN
  v_caller_id := public.current_caller_id();

  RETURN QUERY
  SELECT
    r.destination_key,
    r.depart_date,
    count(*)::integer AS intent_count,
    coalesce(bool_or(r.user_id = v_caller_id), false) AS has_mine,
    min(r.depart_time) AS first_depart_time,
    coalesce((array_agg(r.user_id ORDER BY r.created_at ASC, r.id ASC))[1] = v_caller_id, false) AS is_creator
  FROM public.ride_intents r
  WHERE r.expires_at >= now()
    AND r.depart_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date
  GROUP BY r.destination_key, r.depart_date
  HAVING count(*) >= 1
  ORDER BY count(*) DESC, r.depart_date ASC
  LIMIT 20;
END;
$$;

REVOKE ALL ON FUNCTION public.get_ride_intent_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ride_intent_board() TO authenticated;

NOTIFY pgrst, 'reload schema';
