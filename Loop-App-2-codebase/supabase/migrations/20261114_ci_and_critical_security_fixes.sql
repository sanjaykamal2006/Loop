-- ==============================================================================
-- Migration: 20261114_ci_and_critical_security_fixes.sql
-- Fixes from the 2026-12-20 review (REPORT.md critical list):
--   1. Realtime publication for chat/roster/loops (fresh DBs had none).
--   2. Server-forced timestamps (joined_at / created_at forgery defeated
--      contact gating and the join/create/message rate caps).
--   3. Block flipping a ride to female-only while non-female members are
--      enrolled (they previously kept chat/contact access).
--      Note: changing gender away from female while in a female-only ride is
--      already blocked by protect_profile_updates() (20260916).
--   4. Push-subscription endpoint allowlist + per-user cap (SSRF/amplification
--      via attacker-registered endpoints POSTed to by the server).
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds.
-- ==============================================================================

-- 1. Realtime publication -------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY ARRAY['messages', 'loop_members', 'loops']
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      END IF;
    END LOOP;
  END IF;
END $$;

-- 2. Server-forced timestamps ---------------------------------------------------
-- INSERT: overwrite any client-supplied timestamp with the server clock.
-- clock_timestamp() (not now()) so sequential inserts in one transaction keep
-- a strict join/message ordering for contact gating and read-state logic.
-- UPDATE: timestamps are immutable, so they cannot be backdated afterwards
-- to escape the rate-cap windows either.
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
  ELSIF TG_TABLE_NAME IN ('loops', 'messages', 'ride_intents') THEN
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

DROP TRIGGER IF EXISTS trg_force_server_timestamp ON public.loop_members;
CREATE TRIGGER trg_force_server_timestamp
  BEFORE INSERT OR UPDATE ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.force_server_timestamp();

DROP TRIGGER IF EXISTS trg_force_server_timestamp ON public.loops;
CREATE TRIGGER trg_force_server_timestamp
  BEFORE INSERT OR UPDATE ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.force_server_timestamp();

DROP TRIGGER IF EXISTS trg_force_server_timestamp ON public.messages;
CREATE TRIGGER trg_force_server_timestamp
  BEFORE INSERT OR UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.force_server_timestamp();

DROP TRIGGER IF EXISTS trg_force_server_timestamp ON public.ride_intents;
CREATE TRIGGER trg_force_server_timestamp
  BEFORE INSERT OR UPDATE ON public.ride_intents
  FOR EACH ROW EXECUTE FUNCTION public.force_server_timestamp();

-- 3. Female-only flip-after-join guard ------------------------------------------
-- A ride may only become female-only when every enrolled member (and the
-- creator) has self-reported gender = 'female'. Gender remains self-reported;
-- this closes the flip-after-join hole, it does not verify anyone.
CREATE OR REPLACE FUNCTION public.guard_female_only_flip()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_female_only IS TRUE
     AND (TG_OP = 'INSERT' OR OLD.is_female_only IS DISTINCT FROM TRUE) THEN
    IF EXISTS (
      SELECT 1
      FROM public.loop_members lm
      LEFT JOIN public.profiles p ON p.id = lm.user_id
      WHERE lm.loop_id = NEW.id
        AND coalesce(p.gender, '') <> 'female'
    ) THEN
      RAISE EXCEPTION 'Cannot switch this ride to female-only while members who have not self-reported as female are enrolled. Remove them first or create a new female-only ride.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_female_only_flip()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_female_only_flip ON public.loops;
CREATE TRIGGER trg_guard_female_only_flip
  BEFORE INSERT OR UPDATE OF is_female_only ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.guard_female_only_flip();

-- 4. Push subscription endpoint allowlist + cap ---------------------------------
-- Only real browser push services may be registered, so the server can never
-- be made to POST to internal/metadata/attacker URLs. NOT VALID: existing
-- rows (if any are non-conforming) do not fail the migration, but every new
-- insert/update is checked. Validate later once legacy rows are pruned:
--   ALTER TABLE public.push_subscriptions
--     VALIDATE CONSTRAINT check_push_endpoint_allowlist;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_push_endpoint_allowlist'
      AND conrelid = 'public.push_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT check_push_endpoint_allowlist CHECK (
        length(endpoint) <= 2048
        AND endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9-]+\.wns\.windows\.com)(/.*)?$'
      ) NOT VALID;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_push_subscription_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing_count integer;
BEGIN
  -- Re-registering an endpoint that already exists (upsert on conflict) is
  -- not a new subscription and must not trip the cap.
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

DROP TRIGGER IF EXISTS trg_push_subscription_cap ON public.push_subscriptions;
CREATE TRIGGER trg_push_subscription_cap
  BEFORE INSERT OR UPDATE OF user_id, endpoint ON public.push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_push_subscription_cap();
