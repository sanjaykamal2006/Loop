-- =============================================================================
-- Migration: 20261139_fresh5.sql
-- FRESH5 majors 6/7/8 (DB parts). App-first safe: the app tolerates this
-- file not having landed yet (clearer copy + error mapping ship in code).
--
-- 6. Female-only switch-on: guard_female_only_flip already refused the
--    flip with non-female members enrolled, but two holes remained:
--    (a) a male host could CREATE a female-only ride (no members exist
--        at INSERT, then auto-enrolment put him inside it);
--    (b) join-vs-flip race: the join RLS check reads is_female_only
--        before the capacity trigger's FOR UPDATE lock, so a join that
--        started before the flip could commit after it. The capacity
--        trigger now re-checks gender after taking the ride-row lock
--        (the flip UPDATE holds the same lock, so the two serialize).
-- 7. Secret-block / presence oracles: the six loop_private helpers that
--    authenticated must EXECUTE for RLS policy evaluation now answer
--    only about the caller (block_pair_exists / has_own_phone refuse
--    arbitrary-pair / other-user probes; a NULL uid is the trusted
--    service/cron context) and refuse direct PostgREST RPC calls to
--    themselves (request.path = /rpc/<helper>), while internal policy
--    and definer-RPC evaluation keeps working unchanged.
-- 8. Phone reciprocity without paid verification (₹0): a number on file
--    must now be a plausible Indian mobile (normalized to 10 digits,
--    6-9 start, obvious fakes rejected), claimed by ONE account at a
--    time (unique index), not reusable by a different account within
--    30 days of a previous claim, and one account may claim at most 3
--    different numbers per 30 days. Ownership is still NOT verified —
--    the UI labels shared numbers unverified. Existing rows: valid
--    numbers are normalized, invalid ones deleted (sharing consent
--    tied to them switched off), duplicates keep the earliest claim.
--
-- Schema counts: public tables/policies unchanged (29 / 62);
-- +1 loop_private table, +1 trigger, +1 unique index, +1 CHECK.
-- Idempotent / guarded for plain-Postgres CI rebuilds and production
-- application after 20261138 (ledger 61 -> 62).
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS loop_private;
REVOKE ALL ON SCHEMA loop_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA loop_private TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7a. Direct-RPC probe guard shared by the policy helpers.
-- PostgREST sets request.path to the request path (e.g. /rpc/<name> for
-- a direct RPC, /loops for a table query, /rpc/get_loop_contacts for a
-- legitimate public RPC that internally evaluates these helpers).
-- Plain-Postgres CI has no such GUC: coalesce to '' = not a probe.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION loop_private.direct_rpc_probe(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT coalesce(current_setting('request.path', true), '')
         ~ ('(^|/)rpc/(loop_private\.)?' || p_name || '$');
$$;
REVOKE ALL ON FUNCTION loop_private.direct_rpc_probe(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION loop_private.direct_rpc_probe(text)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7b. Block helpers: caller-scoped answers only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION loop_private.block_pair_exists(p_a uuid, p_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT loop_private.direct_rpc_probe('block_pair_exists')
    -- Only answer about a pair the caller is part of. A NULL uid is
    -- the service-role/cron context (waitlist promotion, cleanup),
    -- which legitimately checks pairs it is not part of.
    AND ((SELECT auth.uid()) IS NULL
         -- Zero uuid is the service/cron sentinel (plain-Postgres stub
         -- and several existing guards); a real account never has it.
         OR (SELECT auth.uid()) = '00000000-0000-0000-0000-000000000000'::uuid
         OR (SELECT auth.uid()) IN (p_a, p_b)
         -- Internal server paths that legitimately check other pairs
         -- (waitlist promotion triggered by a host edit / member leave)
         -- set this transaction-local flag; PostgREST clients cannot
         -- set arbitrary GUCs, so a student cannot raise it.
         OR coalesce(current_setting('loop.internal_block_check', true), '') = '1')
    AND p_a IS NOT NULL
    AND p_b IS NOT NULL
    AND p_a <> p_b
    AND EXISTS (
      SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id = p_a AND b.blocked_id = p_b)
         OR (b.blocker_id = p_b AND b.blocked_id = p_a)
    );
$$;

CREATE OR REPLACE FUNCTION loop_private.caller_blocked_with(p_other uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT loop_private.direct_rpc_probe('caller_blocked_with')
    AND loop_private.block_pair_exists((SELECT auth.uid()), p_other);
$$;

CREATE OR REPLACE FUNCTION loop_private.caller_blocked_in_loop(p_loop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT loop_private.direct_rpc_probe('caller_blocked_in_loop')
    AND (SELECT auth.uid()) IS NOT NULL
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

CREATE OR REPLACE FUNCTION loop_private.can_view_display_profile(target_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT loop_private.direct_rpc_probe('can_view_display_profile')
    AND (SELECT auth.uid()) IS NOT NULL
    AND target_user IS NOT NULL
    AND (
      target_user = (SELECT auth.uid())
      OR (
        NOT loop_private.caller_blocked_with(target_user)
        AND (
          EXISTS (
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
          OR EXISTS (
            SELECT 1
            FROM public.loop_members mine
            JOIN public.loop_members theirs
              ON theirs.loop_id = mine.loop_id
            WHERE mine.user_id = (SELECT auth.uid())
              AND theirs.user_id = target_user
          )
          OR EXISTS (
            SELECT 1 FROM public.loops l
            JOIN public.loop_members mine ON mine.loop_id = l.id
            WHERE mine.user_id = (SELECT auth.uid())
              AND l.creator_id = target_user
          )
          OR EXISTS (
            SELECT 1 FROM public.loops l
            JOIN public.loop_members theirs ON theirs.loop_id = l.id
            WHERE l.creator_id = (SELECT auth.uid())
              AND theirs.user_id = target_user
          )
          OR EXISTS (SELECT 1 FROM public.expected_fares f
                     WHERE f.user_id = target_user)
        )
      )
    );
$$;

CREATE OR REPLACE FUNCTION loop_private.chat_open(p_loop uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT loop_private.direct_rpc_probe('chat_open')
    AND EXISTS (
      SELECT 1 FROM public.loops l
      WHERE l.id = p_loop
        AND l.status <> 'cancelled'
        AND clock_timestamp() <= coalesce(l.departure_time,
                                          l.expires_at - interval '5 hours')
                                 + interval '24 hours'
    );
$$;

REVOKE ALL ON FUNCTION loop_private.block_pair_exists(uuid, uuid),
  loop_private.caller_blocked_with(uuid),
  loop_private.caller_blocked_in_loop(uuid),
  loop_private.can_view_display_profile(uuid),
  loop_private.chat_open(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION loop_private.block_pair_exists(uuid, uuid),
  loop_private.caller_blocked_with(uuid),
  loop_private.caller_blocked_in_loop(uuid),
  loop_private.can_view_display_profile(uuid),
  loop_private.chat_open(uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8a. Indian-mobile normalization/validation (single DB source of truth;
-- src/lib/phoneNumber.ts mirrors it for instant UI feedback).
-- Returns the clean 10-digit number, or NULL when implausible/fake.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION loop_private.normalize_indian_mobile(p_text text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  digits text := regexp_replace(coalesce(p_text, ''), '\D', '', 'g');
BEGIN
  IF length(digits) = 14 AND digits LIKE '0091%' THEN
    digits := substr(digits, 5);
  ELSIF length(digits) = 12 AND digits LIKE '91%' THEN
    digits := substr(digits, 3);
  ELSIF length(digits) = 11 AND digits LIKE '0%' THEN
    digits := substr(digits, 2);
  END IF;
  IF digits !~ '^[6-9][0-9]{9}$' THEN
    RETURN NULL;
  END IF;
  -- Obvious fakes: one repeated digit, or a straight digit run.
  IF digits ~ '^([0-9])\1{9}$'
     OR digits IN ('1234567890', '9876543210', '6789012345',
                   '7654321098', '8765432109') THEN
    RETURN NULL;
  END IF;
  RETURN digits;
END;
$$;
REVOKE ALL ON FUNCTION loop_private.normalize_indian_mobile(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION loop_private.normalize_indian_mobile(text)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8b. Claim history (private): who claimed which number, when. Drives
-- the cross-account reuse cooldown and the per-account change cap.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loop_private.phone_claim_history (
  phone_number text NOT NULL,
  user_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (phone_number, user_id, claimed_at)
);
REVOKE ALL ON TABLE loop_private.phone_claim_history FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE loop_private.phone_claim_history TO service_role;

-- ---------------------------------------------------------------------------
-- 8c. Clean existing profile_contacts before the constraints land:
-- delete implausible numbers, normalize the rest, dedupe keeping the
-- earliest claim, switch off sharing consent left without a number.
-- ---------------------------------------------------------------------------
DELETE FROM public.profile_contacts
WHERE loop_private.normalize_indian_mobile(phone_number) IS NULL;

UPDATE public.profile_contacts
SET phone_number = loop_private.normalize_indian_mobile(phone_number)
WHERE phone_number IS DISTINCT FROM
      loop_private.normalize_indian_mobile(phone_number);

DELETE FROM public.profile_contacts pc
USING (
  SELECT user_id,
         row_number() OVER (
           PARTITION BY phone_number
           ORDER BY coalesce(updated_at, 'epoch'::timestamptz), user_id
         ) AS rn
  FROM public.profile_contacts
) ranked
WHERE pc.user_id = ranked.user_id AND ranked.rn > 1;

UPDATE public.loop_members lm
SET phone_shared = false
WHERE lm.phone_shared
  AND NOT EXISTS (
    SELECT 1 FROM public.profile_contacts pc WHERE pc.user_id = lm.user_id
  );

INSERT INTO loop_private.phone_claim_history (phone_number, user_id, claimed_at)
SELECT phone_number, user_id, coalesce(updated_at, now())
FROM public.profile_contacts
ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS profile_contacts_phone_unique_idx
  ON public.profile_contacts (phone_number);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'check_profile_contacts_indian_mobile'
      AND conrelid = 'public.profile_contacts'::regclass
  ) THEN
    ALTER TABLE public.profile_contacts
      ADD CONSTRAINT check_profile_contacts_indian_mobile
      CHECK (phone_number ~ '^[6-9][0-9]{9}$'
             AND phone_number !~ '^([0-9])\1{9}$');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 8d. Claim guard trigger: format + reuse cooldown + change cap.
-- Re-saving your own current number is always allowed (upsert path).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_profile_contact_claim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  normalized text := loop_private.normalize_indian_mobile(NEW.phone_number);
  caller uuid := (SELECT auth.uid());
  distinct_claims int;
BEGIN
  IF normalized IS NULL THEN
    RAISE EXCEPTION 'Enter a valid 10-digit Indian mobile number (starting with 6, 7, 8 or 9). Loop cannot verify the number is yours, so it must at least be a real-looking mobile number.';
  END IF;
  NEW.phone_number := normalized;

  -- Same account re-saving the same number: no new claim.
  IF TG_OP = 'UPDATE' AND OLD.user_id = NEW.user_id
     AND OLD.phone_number = normalized THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.profile_contacts pc
    WHERE pc.user_id = NEW.user_id AND pc.phone_number = normalized
  ) THEN
    RETURN NEW;
  END IF;

  -- Service-role/restore writes (no client identity) skip the caps;
  -- format validation above still applies.
  IF caller IS NULL OR caller = '00000000-0000-0000-0000-000000000000'::uuid THEN
    INSERT INTO loop_private.phone_claim_history (phone_number, user_id)
    VALUES (normalized, NEW.user_id)
    ON CONFLICT DO NOTHING;
    RETURN NEW;
  END IF;

  -- A number another account claimed in the last 30 days cannot be
  -- claimed here: stops one fake number being passed account to
  -- account, and a harvested-then-abandoned number being recycled.
  IF EXISTS (
    SELECT 1 FROM loop_private.phone_claim_history h
    WHERE h.phone_number = normalized
      AND h.user_id <> NEW.user_id
      AND h.claimed_at > now() - interval '30 days'
  ) THEN
    RAISE EXCEPTION 'That number was recently used by another Loop account, so it cannot be claimed here yet. Use your own number.';
  END IF;

  -- At most 3 different numbers per account per 30 days: rotating
  -- fake numbers to keep harvesting is capped.
  SELECT count(DISTINCT h.phone_number) INTO distinct_claims
  FROM loop_private.phone_claim_history h
  WHERE h.user_id = NEW.user_id
    AND h.claimed_at > now() - interval '30 days'
    AND h.phone_number <> normalized;
  IF distinct_claims >= 3 THEN
    RAISE EXCEPTION 'Too many different phone numbers on this account in the last 30 days. Keep your current number or try again later.';
  END IF;

  INSERT INTO loop_private.phone_claim_history (phone_number, user_id)
  VALUES (normalized, NEW.user_id)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_profile_contact_claim()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_profile_contact_claim
  ON public.profile_contacts;
CREATE TRIGGER trg_guard_profile_contact_claim
  BEFORE INSERT OR UPDATE OF phone_number, user_id
  ON public.profile_contacts
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_contact_claim();

-- ---------------------------------------------------------------------------
-- 7c/8e. has_own_phone: caller-scoped, and only a plausible number
-- counts as "own number on file" for the sharing gate.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION loop_private.has_own_phone(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT loop_private.direct_rpc_probe('has_own_phone')
    AND ((SELECT auth.uid()) IS NULL
         OR (SELECT auth.uid()) = '00000000-0000-0000-0000-000000000000'::uuid
         OR p_user = (SELECT auth.uid()))
    AND EXISTS (
      SELECT 1 FROM public.profile_contacts pc
      WHERE pc.user_id = p_user
        AND loop_private.normalize_indian_mobile(pc.phone_number) IS NOT NULL
    );
$$;
REVOKE ALL ON FUNCTION loop_private.has_own_phone(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION loop_private.has_own_phone(uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6a. Female-only flip guard: also refuse a non-female host creating
-- a female-only ride (auto-enrolment would put him inside it).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_female_only_flip()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_female_only IS TRUE
     AND (TG_OP = 'INSERT' OR OLD.is_female_only IS DISTINCT FROM TRUE) THEN
    IF TG_OP = 'INSERT' AND NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW.creator_id AND p.gender = 'female'
    ) THEN
      RAISE EXCEPTION 'Only a host who has self-reported as female can create a female-only ride.';
    END IF;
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

-- ---------------------------------------------------------------------------
-- 6b. Capacity trigger restated with the post-lock female-only
-- re-check (join-vs-flip race). Everything else is unchanged from
-- the effective definition (waitlist promotion, status/expiry/ban,
-- offered-seat counting).
-- ---------------------------------------------------------------------------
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
  v_female_only boolean;
  v_count int;
BEGIN
  PERFORM loop_private.promote_waitlist(NEW.loop_id);

  SELECT participants_limit, status, expires_at, creator_id, is_female_only
  INTO v_limit, v_status, v_expires, v_creator, v_female_only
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
    -- Re-checked AFTER the ride-row lock: the members_insert RLS
    -- policy read is_female_only before this lock, so a host flip
    -- that committed while this join waited must still refuse a
    -- non-female joiner (and a waitlist claim, which inserts here).
    IF v_female_only IS TRUE AND NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW.user_id AND p.gender = 'female'
    ) THEN
      RAISE EXCEPTION 'This ride is female-only (based on self-reported gender).';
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

-- ---------------------------------------------------------------------------
-- 7d. Waitlist promotion checks block pairs between OTHER people
-- (waiter vs roster) and can be triggered by a host edit or a member
-- leaving, where the caller is not part of the pair. It raises the
-- internal flag for its own eligibility checks and restores it after.
-- ---------------------------------------------------------------------------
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
  v_prev_flag text := coalesce(
    current_setting('loop.internal_block_check', true), '');
BEGIN
  PERFORM set_config('loop.internal_block_check', '1', true);
  BEGIN
    SELECT participants_limit, status, expires_at
      INTO v_limit, v_status, v_expires
    FROM public.loops WHERE id = p_loop FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM set_config('loop.internal_block_check', v_prev_flag, true);
      RETURN;
    END IF;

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
      PERFORM set_config('loop.internal_block_check', v_prev_flag, true);
      RETURN;
    END IF;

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
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('loop.internal_block_check', v_prev_flag, true);
    RAISE;
  END;
  PERFORM set_config('loop.internal_block_check', v_prev_flag, true);
END;
$$;
REVOKE ALL ON FUNCTION loop_private.promote_waitlist(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION loop_private.promote_waitlist(uuid)
  TO service_role;
