-- ==============================================================================
-- Migration: 20261126_remove_ride_wants.sql
-- Remove Ride Wanted entirely (owner decision; existing wants are deleted
-- with the table, not archived).
--
-- Deploy order: ship the app build with no Ride Wanted UI/calls FIRST,
-- then apply this migration. The old app calls get_ride_intent_board /
-- post_ride_intent / undo_ride_intent and reads ride_intents; after this
-- migration those calls fail (only the wants surface errors, the rest of
-- the app is untouched). The new app against the old schema is fine: it
-- simply never calls them. 20261125 (M1-M3) has no wants dependency and
-- can go before either step.
--
-- Removed: public.ride_intents (table, RLS policy, indexes, triggers,
-- constraints, realtime publication membership -- all go with the table),
-- get_ride_intent_board(), post_ride_intent(text, date, text, text),
-- undo_ride_intent(text, date), and the internal helpers
-- guard_ride_intent_bounds(), guard_ride_intent_creator_delete(),
-- ride_intent_creator_delete_blocked(uuid, text, date).
-- Shared functions that referenced the table are redefined without it:
-- purge_old_data() (no longer reaps expired wants) and
-- force_server_timestamp() (ride_intents branch dropped). The tombstone
-- capture/restore kind lists still name 'intent': no new intent cap rows
-- can be created once the table is gone, a pre-removal tombstone restores
-- at most a dead rate_limits row that expires with its 24h window, and
-- existing dbcap:intent:* rows are deleted below. Leaving the dead kind
-- in the list avoids redefining both tombstone functions again in this
-- file for zero behaviour change.
--
-- Schema counts: public tables 19 -> 18, policies 49 -> 48
-- (ride_intents_owner_all goes with the table).
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application (ledger 48, through 20261124; apply
-- after 20261125).
-- ==============================================================================

-- 1. Wants RPCs ---------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_ride_intent_board();
DROP FUNCTION IF EXISTS public.post_ride_intent(text, date, text, text);
DROP FUNCTION IF EXISTS public.post_ride_intent(text, date, text);
DROP FUNCTION IF EXISTS public.undo_ride_intent(text, date);

-- 2. The table itself (existing wants are deleted with it) -------------------
-- Policies, indexes, triggers, constraints and realtime publication
-- membership are owned by the table and drop with it. Nothing else has a
-- foreign key into ride_intents (its only FK pointed out to profiles).
-- The table goes before its trigger functions, which cannot be dropped
-- while their triggers exist.
DROP TABLE IF EXISTS public.ride_intents;

DROP FUNCTION IF EXISTS public.guard_ride_intent_bounds();
DROP FUNCTION IF EXISTS public.guard_ride_intent_creator_delete();
DROP FUNCTION IF EXISTS
  public.ride_intent_creator_delete_blocked(uuid, text, date);

-- 3. purge_old_data without the wants reap. Body otherwise from 20261118. ----
CREATE OR REPLACE FUNCTION public.purge_old_data()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.expire_old_loops();
  PERFORM public.cleanup_old_rides();

  -- Fare board retention: 30 days. NULL created_at is a pre-20261116
  -- legacy row of unknown age; it is treated as old, not kept forever.
  DELETE FROM public.expected_fares
  WHERE created_at IS NULL
     OR created_at < now() - interval '30 days';
END;
$$;

REVOKE ALL ON FUNCTION public.purge_old_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_data() TO service_role;

-- 4. force_server_timestamp without the ride_intents branch (20261116). ------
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
  ELSIF TG_TABLE_NAME IN ('loops', 'messages', 'expected_fares') THEN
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

-- 5. Dead rate-limit rows for the removed feature ----------------------------
DELETE FROM public.rate_limits
WHERE key LIKE 'dbcap:intent:%';

NOTIFY pgrst, 'reload schema';
