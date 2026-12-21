-- =============================================================================
-- Migration: 20261130_block_everywhere_tombstone.sql
-- Fresh-eyes majors M1 + M2 (REPORT_FRESH2): block separates people,
-- not just host from joiner; blocks/reports survive delete +
-- re-register with the same email.
--
-- M1. Block everywhere, DB-enforced, mutual in both directions:
--   * Join: guard_blocked_join + members_insert now compare the
--     joiner against EVERY current member and the host, not only the
--     host. A blocked person cannot join a third person's ride the
--     blocker is merely a member of, and the blocker cannot join a
--     ride containing the blocked person. Host auto-enrolment
--     (joiner = host) stays exempt so a host is never locked out of
--     their own ride row; the chat/phone rules below still apply to
--     the host. Rejection stays generic ("You cannot join this
--     ride.") and never names blocking.
--   * Feed/search/deep-link: loops_select's non-member live-ride
--     branch excludes any ride containing a block-pair other (member
--     or host), both directions. Creator/member branches unchanged:
--     a ride both people already joined stays visible to both (they
--     may need to leave it, see its time, or cancel it as host).
--   * Chat: if a block pair ends up co-members anyway (block created
--     after both joined), BOTH sides lose that ride's chat: no read
--     (messages_select), no post (messages_insert policy +
--     guard_message_insert trigger twin, so direct-API and
--     service-role-as-user posts are both rejected), no editing own
--     messages there (messages_update). Deleting own messages stays
--     allowed. Other members' chat is untouched (per-user RLS).
--     Decision, stated plainly: the blocker loses that chat too, not
--     only the blocked person -- a one-sided mute would still let
--     the blocker read everything the blocked person says. Leaving
--     the ride (or unblocking) restores chat for whoever remains,
--     except a host who blocked a member stays locked out of that
--     ride's chat while the member remains, because the host cannot
--     stop being the creator. Announcements posted as a block-pair
--     user are rejected with the post; the app already logs and
--     drops a failed announcement instead of failing the edit.
--   * Phone: get_loop_contacts and the direct profile_contacts
--     policy never reveal a number across a block pair, even when
--     both opted into sharing and the 2h window is open. Own number
--     is unaffected.
--   * Roster/profile: get_loop_roster omits the block-pair other's
--     row (so reg_no/gender/bio never cross a block), and
--     can_view_display_profile (hence get_display_profiles) returns
--     false across a block pair. Member counts stay anonymous and
--     unchanged. Residuals: the fare board and route-alert dispatch
--     are not made block-aware here (separate workstreams); a fare
--     entry's display identity can still be seen by a block-pair
--     other who can view the board.
--
-- M2. Delete + re-register (same email) no longer evades trust state:
--   * The hashed-email tombstone (20261120/20261125) now also
--     carries: blocks AGAINST the deleting user (blocker id +
--     original time), rider reports ABOUT them (reporter, category,
--     ride, original time -- the free-text note is never copied into
--     the tombstone, same rule as shared-driver report reasons, so a
--     restored report loses its note), and the user_report /
--     user_block cap consumption. On profile creation with the same
--     email, blocks are re-applied to the new id (blockers who still
--     have accounts; original timestamps; the blocker's caps are
--     not consumed again), reports are restored against the new id
--     (reporter anonymised to NULL if the reporter has since
--     deleted; ride unlinked if purged), and caps are restored
--     under the new id. Restored rows skip cap/duplicate checks via
--     the existing transaction-local restore flag.
--   * What is NOT carried, deliberately: blocks/reports the deleting
--     user made about other people are not restored to their new
--     account (their preferences die with the account; only the
--     caps bounding their rate survive). A report they filed does
--     survive in place, anonymised: user_reports.reporter_id becomes
--     ON DELETE SET NULL, so deleting the reporter no longer erases
--     a report about someone else (the note stays on that row; only
--     the identity is removed). The duplicate-report window is keyed
--     to the reporter id, so a re-registered reporter can report the
--     same person again inside 7 days -- bounded by the restored
--     daily cap.
--   * Expiry, honestly: blocked_by/reports_about extend the
--     tombstone to the existing 62-day hard cap, like driver
--     votes/reports. Re-registering after the tombstone expires
--     (reaped opportunistically) starts clean; a different email
--     evades, as with the existing tombstone. Capture stays
--     fail-open: erasure is never blocked by the anti-abuse record.
--   * Privacy: the tombstone remains service-role/definer only,
--     keyed by sha256(lower(trim(email))) hex, no raw email, no
--     report note text. It now additionally stores who blocked /
--     reported the deleted account for up to 62 days; user-facing
--     deletion/privacy copy must say blocks and reports about you
--     can be re-applied if you re-register with the same email
--     within that window.
--
-- Schema counts: public tables 23 (unchanged), policies 56
-- (unchanged; members_insert, loops_select, messages_select,
-- messages_insert, messages_update and profile_contacts_select are
-- replaced in place), account_tombstones +2 jsonb columns,
-- user_reports.reporter_id nullable + FK CASCADE -> SET NULL.
-- Idempotent / guarded for plain-Postgres CI rebuilds and for
-- production application after 20261129 (ledger 53). Existing rows:
-- no backfill needed; blocks/reports already cascade-deleted by a
-- past account deletion are gone and cannot be recovered.
-- WARNING for later migrations: capture_account_tombstone,
-- restore_tombstone_on_profile_insert, guard_user_report_insert,
-- guard_user_block_insert, guard_message_insert, get_loop_contacts,
-- get_loop_roster and can_view_display_profile are redefined here
-- from their 20261117/20261121/20261125/20261127/20261129 bodies plus
-- the changes above. Any later file redefining them must carry these
-- changes forward or it silently re-opens M1/M2.
-- =============================================================================

-- 1. Block-pair helpers ---------------------------------------------------------
-- block_pair_exists is internal (definer functions/triggers only);
-- caller_blocked_in_loop is caller-scoped for policies and only ever
-- tests pairs involving auth.uid(), like caller_blocked_with
-- (20261129), so it cannot enumerate other people's blocks.

CREATE OR REPLACE FUNCTION public.block_pair_exists(p_a uuid, p_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_a IS NOT NULL
    AND p_b IS NOT NULL
    AND p_a <> p_b
    AND EXISTS (
      SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id = p_a AND b.blocked_id = p_b)
         OR (b.blocker_id = p_b AND b.blocked_id = p_a)
    );
$$;

REVOKE ALL ON FUNCTION public.block_pair_exists(uuid, uuid)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.caller_blocked_in_loop(p_loop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND p_loop_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.user_blocks b
      CROSS JOIN LATERAL (
        SELECT CASE WHEN b.blocker_id = (SELECT auth.uid())
                    THEN b.blocked_id ELSE b.blocker_id END AS other_id
      ) o
      WHERE (b.blocker_id = (SELECT auth.uid())
             OR b.blocked_id = (SELECT auth.uid()))
        AND o.other_id <> (SELECT auth.uid())
        AND (
          EXISTS (
            SELECT 1 FROM public.loop_members lm
            WHERE lm.loop_id = p_loop_id AND lm.user_id = o.other_id
          )
          OR EXISTS (
            SELECT 1 FROM public.loops l
            WHERE l.id = p_loop_id AND l.creator_id = o.other_id
          )
        )
    );
$$;

REVOKE ALL ON FUNCTION public.caller_blocked_in_loop(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caller_blocked_in_loop(uuid) TO authenticated;

-- 2. Join: any member (or host) in a block pair with the joiner rejects --------
-- Trigger name already sorts before trg_join_rate_cap, so a blocked
-- join attempt never consumes the joiner's daily join quota.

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

  -- Host auto-enrolment is unaffected (chat/phone rules still bind
  -- the host); everyone else is checked against host + all members.
  IF v_creator IS NOT NULL AND v_creator = NEW.user_id THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT lm.user_id AS other_id
      FROM public.loop_members lm
      WHERE lm.loop_id = NEW.loop_id
      UNION
      SELECT v_creator
    ) others
    WHERE others.other_id IS NOT NULL
      AND others.other_id <> NEW.user_id
      AND public.block_pair_exists(NEW.user_id, others.other_id)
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

-- members_insert: 20261129 body, host-only block check widened to
-- any member/host in the ride (host inserting own row exempt).
DROP POLICY IF EXISTS "members_insert" ON public.loop_members;
CREATE POLICY "members_insert" ON public.loop_members
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT public.is_banned_from_loop(loop_id)
    AND EXISTS (
      SELECT 1 FROM public.loops
      WHERE loops.id = loop_members.loop_id
        AND (
          loops.creator_id = (SELECT auth.uid())
          OR NOT public.caller_blocked_in_loop(loops.id)
        )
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

-- 3. Feed/search hiding: any block-pair member/host hides the ride -------------
-- loops_select: 20261129 body, non-member branch widened. Creator /
-- member access (own rides, joined rides, history) is unchanged.

DROP POLICY IF EXISTS "loops_select" ON public.loops;
CREATE POLICY "loops_select" ON public.loops FOR SELECT TO authenticated
  USING (
    creator_id = (SELECT auth.uid())
    OR public.is_loop_member(id)
    OR (
      status IN ('open', 'started', 'active', 'in_progress')
      AND expires_at > now()
      AND (is_female_only IS NOT TRUE OR public.caller_is_female())
      AND NOT public.caller_blocked_in_loop(id)
    )
  );

-- 4. Chat: block-pair co-members lose read/post/edit for that ride -------------
-- messages_select: 20261127 body (late-joiner location-pin rule kept)
-- plus the block-pair denial around the whole policy, host included.
DROP POLICY IF EXISTS "messages_select" ON public.messages;
CREATE POLICY "messages_select" ON public.messages
  FOR SELECT TO authenticated
  USING (
    -- Own messages stay visible (so delete-own + RETURNING works
    -- even when a block closed the chat); everyone else's are
    -- hidden across a block pair.
    messages.user_id = (SELECT auth.uid())
    OR (
      NOT public.caller_blocked_in_loop(messages.loop_id)
      AND (
      EXISTS (
        SELECT 1 FROM public.loop_members me
        WHERE me.loop_id = messages.loop_id
          AND me.user_id = (SELECT auth.uid())
          AND (
            messages.content !~* '(maps\.google\.[a-z.]+|google\.[a-z.]+/maps|maps\.app\.goo\.gl|goo\.gl/maps)'
            OR messages.user_id = (SELECT auth.uid())
            OR messages.created_at >= me.joined_at
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.loops l
        WHERE l.id = messages.loop_id
          AND l.creator_id = (SELECT auth.uid())
      )
      )
    )
  );

-- messages_insert: 20261117 body plus the block-pair denial.
DROP POLICY IF EXISTS "messages_insert" ON public.messages;
CREATE POLICY "messages_insert" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT public.caller_blocked_in_loop(messages.loop_id)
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

-- messages_update: 20261015 body (own messages only) plus the
-- block-pair denial, so editing an old message cannot be used to
-- keep talking in a ride whose chat the block closed.
-- messages_delete is deliberately unchanged: removing your own
-- messages (or host moderation) stays possible.
DROP POLICY IF EXISTS "messages_update" ON public.messages;
CREATE POLICY "messages_update" ON public.messages FOR UPDATE TO authenticated
  USING (
    ((SELECT auth.uid()) = user_id)
    AND NOT public.caller_blocked_in_loop(messages.loop_id)
  )
  WITH CHECK (
    ((SELECT auth.uid()) = user_id)
    AND NOT public.caller_blocked_in_loop(messages.loop_id)
  );

-- guard_message_insert: 20261117 body + block-pair trigger twin, so
-- owner/service inserts posted as a block-pair user are rejected too.
CREATE OR REPLACE FUNCTION public.guard_message_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- System notices (20261118): NULL-user rows only come from
  -- service-role/owner paths (RLS denies client NULL-user inserts).
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.loops
    WHERE id = NEW.loop_id
      AND status IN ('open', 'started', 'active', 'in_progress')
      AND expires_at > now()
  ) THEN
    RAISE EXCEPTION 'This ride has ended or been cancelled. Chat is read-only now.';
  END IF;
  -- Block pair (20261130): neither side of a block can post into a
  -- ride the other is in (member or host), whoever calls the API.
  -- This also stops system announcements being posted as a user who
  -- is in a block pair inside that ride; the app logs and drops a
  -- failed announcement rather than failing the ride edit.
  IF NEW.user_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM (
      SELECT lm.user_id AS other_id
      FROM public.loop_members lm
      WHERE lm.loop_id = NEW.loop_id
      UNION
      SELECT l.creator_id
      FROM public.loops l
      WHERE l.id = NEW.loop_id
    ) others
    WHERE others.other_id IS NOT NULL
      AND others.other_id <> NEW.user_id
      AND public.block_pair_exists(NEW.user_id, others.other_id)
  ) THEN
    RAISE EXCEPTION 'You cannot post in this ride.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_message_insert()
  FROM PUBLIC, anon, authenticated;

-- 5. Phone: never revealed across a block pair ---------------------------------
-- get_loop_contacts: 20261121 body (mutual consent + 2h window) +
-- block-pair denial. Own number still returns (pair test is false
-- for self).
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
    AND owner_m.phone_shared
    AND NOT public.block_pair_exists(caller, owner_m.user_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.get_loop_contacts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_contacts(uuid) TO authenticated, service_role;

-- Direct profile_contacts reads mirror the same rule (20261121 body
-- + block-pair denial on the co-member branch; own row unchanged).
DROP POLICY IF EXISTS "profile_contacts_select" ON public.profile_contacts;
CREATE POLICY "profile_contacts_select" ON public.profile_contacts
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (
      NOT public.caller_blocked_with(profile_contacts.user_id)
      AND EXISTS (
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
    )
  );

-- 6. Roster/profile: block-pair other is not shown ------------------------------
-- can_view_display_profile: 20261127 body + block-pair denial (own
-- profile unaffected). get_display_profiles filters through it.
CREATE OR REPLACE FUNCTION public.can_view_display_profile(target_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND NOT public.caller_blocked_with(target_user) AND (
    public.can_view_profile(target_user)
    OR EXISTS (
      SELECT 1 FROM public.loops l
      WHERE l.status IN ('open', 'started', 'active', 'in_progress')
        AND l.expires_at > now()
        AND (l.is_female_only IS NOT TRUE OR public.caller_is_female())
        AND (
          l.creator_id = target_user
          OR EXISTS (
            SELECT 1 FROM public.loop_members lm
            WHERE lm.loop_id = l.id AND lm.user_id = target_user
          )
        )
    )
    OR EXISTS (SELECT 1 FROM public.expected_fares f WHERE f.user_id = target_user)
  );
$$;
REVOKE ALL ON FUNCTION public.can_view_display_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_display_profile(uuid) TO authenticated;

-- get_loop_roster: 20261127 body, block-pair other's row omitted
-- (member rows and the host-without-member-row union alike).
CREATE OR REPLACE FUNCTION public.get_loop_roster(p_loop_id uuid)
RETURNS TABLE (
  user_id uuid, display_name text, avatar_url text,
  is_student_verified boolean, reg_no text, gender text, bio text,
  joined_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller uuid := (SELECT auth.uid());
  host_id uuid;
  member_access boolean;
  full_access boolean;
  display_access boolean;
BEGIN
  IF caller IS NULL OR p_loop_id IS NULL THEN RETURN; END IF;
  SELECT l.creator_id,
         (l.creator_id = caller OR public.is_loop_member(l.id)),
         (l.creator_id = caller OR public.is_loop_member(l.id))
           AND l.status IN ('open', 'started', 'active', 'in_progress')
           AND l.expires_at > now()
           AND now() >= coalesce(l.departure_time,
                                 l.expires_at - interval '5 hours')
                        - interval '48 hours',
         (l.status IN ('open', 'started', 'active', 'in_progress')
          AND l.expires_at > now()
          AND (l.is_female_only IS NOT TRUE OR public.caller_is_female()))
    INTO host_id, member_access, full_access, display_access
  FROM public.loops l WHERE l.id = p_loop_id;
  IF host_id IS NULL OR NOT (member_access OR display_access) THEN RETURN; END IF;

  RETURN QUERY
  SELECT lm.user_id, p.display_name, p.avatar_url, p.is_student_verified,
         CASE WHEN full_access THEN p.reg_no END,
         CASE WHEN full_access THEN p.gender END,
         CASE WHEN full_access THEN p.bio END,
         lm.joined_at
  FROM public.loop_members lm
  JOIN public.profiles p ON p.id = lm.user_id
  WHERE lm.loop_id = p_loop_id
    AND NOT public.block_pair_exists(caller, lm.user_id)
  UNION ALL
  -- Host whose auto-enrolment failed still belongs in the roster.
  SELECT hp.id, hp.display_name, hp.avatar_url, hp.is_student_verified,
         CASE WHEN full_access THEN hp.reg_no END,
         CASE WHEN full_access THEN hp.gender END,
         CASE WHEN full_access THEN hp.bio END,
         NULL::timestamptz
  FROM public.profiles hp
  WHERE hp.id = host_id
    AND NOT public.block_pair_exists(caller, hp.id)
    AND NOT EXISTS (
      SELECT 1 FROM public.loop_members m
      WHERE m.loop_id = p_loop_id AND m.user_id = host_id
    )
  ORDER BY joined_at NULLS FIRST, user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.get_loop_roster(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_loop_roster(uuid) TO authenticated;

-- 7. Reports survive the reporter's deletion (anonymised) -----------------------
-- reporter_id CASCADE -> SET NULL + nullable, mirroring
-- shared_driver_reports (20261125). Clients still cannot insert a
-- NULL reporter: user_reports_insert requires reporter_id =
-- auth.uid(). NULL only arrives via reporter deletion or tombstone
-- restore. Existing rows are untouched.
ALTER TABLE public.user_reports
  ALTER COLUMN reporter_id DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_reports_reporter_id_fkey'
      AND conrelid = 'public.user_reports'::regclass
  ) THEN
    ALTER TABLE public.user_reports
      DROP CONSTRAINT user_reports_reporter_id_fkey;
  END IF;
  ALTER TABLE public.user_reports
    ADD CONSTRAINT user_reports_reporter_id_fkey
    FOREIGN KEY (reporter_id) REFERENCES public.profiles(id)
    ON DELETE SET NULL;
END $$;

-- Guard triggers: 20261129 bodies + tombstone-restore bypass (the
-- same flag shared-driver restore already uses, 20261125).
CREATE OR REPLACE FUNCTION public.guard_user_report_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  restoring boolean :=
    coalesce(current_setting('loop.tombstone_restore', true), '') = 'on';
BEGIN
  IF NEW.reporter_id = NEW.reported_id THEN
    RAISE EXCEPTION 'You cannot report yourself.';
  END IF;
  NEW.note := nullif(trim(coalesce(NEW.note, '')), '');
  IF restoring THEN
    -- Tombstone restore (20261130): the same report coming back
    -- against a re-registered account. Keep its original age; the
    -- duplicate window and daily cap were already served by the
    -- original insert. Only the definer restore function can set
    -- the flag; PostgREST clients cannot set custom GUCs.
    NEW.created_at := coalesce(NEW.created_at, clock_timestamp());
    RETURN NEW;
  END IF;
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

CREATE OR REPLACE FUNCTION public.guard_user_block_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  restoring boolean :=
    coalesce(current_setting('loop.tombstone_restore', true), '') = 'on';
BEGIN
  IF NEW.blocker_id = NEW.blocked_id THEN
    RAISE EXCEPTION 'You cannot block yourself.';
  END IF;
  IF restoring THEN
    -- Tombstone restore (20261130): a pre-existing block re-applied
    -- to a re-registered account. Keep its original timestamp and
    -- skip the blocker's caps (see restore function).
    NEW.created_at := coalesce(NEW.created_at, clock_timestamp());
    RETURN NEW;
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

-- 8. Tombstone carries blocks-against, reports-about, trust caps ----------------
ALTER TABLE public.account_tombstones
  ADD COLUMN IF NOT EXISTS blocked_by jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.account_tombstones
  ADD COLUMN IF NOT EXISTS reports_about jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_account_tombstones_blocked_by'
      AND conrelid = 'public.account_tombstones'::regclass
  ) THEN
    ALTER TABLE public.account_tombstones
      ADD CONSTRAINT check_account_tombstones_blocked_by
      CHECK (jsonb_typeof(blocked_by) = 'array');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_account_tombstones_reports_about'
      AND conrelid = 'public.account_tombstones'::regclass
  ) THEN
    ALTER TABLE public.account_tombstones
      ADD CONSTRAINT check_account_tombstones_reports_about
      CHECK (jsonb_typeof(reports_about) = 'array');
  END IF;
END $$;

-- Capture: 20261125 body + user_report/user_block caps, blocked_by,
-- reports_about (see header for what is deliberately not carried).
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
  v_votes jsonb;
  v_report_ids uuid[];
  v_blocked_by jsonb;
  v_reports_about jsonb;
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
      AND split_part(key, ':', 2) IN (
        'join', 'create', 'message', 'fare', 'intent',
        'shared_driver', 'shared_driver_vote', 'shared_driver_report',
        'user_report', 'user_block')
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

  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'driver_id', driver_id, 'vote', vote)),
           '[]'::jsonb)
  INTO v_votes
  FROM public.shared_driver_votes
  WHERE voter_id = p_user_id;

  -- Driver ids only: the reason text is scrubbed at deletion (M2b) and
  -- is never copied into the tombstone.
  SELECT coalesce(array_agg(driver_id), '{}')
  INTO v_report_ids
  FROM public.shared_driver_reports
  WHERE reporter_id = p_user_id;

  -- Blocks AGAINST the deleting user (blocker id + original time).
  -- Blocks the deleting user made are not carried: their own list is
  -- their preference and dies with the account (the user_block cap
  -- above still bounds re-blocking spam after re-registering).
  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'blocker_id', blocker_id, 'created_at', created_at)),
           '[]'::jsonb)
  INTO v_blocked_by
  FROM public.user_blocks
  WHERE blocked_id = p_user_id;

  -- Rider reports ABOUT the deleting user: reporter, category, ride
  -- and time only. The free-text note is never copied into the
  -- tombstone (same rule as shared-driver report reasons, 20261125),
  -- so a restored report keeps its existence/category/age but loses
  -- its note. reporter_id may already be NULL (reporter deleted
  -- first; the row was anonymised, not erased).
  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'reporter_id', reporter_id, 'category', category,
             'loop_id', loop_id, 'created_at', created_at)),
           '[]'::jsonb)
  INTO v_reports_about
  FROM public.user_reports
  WHERE reported_id = p_user_id;

  SELECT greatest(
           (SELECT max((value ->> 'reset_at')::timestamptz)
            FROM jsonb_each(v_caps)),
           v_ban_expires,
           CASE WHEN jsonb_array_length(v_votes) > 0
                  OR cardinality(v_report_ids) > 0
                  OR jsonb_array_length(v_blocked_by) > 0
                  OR jsonb_array_length(v_reports_about) > 0
                THEN now() + interval '62 days' END)
  INTO v_expires;

  -- Nothing active to carry: leave no record of the deletion at all.
  IF v_expires IS NULL OR v_expires <= now() THEN
    RETURN;
  END IF;

  -- Bounded retention: never past the longest ride lifetime.
  v_expires := least(v_expires, now() + interval '62 days');

  INSERT INTO public.account_tombstones
    (email_hash, caps, banned_loop_ids, shared_driver_votes,
     shared_driver_report_ids, blocked_by, reports_about, expires_at)
  VALUES (v_hash, v_caps, v_bans, v_votes, v_report_ids,
          v_blocked_by, v_reports_about, v_expires)
  ON CONFLICT (email_hash) DO UPDATE SET
    -- Merge per kind taking the larger count and later reset (the safe,
    -- slightly over-restoring direction); union the banned loops, the
    -- reported drivers, and the votes (newest capture wins per driver,
    -- so the profile-delete capture is not erased by the later
    -- auth-delete capture after the vote rows are already gone).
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
    shared_driver_votes = (
      SELECT coalesce(jsonb_agg(v), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON (v ->> 'driver_id') v
        FROM (
          SELECT jsonb_array_elements(EXCLUDED.shared_driver_votes) AS v,
                 0 AS priority
          UNION ALL
          SELECT jsonb_array_elements(
                   public.account_tombstones.shared_driver_votes) AS v,
                 1 AS priority
        ) merged
        ORDER BY v ->> 'driver_id', priority
      ) deduped
    ),
    shared_driver_report_ids = (
      SELECT coalesce(array_agg(DISTINCT x), '{}')
      FROM unnest(public.account_tombstones.shared_driver_report_ids
                  || EXCLUDED.shared_driver_report_ids) AS x
    ),
    -- Union, newest capture wins per blocker / per report identity,
    -- so the auth-delete capture (after the rows have cascaded away)
    -- never erases what the profile-delete capture recorded.
    blocked_by = (
      SELECT coalesce(jsonb_agg(v), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON (v ->> 'blocker_id') v
        FROM (
          SELECT jsonb_array_elements(EXCLUDED.blocked_by) AS v,
                 0 AS priority
          UNION ALL
          SELECT jsonb_array_elements(
                   public.account_tombstones.blocked_by) AS v,
                 1 AS priority
        ) merged
        ORDER BY v ->> 'blocker_id', priority
      ) deduped
    ),
    reports_about = (
      SELECT coalesce(jsonb_agg(v), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON (
                 coalesce(v ->> 'reporter_id', ''),
                 v ->> 'category',
                 coalesce(v ->> 'loop_id', ''),
                 v ->> 'created_at') v
        FROM (
          SELECT jsonb_array_elements(EXCLUDED.reports_about) AS v,
                 0 AS priority
          UNION ALL
          SELECT jsonb_array_elements(
                   public.account_tombstones.reports_about) AS v,
                 1 AS priority
        ) merged
        ORDER BY coalesce(v ->> 'reporter_id', ''),
                 v ->> 'category',
                 coalesce(v ->> 'loop_id', ''),
                 v ->> 'created_at', priority
      ) deduped
    ),
    expires_at = greatest(public.account_tombstones.expires_at,
                          EXCLUDED.expires_at);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.capture_account_tombstone(uuid, text)
  FROM PUBLIC, anon, authenticated;

-- Restore: 20261125 body + trust caps, re-applied blocks, restored
-- reports. Runs AFTER INSERT on profiles; every insert is filtered
-- so a stale tombstone entry degrades instead of failing signup.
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
  v_report_driver uuid;
  v_anon_report uuid;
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
  WHERE kind IN (
          'join', 'create', 'message', 'fare', 'intent',
          'shared_driver', 'shared_driver_vote', 'shared_driver_report',
          'user_report', 'user_block')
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

  -- Restored votes/reports are the same actions coming back, not new
  -- ones: the guard trigger skips the daily cap while this
  -- transaction-local flag is set (only this definer function sets it).
  PERFORM set_config('loop.tombstone_restore', 'on', true);

  -- Votes for drivers still listed (hidden included: the vote was cast
  -- when the driver was visible, and hiding is moderation's call).
  -- The (driver_id, voter_id) PK then blocks any second vote.
  INSERT INTO public.shared_driver_votes (driver_id, voter_id, vote)
  SELECT d.id, NEW.id, (entry ->> 'vote')::smallint
  FROM jsonb_array_elements(v_tombstone.shared_driver_votes) AS entry
  JOIN public.shared_trusted_drivers d
    ON d.id = (entry ->> 'driver_id')::uuid
  WHERE (entry ->> 'vote')::smallint IN (-1, 1)
  ON CONFLICT (driver_id, voter_id) DO NOTHING;

  -- Reports: re-link the anonymised row left by the deletion if it is
  -- still there, otherwise re-insert one (reason stays NULL; it was
  -- scrubbed and never tombstoned). Either way the unique
  -- (driver_id, reporter_id) constraint blocks a duplicate report.
  FOREACH v_report_driver IN ARRAY v_tombstone.shared_driver_report_ids
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.shared_trusted_drivers
      WHERE id = v_report_driver
    ) THEN
      CONTINUE;
    END IF;
    SELECT id INTO v_anon_report
    FROM public.shared_driver_reports
    WHERE driver_id = v_report_driver
      AND reporter_id IS NULL
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE;
    IF v_anon_report IS NOT NULL THEN
      UPDATE public.shared_driver_reports
      SET reporter_id = NEW.id
      WHERE id = v_anon_report;
    ELSE
      INSERT INTO public.shared_driver_reports (driver_id, reporter_id, reason)
      VALUES (v_report_driver, NEW.id, NULL)
      ON CONFLICT (driver_id, reporter_id) DO NOTHING;
    END IF;
    v_anon_report := NULL;
  END LOOP;

  -- Blocks against the old account apply to the new one, original
  -- timestamp kept, for blockers who still have an account. The
  -- guard trigger skips the blocker's daily/total caps while the
  -- restore flag is set: this is the same block coming back, not a
  -- new one, and it must not fail (or consume quota) because the
  -- blocker has since filled their list.
  INSERT INTO public.user_blocks (blocker_id, blocked_id, created_at)
  SELECT (entry ->> 'blocker_id')::uuid, NEW.id,
         coalesce((entry ->> 'created_at')::timestamptz, now())
  FROM jsonb_array_elements(v_tombstone.blocked_by) AS entry
  JOIN public.profiles p
    ON p.id = (entry ->> 'blocker_id')::uuid
  WHERE (entry ->> 'blocker_id')::uuid <> NEW.id
  ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

  -- Rider reports about the old account are restored against the
  -- new one (note stays NULL: it was never tombstoned). A reporter
  -- who has since deleted their account, or a ride that has since
  -- been purged, degrades to anonymised / unlinked instead of
  -- failing the signup. The guard trigger skips the duplicate
  -- window and daily cap under the restore flag and keeps the
  -- original created_at, so report age stays honest.
  INSERT INTO public.user_reports
    (reporter_id, reported_id, category, note, loop_id, created_at)
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM public.profiles p
           WHERE p.id = (entry ->> 'reporter_id')::uuid
         ) THEN (entry ->> 'reporter_id')::uuid END,
         NEW.id,
         entry ->> 'category',
         NULL,
         CASE WHEN EXISTS (
           SELECT 1 FROM public.loops l
           WHERE l.id = (entry ->> 'loop_id')::uuid
         ) THEN (entry ->> 'loop_id')::uuid END,
         coalesce((entry ->> 'created_at')::timestamptz, now())
  FROM jsonb_array_elements(v_tombstone.reports_about) AS entry
  WHERE (entry ->> 'category') IN
          ('harassment', 'unsafe', 'no_show', 'spam_scam', 'other')
    AND ((entry ->> 'reporter_id') IS NULL
         OR (entry ->> 'reporter_id')::uuid <> NEW.id);

  PERFORM set_config('loop.tombstone_restore', 'off', true);

  DELETE FROM public.account_tombstones WHERE email_hash = v_hash;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.restore_tombstone_on_profile_insert()
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
