-- =============================================================================
-- Migration: 20261129_trust_places.sql
-- Trust pack: report a rider, block a person. (Common places are an
-- app-side canonical list, src/lib/places.ts; routes stay free text in
-- loops.start_point/destination, so no schema change for places.)
--
-- 1. user_reports: a signed-in user reports another user with a fixed
--    reason category + optional note (<= 500 chars), optionally tied to
--    a ride. Own-only insert/read: the reporter can read back their own
--    reports, nobody else (including the reported person) can read any
--    report through the API; review is manual via service-role access.
--    No update/delete for clients, so a report cannot be edited or
--    withdrawn through the API after sending. Caps (guard trigger,
--    append-only via consume_db_rate_limit): 5 reports / 24h per
--    reporter, and one report per reporter->reported pair per 7 days
--    (a second report about the same person inside that window is
--    rejected, not silently stacked). Self-report is rejected.
--    loop_id is ON DELETE SET NULL so purging a ride does not erase
--    the report; reporter/reported FKs cascade on profile deletion,
--    so deleting either account removes the report (residual: a
--    reported user who deletes and re-registers with a new account
--    starts with no reports against the new id).
--
-- 2. user_blocks: blocker -> blocked, own-only read/insert/delete
--    (unblock). The blocked person cannot read the row and is not
--    notified. Enforcement is mutual and DB-side:
--      * Join: a BEFORE INSERT guard on loop_members rejects joining a
--        ride whose host is in a block relationship with the joiner in
--        EITHER direction (blocked cannot join blocker's rides, and
--        blocker cannot join blocked's rides), whoever calls the API.
--        The members_insert policy carries the same check. The
--        rejection message is generic ("You cannot join this ride.")
--        and does not name blocking. Host auto-enrolment (joiner =
--        host) is unaffected. Existing memberships are NOT ejected:
--        blocking someone you already share a ride with does not
--        remove either of you from that ride or its chat.
--      * Feed/search: loops_select's non-member live-ride branch now
--        excludes rides whose host is in a block relationship with
--        the caller, so the blocker's feed, server search and
--        deep-link reads (all direct loops selects) stop returning
--        the blocked host's rides — and symmetrically the blocked
--        user stops seeing the blocker's new rides. Creator/member
--        branches are unchanged, so rides already joined stay
--        readable. Residual: display RPCs (get_loop_roster,
--        get_display_profiles, get_loop_member_counts) are not
--        block-aware; a user who already knows a ride id can still
--        read its display roster. They cannot join it.
--    Caps (guard trigger): 20 new blocks / 24h per blocker
--    (append-only; unblocking does not refund) and at most 200 people
--    blocked at once. Self-block is rejected.
--
-- caller_blocked_with(other) is SECURITY DEFINER because the mutual
-- check must see block rows the caller cannot read (rows where they
-- are the blocked party). It only ever tests pairs involving
-- auth.uid(), so it cannot enumerate other people's blocks; it does
-- let a caller confirm a block relationship involving themselves,
-- which the join rejection / feed disappearance already reveals.
--
-- Schema counts: public tables 18 -> 20, policies 48 -> 53
-- Combined with the parallel fresh-round migrations (20261127-20261129):
-- final schema is 23 public tables, 56 policies, 53 migrations.
-- (user_reports select+insert, user_blocks select+insert+delete;
-- loops_select and members_insert replaced in place).
-- Idempotent / guarded for plain-Postgres CI rebuilds and for
-- production application after 20261126 (ledger 50). Independent of
-- 20261127/20261128: nothing here references them, and the two
-- replaced policies are restated from their 20261115 / 20261117
-- bodies plus the block check — if a sibling migration also replaces
-- loops_select or members_insert, apply order decides and the later
-- file must carry both changes.
-- =============================================================================

-- 1. Tables -------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL
    REFERENCES public.profiles(id) ON DELETE CASCADE,
  reported_id uuid NOT NULL
    REFERENCES public.profiles(id) ON DELETE CASCADE,
  category text NOT NULL,
  note text,
  loop_id uuid
    REFERENCES public.loops(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT check_user_reports_category
    CHECK (category IN ('harassment', 'unsafe', 'no_show', 'spam_scam', 'other')),
  CONSTRAINT check_user_reports_note_len
    CHECK (note IS NULL OR length(trim(note)) BETWEEN 1 AND 500),
  CONSTRAINT check_user_reports_not_self
    CHECK (reporter_id <> reported_id)
);

CREATE INDEX IF NOT EXISTS idx_user_reports_reporter
  ON public.user_reports (reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_reports_reported
  ON public.user_reports (reported_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id uuid NOT NULL
    REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL
    REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CONSTRAINT check_user_blocks_not_self
    CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked
  ON public.user_blocks (blocked_id);

ALTER TABLE public.user_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_reports FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.user_blocks FROM PUBLIC, anon;
-- Least privilege on top of RLS: reports are insert + read-own only
-- (no edit/withdraw through the API); blocks add delete for unblock.
REVOKE UPDATE, DELETE ON TABLE public.user_reports FROM authenticated;
REVOKE UPDATE ON TABLE public.user_blocks FROM authenticated;
GRANT SELECT, INSERT ON TABLE public.user_reports TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.user_blocks TO authenticated;
GRANT ALL ON TABLE public.user_reports TO service_role;
GRANT ALL ON TABLE public.user_blocks TO service_role;

DROP POLICY IF EXISTS "user_reports_select" ON public.user_reports;
CREATE POLICY "user_reports_select" ON public.user_reports
  FOR SELECT TO authenticated
  USING (reporter_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "user_reports_insert" ON public.user_reports;
CREATE POLICY "user_reports_insert" ON public.user_reports
  FOR INSERT TO authenticated
  WITH CHECK (
    reporter_id = (SELECT auth.uid())
    AND reported_id <> (SELECT auth.uid())
  );

DROP POLICY IF EXISTS "user_blocks_select" ON public.user_blocks;
CREATE POLICY "user_blocks_select" ON public.user_blocks
  FOR SELECT TO authenticated
  USING (blocker_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "user_blocks_insert" ON public.user_blocks;
CREATE POLICY "user_blocks_insert" ON public.user_blocks
  FOR INSERT TO authenticated
  WITH CHECK (
    blocker_id = (SELECT auth.uid())
    AND blocked_id <> (SELECT auth.uid())
  );

DROP POLICY IF EXISTS "user_blocks_delete" ON public.user_blocks;
CREATE POLICY "user_blocks_delete" ON public.user_blocks
  FOR DELETE TO authenticated
  USING (blocker_id = (SELECT auth.uid()));

-- 2. Write guards: server timestamps, caps, duplicate-report window -----------

CREATE OR REPLACE FUNCTION public.guard_user_report_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.reporter_id = NEW.reported_id THEN
    RAISE EXCEPTION 'You cannot report yourself.';
  END IF;
  NEW.note := nullif(trim(coalesce(NEW.note, '')), '');
  NEW.created_at := clock_timestamp();
  -- One report per pair per 7 days. Checked before the daily cap so a
  -- rejected duplicate does not consume the reporter's quota. The
  -- advisory lock inside consume_db_rate_limit serialises cap
  -- consumption per user; the duplicate check takes the same lock
  -- first so two concurrent reports about the same person cannot
  -- both pass the window check.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.reporter_id::text, 0)
  );
  IF EXISTS (
    SELECT 1 FROM public.user_reports r
    WHERE r.reporter_id = NEW.reporter_id
      AND r.reported_id = NEW.reported_id
      AND r.created_at > clock_timestamp() - interval '7 days'
  ) THEN
    RAISE EXCEPTION 'You have already reported this person in the last 7 days.';
  END IF;
  IF NOT public.consume_db_rate_limit('user_report', NEW.reporter_id, 5, 86400000) THEN
    RAISE EXCEPTION 'Too many reports in the last 24 hours. Please try again later.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_user_report_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_user_report_insert ON public.user_reports;
CREATE TRIGGER trg_guard_user_report_insert
  BEFORE INSERT ON public.user_reports
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_report_insert();

CREATE OR REPLACE FUNCTION public.guard_user_block_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.blocker_id = NEW.blocked_id THEN
    RAISE EXCEPTION 'You cannot block yourself.';
  END IF;
  NEW.created_at := clock_timestamp();
  -- Total-size cap first (rejected inserts must not consume the daily
  -- quota), under the same per-user advisory lock the cap uses so
  -- concurrent blocks cannot both pass the count check.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('loop-user-cap:' || NEW.blocker_id::text, 0)
  );
  IF (SELECT count(*) FROM public.user_blocks
      WHERE blocker_id = NEW.blocker_id) >= 200 THEN
    RAISE EXCEPTION 'Your block list is full (200 people). Unblock someone first.';
  END IF;
  IF NOT public.consume_db_rate_limit('user_block', NEW.blocker_id, 20, 86400000) THEN
    RAISE EXCEPTION 'Too many people blocked in the last 24 hours. Please try again later.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_user_block_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_user_block_insert ON public.user_blocks;
CREATE TRIGGER trg_guard_user_block_insert
  BEFORE INSERT ON public.user_blocks
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_block_insert();

-- 3. Mutual block check (pairs involving the caller only) ----------------------

CREATE OR REPLACE FUNCTION public.caller_blocked_with(p_other uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_other IS NOT NULL
    AND (SELECT auth.uid()) IS NOT NULL
    AND p_other <> (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id = (SELECT auth.uid()) AND b.blocked_id = p_other)
         OR (b.blocker_id = p_other AND b.blocked_id = (SELECT auth.uid()))
    );
$$;

REVOKE ALL ON FUNCTION public.caller_blocked_with(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caller_blocked_with(uuid) TO authenticated;

-- 4. Join enforcement: guard trigger (any caller) + policy (client path) -------
-- Trigger name sorts before trg_join_rate_cap, so a blocked join
-- attempt never consumes the joiner's daily join quota.

CREATE OR REPLACE FUNCTION public.guard_blocked_join()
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

  -- Host auto-enrolment and hostless legacy rows are unaffected.
  IF v_creator IS NULL OR v_creator = NEW.user_id THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks b
    WHERE (b.blocker_id = v_creator AND b.blocked_id = NEW.user_id)
       OR (b.blocker_id = NEW.user_id AND b.blocked_id = v_creator)
  ) THEN
    RAISE EXCEPTION 'You cannot join this ride.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_blocked_join()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_blocked_join ON public.loop_members;
CREATE TRIGGER trg_guard_blocked_join
  BEFORE INSERT ON public.loop_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_blocked_join();

-- members_insert: 20261117 body + mutual block check.
DROP POLICY IF EXISTS "members_insert" ON public.loop_members;
CREATE POLICY "members_insert" ON public.loop_members
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT public.is_banned_from_loop(loop_id)
    AND EXISTS (
      SELECT 1 FROM public.loops
      WHERE loops.id = loop_members.loop_id
        AND NOT public.caller_blocked_with(loops.creator_id)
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

-- 5. Feed/search hiding: loops_select non-member branch excludes blocked hosts -
-- 20261115 body + mutual block check on the live-ride branch only.
-- Creator/member access (own rides, joined rides, history) is unchanged.

DROP POLICY IF EXISTS "loops_select" ON public.loops;
CREATE POLICY "loops_select" ON public.loops FOR SELECT TO authenticated
  USING (
    creator_id = (SELECT auth.uid())
    OR public.is_loop_member(id)
    OR (
      status IN ('open', 'started', 'active', 'in_progress')
      AND expires_at > now()
      AND (is_female_only IS NOT TRUE OR public.caller_is_female())
      AND NOT public.caller_blocked_with(creator_id)
    )
  );

NOTIFY pgrst, 'reload schema';
