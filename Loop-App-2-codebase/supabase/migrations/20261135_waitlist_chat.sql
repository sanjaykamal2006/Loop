-- =============================================================================
-- Migration: 20261135_waitlist_chat.sql
-- Tomorrow round (decisions 9, 10): waiting list + chat closing.
--
-- Waitlist: only for FULL rides. A student can wait on at most 5 rides
-- (queue capped at 20 per ride). When a seat opens (member leaves, host
-- raises capacity, an offer expires), the first eligible waiting student
-- gets a 15-minute offer: the seat is RESERVED for them (capacity counts
-- active offers, so nobody can jump the queue — a direct join attempt
-- first sweeps expired offers and promotes the queue), they are notified
-- in-app + push outbox, and claim_waitlist_seat() joins them. Expired
-- offers pass to the next person. Eligibility (female-only, ban, block
-- pair with host/members, sanction) is re-checked at offer and claim
-- time; ineligible entries are dropped silently (block secrecy).
-- Students see their own position; the host sees the queue count, never
-- who is waiting. Offer expiry is swept opportunistically whenever the
-- ride's waitlist/join path is touched and by cleanup; there is no
-- per-minute cron, so promotion can wait until the next touch — the
-- reserved seat cannot be taken by anyone else in the meantime.
--
-- Chat: posting and editing stay open until 24 hours after departure
-- (history stays readable after that), except a cancelled ride closes
-- chat immediately. Deleting your own messages always stays allowed.
-- Enforced in policies AND trigger twins, so direct-API writes match.
--
-- Schema counts: 29 public tables, 62 public policies (waitlist adds
-- one of each). Idempotent / guarded; after 20261134.
-- =============================================================================

-- 1. Waitlist table ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ride_waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loop_id uuid NOT NULL REFERENCES public.loops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'offered', 'claimed', 'expired', 'left')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  offered_at timestamptz,
  offer_expires_at timestamptz,
  resolved_at timestamptz
);
ALTER TABLE public.ride_waitlist ALTER COLUMN created_at SET DEFAULT clock_timestamp();
CREATE UNIQUE INDEX IF NOT EXISTS ride_waitlist_active_key
  ON public.ride_waitlist (loop_id, user_id)
  WHERE status IN ('waiting', 'offered');
CREATE INDEX IF NOT EXISTS idx_ride_waitlist_queue
  ON public.ride_waitlist (loop_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_ride_waitlist_user_active
  ON public.ride_waitlist (user_id) WHERE status IN ('waiting', 'offered');

ALTER TABLE public.ride_waitlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ride_waitlist FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.ride_waitlist FROM authenticated;
GRANT SELECT ON TABLE public.ride_waitlist TO authenticated;
GRANT ALL ON TABLE public.ride_waitlist TO service_role;
DROP POLICY IF EXISTS "ride_waitlist_select_own" ON public.ride_waitlist;
CREATE POLICY "ride_waitlist_select_own" ON public.ride_waitlist
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- 2. Promotion engine (private) -----------------------------------------------------
CREATE OR REPLACE FUNCTION loop_private.waitlist_eligible(
  p_loop uuid, p_user uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.loops l
    WHERE l.id = p_loop
      AND l.status IN ('open', 'started', 'active', 'in_progress')
      AND l.expires_at > now()
      AND l.creator_id IS DISTINCT FROM p_user
      AND NOT EXISTS (SELECT 1 FROM public.loop_members lm
                      WHERE lm.loop_id = p_loop AND lm.user_id = p_user)
      AND NOT EXISTS (SELECT 1 FROM public.loop_bans b
                      WHERE b.loop_id = p_loop AND b.user_id = p_user)
      AND NOT loop_private.is_sanctioned(p_user)
      AND (l.is_female_only IS NOT TRUE OR EXISTS (
             SELECT 1 FROM public.profiles p
             WHERE p.id = p_user AND p.gender = 'female'))
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT lm.user_id AS other_id FROM public.loop_members lm
          WHERE lm.loop_id = p_loop
          UNION SELECT l.creator_id
        ) others
        WHERE others.other_id IS NOT NULL
          AND loop_private.block_pair_exists(p_user, others.other_id))
  );
$$;

CREATE OR REPLACE FUNCTION loop_private.promote_waitlist(p_loop uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit int;
  v_status text;
  v_expires timestamptz;
  v_seats_taken int;
  v_next public.ride_waitlist%ROWTYPE;
  r record;
BEGIN
  SELECT participants_limit, status, expires_at
    INTO v_limit, v_status, v_expires
  FROM public.loops WHERE id = p_loop FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- Expire stale offers first, notifying the holder.
  FOR r IN
    UPDATE public.ride_waitlist
    SET status = 'expired', resolved_at = clock_timestamp()
    WHERE loop_id = p_loop AND status = 'offered'
      AND offer_expires_at <= clock_timestamp()
    RETURNING id, user_id
  LOOP
    PERFORM loop_private.notify_user(
      r.user_id, 'waitlist_expired', p_loop,
      'waitlist-expired:' || r.id::text, '{}'::jsonb);
  END LOOP;

  IF v_status NOT IN ('open', 'started', 'active', 'in_progress')
     OR v_expires <= now() THEN
    UPDATE public.ride_waitlist
    SET status = 'expired', resolved_at = clock_timestamp()
    WHERE loop_id = p_loop AND status IN ('waiting', 'offered');
    RETURN;
  END IF;

  LOOP
    SELECT
      (SELECT count(*) FROM public.loop_members WHERE loop_id = p_loop)
      + (SELECT count(*) FROM public.ride_waitlist
         WHERE loop_id = p_loop AND status = 'offered'
           AND offer_expires_at > clock_timestamp())
      INTO v_seats_taken;
    EXIT WHEN v_seats_taken >= v_limit;

    SELECT * INTO v_next FROM public.ride_waitlist
    WHERE loop_id = p_loop AND status = 'waiting'
    ORDER BY created_at ASC, id ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;
    EXIT WHEN NOT FOUND;

    IF NOT loop_private.waitlist_eligible(p_loop, v_next.user_id) THEN
      -- Dropped silently: naming the reason could reveal a block/ban.
      UPDATE public.ride_waitlist
      SET status = 'expired', resolved_at = clock_timestamp()
      WHERE id = v_next.id;
      CONTINUE;
    END IF;

    UPDATE public.ride_waitlist
    SET status = 'offered', offered_at = clock_timestamp(),
        offer_expires_at = clock_timestamp() + interval '15 minutes'
    WHERE id = v_next.id;
    PERFORM loop_private.notify_user(
      v_next.user_id, 'waitlist_offer', p_loop,
      'waitlist-offer:' || v_next.id::text,
      jsonb_build_object('offer_expires_at',
        (clock_timestamp() + interval '15 minutes')));
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION loop_private.waitlist_eligible(uuid, uuid),
  loop_private.promote_waitlist(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.waitlist_eligible(uuid, uuid),
  loop_private.promote_waitlist(uuid) TO service_role;

-- Service sweep for cleanup: expire offers everywhere, promote next.
CREATE OR REPLACE FUNCTION public.expire_waitlist_offers()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_loop uuid;
  v_count int := 0;
BEGIN
  FOR v_loop IN
    SELECT DISTINCT loop_id FROM public.ride_waitlist
    WHERE status = 'offered' AND offer_expires_at <= clock_timestamp()
  LOOP
    PERFORM loop_private.promote_waitlist(v_loop);
    v_count := v_count + 1;
  END LOOP;
  DELETE FROM public.ride_waitlist
  WHERE status IN ('claimed', 'expired', 'left')
    AND resolved_at < now() - interval '30 days';
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_waitlist_offers()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_waitlist_offers() TO service_role;

-- 3. Capacity counts reserved offer seats; joins sweep the queue first -------------
-- check_loop_capacity restated from 20261117 + waitlist reservation.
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
  -- Queue fairness: expired offers pass on before any direct join is
  -- judged, so a seat cannot be snatched ahead of the waiting list.
  -- (Host auto-enrolment on a brand-new ride has no queue; harmless.)
  PERFORM loop_private.promote_waitlist(NEW.loop_id);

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

  SELECT
    (SELECT count(*) FROM public.loop_members WHERE loop_id = NEW.loop_id)
    + (SELECT count(*) FROM public.ride_waitlist
       WHERE loop_id = NEW.loop_id AND status = 'offered'
         AND offer_expires_at > clock_timestamp()
         AND user_id <> NEW.user_id)
    INTO v_count;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'This loop is already full';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.check_loop_capacity()
  FROM PUBLIC, anon, authenticated;

-- Joining (any path) resolves the joiner's waitlist entry as claimed.
CREATE OR REPLACE FUNCTION public.resolve_waitlist_on_join()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.ride_waitlist
  SET status = 'claimed', resolved_at = clock_timestamp()
  WHERE loop_id = NEW.loop_id AND user_id = NEW.user_id
    AND status IN ('waiting', 'offered');
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.resolve_waitlist_on_join()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_resolve_waitlist_on_join ON public.loop_members;
CREATE TRIGGER trg_resolve_waitlist_on_join
  AFTER INSERT ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.resolve_waitlist_on_join();

-- Seat opens: member leaves, capacity grows, ride cancelled/ended.
CREATE OR REPLACE FUNCTION public.promote_waitlist_on_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'loop_members' THEN
    PERFORM loop_private.promote_waitlist(OLD.loop_id);
    RETURN OLD;
  END IF;
  PERFORM loop_private.promote_waitlist(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.promote_waitlist_on_change()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_promote_waitlist_on_leave ON public.loop_members;
CREATE TRIGGER trg_promote_waitlist_on_leave
  AFTER DELETE ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.promote_waitlist_on_change();
DROP TRIGGER IF EXISTS trg_promote_waitlist_on_capacity ON public.loops;
CREATE TRIGGER trg_promote_waitlist_on_capacity
  AFTER UPDATE OF participants_limit, status ON public.loops
  FOR EACH ROW
  WHEN (NEW.participants_limit IS DISTINCT FROM OLD.participants_limit
        OR NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.promote_waitlist_on_change();

-- 4. Waitlist RPCs ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_waitlist(p_loop_id uuid)
RETURNS TABLE (status text, queue_position integer, offer_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  caller uuid := (SELECT auth.uid());
  v_limit int;
  v_taken int;
  v_row public.ride_waitlist%ROWTYPE;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Sign in to join the waiting list.'; END IF;
  PERFORM loop_private.promote_waitlist(p_loop_id);

  SELECT * INTO v_row FROM public.ride_waitlist
  WHERE loop_id = p_loop_id AND user_id = caller
    AND status IN ('waiting', 'offered');
  IF FOUND THEN
    RETURN QUERY SELECT v_row.status,
      (SELECT count(*)::integer FROM public.ride_waitlist w
       WHERE w.loop_id = p_loop_id AND w.status IN ('waiting', 'offered')
         AND (w.created_at, w.id) <= (v_row.created_at, v_row.id)),
      v_row.offer_expires_at;
    RETURN;
  END IF;

  IF NOT loop_private.waitlist_eligible(p_loop_id, caller) THEN
    RAISE EXCEPTION 'You cannot join the waiting list for this ride.';
  END IF;

  SELECT participants_limit INTO v_limit FROM public.loops WHERE id = p_loop_id;
  SELECT
    (SELECT count(*) FROM public.loop_members WHERE loop_id = p_loop_id)
    + (SELECT count(*) FROM public.ride_waitlist
       WHERE loop_id = p_loop_id AND status = 'offered'
         AND offer_expires_at > clock_timestamp())
    INTO v_taken;
  IF v_taken < v_limit THEN
    RAISE EXCEPTION 'This ride still has a free seat — join it directly instead of waiting.';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-waitlist:' || caller::text, 0));
  IF (SELECT count(*) FROM public.ride_waitlist
      WHERE user_id = caller AND status IN ('waiting', 'offered')) >= 5 THEN
    RAISE EXCEPTION 'You are already waiting on 5 rides. Leave one waiting list first.';
  END IF;
  IF (SELECT count(*) FROM public.ride_waitlist
      WHERE loop_id = p_loop_id AND status IN ('waiting', 'offered')) >= 20 THEN
    RAISE EXCEPTION 'This ride''s waiting list is full (20 people).';
  END IF;

  INSERT INTO public.ride_waitlist (loop_id, user_id)
  VALUES (p_loop_id, caller)
  RETURNING * INTO v_row;
  RETURN QUERY SELECT v_row.status,
    (SELECT count(*)::integer FROM public.ride_waitlist w
     WHERE w.loop_id = p_loop_id AND w.status IN ('waiting', 'offered')
       AND (w.created_at, w.id) <= (v_row.created_at, v_row.id)),
    v_row.offer_expires_at;
END;
$$;
REVOKE ALL ON FUNCTION public.join_waitlist(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_waitlist(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.leave_waitlist(p_loop_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE updated int;
BEGIN
  UPDATE public.ride_waitlist
  SET status = 'left', resolved_at = clock_timestamp()
  WHERE loop_id = p_loop_id AND user_id = (SELECT auth.uid())
    AND status IN ('waiting', 'offered');
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated > 0 THEN
    PERFORM loop_private.promote_waitlist(p_loop_id);
  END IF;
  RETURN updated > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.leave_waitlist(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_waitlist(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_waitlist_seat(p_loop_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  caller uuid := (SELECT auth.uid());
  v_row public.ride_waitlist%ROWTYPE;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Sign in to claim your seat.'; END IF;
  PERFORM loop_private.promote_waitlist(p_loop_id);
  SELECT * INTO v_row FROM public.ride_waitlist
  WHERE loop_id = p_loop_id AND user_id = caller AND status = 'offered'
    AND offer_expires_at > clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Your 15-minute seat offer has expired or was not offered yet.';
  END IF;
  -- Member insert runs every join guard (block, ban, capacity with the
  -- reservation held for this caller, sanction freeze, join cap) and
  -- resolves the waitlist entry as claimed.
  INSERT INTO public.loop_members (loop_id, user_id) VALUES (p_loop_id, caller);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_waitlist_seat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_waitlist_seat(uuid) TO authenticated;

-- Own position for everyone; queue count for the host only.
CREATE OR REPLACE FUNCTION public.get_waitlist_status(p_loop_id uuid)
RETURNS TABLE (my_status text, my_position integer,
               offer_expires_at timestamptz, queue_count integer,
               is_full boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  caller uuid := (SELECT auth.uid());
  v_row public.ride_waitlist%ROWTYPE;
  v_is_host boolean;
  v_limit int;
  v_taken int;
BEGIN
  IF caller IS NULL THEN RETURN; END IF;
  PERFORM loop_private.promote_waitlist(p_loop_id);
  SELECT creator_id = caller, participants_limit
    INTO v_is_host, v_limit FROM public.loops WHERE id = p_loop_id;
  IF v_limit IS NULL THEN RETURN; END IF;
  SELECT * INTO v_row FROM public.ride_waitlist
  WHERE loop_id = p_loop_id AND user_id = caller
    AND status IN ('waiting', 'offered');
  SELECT
    (SELECT count(*) FROM public.loop_members WHERE loop_id = p_loop_id)
    + (SELECT count(*) FROM public.ride_waitlist
       WHERE loop_id = p_loop_id AND status = 'offered'
         AND offer_expires_at > clock_timestamp())
    INTO v_taken;
  RETURN QUERY SELECT
    v_row.status,
    CASE WHEN v_row.id IS NULL THEN NULL ELSE
      (SELECT count(*)::integer FROM public.ride_waitlist w
       WHERE w.loop_id = p_loop_id AND w.status IN ('waiting', 'offered')
         AND (w.created_at, w.id) <= (v_row.created_at, v_row.id))
    END,
    v_row.offer_expires_at,
    CASE WHEN v_is_host THEN
      (SELECT count(*)::integer FROM public.ride_waitlist
       WHERE loop_id = p_loop_id AND status IN ('waiting', 'offered'))
    END,
    v_taken >= v_limit;
END;
$$;
REVOKE ALL ON FUNCTION public.get_waitlist_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_waitlist_status(uuid) TO authenticated;

-- 5. Chat window: until departure + 24h; cancelled closes at once -------------------
CREATE OR REPLACE FUNCTION loop_private.chat_open(p_loop uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.loops l
    WHERE l.id = p_loop
      AND l.status <> 'cancelled'
      AND clock_timestamp() <= coalesce(l.departure_time,
                                        l.expires_at - interval '5 hours')
                               + interval '24 hours'
  );
$$;
REVOKE ALL ON FUNCTION loop_private.chat_open(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.chat_open(uuid) TO service_role;
-- Policies evaluate as the querying role, so authenticated needs EXECUTE;
-- the schema is not PostgREST-exposed, so this is not an RPC oracle.
GRANT EXECUTE ON FUNCTION loop_private.chat_open(uuid) TO authenticated;

DROP POLICY IF EXISTS "messages_insert" ON public.messages;
CREATE POLICY "messages_insert" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT loop_private.caller_blocked_in_loop(messages.loop_id)
    AND loop_private.chat_open(messages.loop_id)
    AND EXISTS (
      SELECT 1 FROM public.loops
      WHERE loops.id = messages.loop_id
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

DROP POLICY IF EXISTS "messages_update" ON public.messages;
CREATE POLICY "messages_update" ON public.messages FOR UPDATE TO authenticated
  USING (
    ((SELECT auth.uid()) = user_id)
    AND NOT loop_private.caller_blocked_in_loop(messages.loop_id)
    AND loop_private.chat_open(messages.loop_id)
  )
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT loop_private.caller_blocked_in_loop(messages.loop_id)
    AND loop_private.chat_open(messages.loop_id)
  );
-- messages_delete unchanged: deleting your own messages always works.
-- messages_select unchanged: history stays readable.

-- Trigger twins: direct-API / service-as-user writes obey the same window.
CREATE OR REPLACE FUNCTION public.guard_message_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NEW; -- system notices (account deletion) only
  END IF;
  IF NOT loop_private.chat_open(NEW.loop_id) THEN
    RAISE EXCEPTION 'Chat is closed for this ride. You can still read earlier messages.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT lm.user_id AS other_id FROM public.loop_members lm
      WHERE lm.loop_id = NEW.loop_id
      UNION
      SELECT l.creator_id FROM public.loops l WHERE l.id = NEW.loop_id
    ) others
    WHERE others.other_id IS NOT NULL
      AND others.other_id <> NEW.user_id
      AND loop_private.block_pair_exists(NEW.user_id, others.other_id)
  ) THEN
    RAISE EXCEPTION 'You cannot post in this ride.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_message_insert()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.protect_message_updates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
BEGIN
  IF NEW.loop_id IS DISTINCT FROM OLD.loop_id THEN
    RAISE EXCEPTION 'Cannot transfer messages across loops';
  END IF;
  IF NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot alter message sender';
  END IF;
  -- Client edits (incl. reactions) obey the chat window; anonymisation
  -- on account deletion (user_id -> NULL, no client caller) does not.
  IF caller IS NOT NULL
     AND caller <> '00000000-0000-0000-0000-000000000000'::uuid
     AND NEW.user_id IS NOT NULL
     AND NOT loop_private.chat_open(OLD.loop_id) THEN
    RAISE EXCEPTION 'Chat is closed for this ride. Messages can no longer be edited.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.protect_message_updates()
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
