-- =============================================================================
-- Migration: 20261137_fresh4_lifecycle.sql
-- FRESH4 majors 3 (waitlist), 5 (host lifecycle) + female-only claim minor.
--
-- 1. Terminal rides are frozen in time: once a ride is cancelled / ended /
--    completed / expired, its departure_time and expires_at can never move
--    again, and the update that ends/cancels a ride cannot move them
--    either. Chat (departure + 24h, 20261135), the roster-detail window
--    (departure - 48h .. expiry, 20261133) and report eligibility
--    (participation departure snapshot, 20261134) all key off the
--    schedule, so a schedule edit on a finished ride must not reopen any
--    of them. Status resurrection / relabelling stays blocked by
--    guard_loops_lifecycle (20261125); terminal -> cancelled stays allowed
--    (delete_loop / account deletion), it only removes visibility.
--    min_departure_time and the new departure_set_at are server-forced on
--    every write, so neither can be tampered with by direct API updates.
--
-- 2. Ending/completing a ride inside the late-cancel window earns the same
--    late_cancel point as cancelling there (same dedupe key, so a ride
--    can never score twice), unless the ride genuinely happened: marked
--    ended/completed at or after its departure, with the departure not
--    moved into the window shortly before (departure_set_at). Ending a
--    ride more than 2 hours before departure is free, exactly like an
--    early cancel. Cancelling after departure keeps its existing point
--    (20261134) — "ended" is the honest label for a ride that ran.
--
-- 3. Waitlist eligibility is re-checked for the offer holder, not just
--    the queue: promote_waitlist sweeps offered entries whose holder is
--    no longer eligible (female-only gender flip, ban, block, sanction)
--    and claim_waitlist_seat re-checks before inserting the member row
--    (the definer RPC bypasses the members_insert female-only policy, so
--    this check is the enforcement). Ineligible offers drop silently and
--    pass to the next person, same secrecy rule as queue drops.
--
-- No new tables/policies. Idempotent / guarded; after 20261136.
-- =============================================================================

-- 1. departure_set_at: when the current departure was set (server-forced) -------
ALTER TABLE public.loops
  ADD COLUMN IF NOT EXISTS departure_set_at timestamptz;
UPDATE public.loops
SET departure_set_at = created_at
WHERE departure_set_at IS NULL;

CREATE OR REPLACE FUNCTION public.guard_terminal_schedule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  terminal_statuses CONSTANT text[] :=
    ARRAY['cancelled', 'ended', 'completed', 'expired'];
  schedule_changed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Server-forced, never client-writable.
    NEW.departure_set_at := clock_timestamp();
    IF NEW.departure_time IS NOT NULL THEN
      NEW.min_departure_time := NEW.departure_time;
    END IF;
    RETURN NEW;
  END IF;

  schedule_changed :=
    NEW.departure_time IS DISTINCT FROM OLD.departure_time
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at;

  -- A finished ride's schedule is history. Moving it would reopen the
  -- chat window, the roster-detail window and report eligibility.
  IF OLD.status = ANY (terminal_statuses) AND schedule_changed THEN
    RAISE EXCEPTION 'This ride has finished, so its schedule cannot be changed. Create a new ride instead.';
  END IF;
  -- The finishing update itself cannot smuggle a schedule move in with
  -- the status flip (e.g. end + departure pushed a week out = chat open
  -- for a week on a ride that never ran).
  IF NEW.status = ANY (terminal_statuses)
     AND OLD.status IS DISTINCT FROM NEW.status
     AND schedule_changed THEN
    RAISE EXCEPTION 'A ride cannot be finished and rescheduled in the same update. Finish it as scheduled, or edit the schedule first.';
  END IF;

  -- Server-forced bookkeeping, whatever the client sent:
  -- departure_set_at moves only on a real departure change, and
  -- min_departure_time is always the earliest departure ever set.
  IF NEW.departure_time IS DISTINCT FROM OLD.departure_time THEN
    NEW.departure_set_at := clock_timestamp();
  ELSE
    NEW.departure_set_at := coalesce(OLD.departure_set_at, OLD.created_at);
  END IF;
  IF NEW.departure_time IS NOT NULL THEN
    NEW.min_departure_time := least(
      coalesce(OLD.min_departure_time, NEW.departure_time),
      NEW.departure_time);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_terminal_schedule()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_terminal_schedule ON public.loops;
CREATE TRIGGER trg_guard_terminal_schedule
  BEFORE INSERT OR UPDATE ON public.loops
  FOR EACH ROW EXECUTE FUNCTION public.guard_terminal_schedule();

-- 2. Ended/completed inside the late-cancel window scores like a cancel --------
CREATE OR REPLACE FUNCTION public.award_terminal_late_point()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_host uuid := coalesce(NEW.creator_id, OLD.creator_id);
  v_earliest timestamptz := coalesce(OLD.min_departure_time, OLD.departure_time,
                                     NEW.departure_time);
  v_departure timestamptz := coalesce(OLD.departure_time, v_earliest);
  v_set_at timestamptz := coalesce(OLD.departure_set_at, OLD.created_at);
  v_genuine boolean;
BEGIN
  IF v_host IS NULL OR v_earliest IS NULL OR v_departure IS NULL THEN
    RETURN NEW;
  END IF;
  -- Same window as award_late_cancel_point (20261134): less than 2 hours
  -- before the earliest departure ever set, or after it.
  IF clock_timestamp() < v_earliest - interval '2 hours' THEN
    RETURN NEW;
  END IF;

  -- Genuinely happened: ended at/after departure, and the departure was
  -- not moved into the window shortly beforehand. A ride created inside
  -- the window (departure_set_at ~= created_at) is not a move. A
  -- last-minute reschedule that really ran is excused once 2 hours past
  -- the new departure have passed.
  v_genuine :=
    clock_timestamp() >= v_departure
    AND (
      v_set_at IS NULL
      OR v_set_at <= v_departure - interval '2 hours'
      OR v_set_at <= coalesce(OLD.created_at, v_set_at) + interval '5 minutes'
      OR clock_timestamp() >= v_departure + interval '2 hours'
    );
  IF v_genuine THEN
    RETURN NEW;
  END IF;

  -- Other participants who were in the ride into the late window count,
  -- even if the host removed them (or they left) inside it — identical
  -- rule to the cancel point.
  IF NOT EXISTS (
    SELECT 1 FROM public.ride_participation p
    WHERE p.loop_id = NEW.id AND p.user_id <> v_host
      AND p.joined_at <= clock_timestamp()
      AND (p.left_at IS NULL
           OR p.left_at >= v_earliest - interval '2 hours')
  ) THEN
    RETURN NEW;
  END IF;
  PERFORM loop_private.award_trust_points(
    v_host, v_host, 'late_cancel', 1, NEW.id,
    'late_cancel:' || NEW.id::text);
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.award_terminal_late_point()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_award_terminal_late_point ON public.loops;
CREATE TRIGGER trg_award_terminal_late_point
  AFTER UPDATE OF status ON public.loops
  FOR EACH ROW
  WHEN (OLD.status IN ('open', 'started', 'active', 'in_progress')
        AND NEW.status IN ('ended', 'completed'))
  EXECUTE FUNCTION public.award_terminal_late_point();

-- 3. Waitlist: re-check the offer holder, not just the queue -------------------
-- promote_waitlist restated from 20261135 + ineligible-offer sweep.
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

  -- An offer holder who is no longer eligible (gender flipped away from
  -- female on a female-only ride, banned, blocked, sanctioned) loses the
  -- held seat silently — naming the reason could reveal a block/ban —
  -- and the seat passes on in the loop below.
  UPDATE public.ride_waitlist w
  SET status = 'expired', resolved_at = clock_timestamp()
  WHERE w.loop_id = p_loop AND w.status = 'offered'
    AND NOT loop_private.waitlist_eligible(p_loop, w.user_id);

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
REVOKE ALL ON FUNCTION loop_private.promote_waitlist(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.promote_waitlist(uuid) TO service_role;

-- claim_waitlist_seat restated from 20261135 + eligibility re-check at
-- claim time (the member insert below runs as the definer, so the
-- members_insert female-only policy does not protect this path).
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
  IF NOT loop_private.waitlist_eligible(p_loop_id, caller) THEN
    -- Generic on purpose: the reason (gender, ban, block, sanction)
    -- must not be revealed. Free the seat for the next person.
    UPDATE public.ride_waitlist
    SET status = 'expired', resolved_at = clock_timestamp()
    WHERE id = v_row.id;
    PERFORM loop_private.promote_waitlist(p_loop_id);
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

NOTIFY pgrst, 'reload schema';
