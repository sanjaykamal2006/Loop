-- ==============================================================================
-- Migration: 20261124_shared_driver_adder_delete.sql
-- UX round, area E (drivers / fares / demand board):
--
-- 1. Shared-directory adder can delete their own entry.
--    Until now authenticated had no DELETE grant on shared_trusted_drivers
--    at all (20261121: "moderation is service-role only"), so a student who
--    added a driver could never take the listing down. This grants DELETE
--    with an owner-only RLS policy: a row is deletable only by the student
--    who added it (added_by = auth.uid()). Other students' DELETEs match
--    zero rows under RLS and change nothing; UPDATE stays revoked, so
--    entries still cannot be edited or unhidden by clients. Votes and
--    reports already reference the driver ON DELETE CASCADE (20261121), so
--    deleting an entry removes its votes/reports with it. Entries whose
--    adder account is gone (added_by IS NULL) remain service-role only.
--
-- 2. Private trusted drivers may be cabs.
--    The private list's own empty state already tells students to "save
--    auto, bike, or cab drivers you personally trust", but
--    trusted_vehicles_vehicle_type_check (20260901) only allowed
--    bike/auto/share_auto, so a cab driver could never actually be saved
--    and a cab filter could never match. Widen the CHECK to include 'cab'
--    (the value expected_fares already uses). The shared directory needs
--    no change here: its CHECK already allows 'car'.
--
-- Schema counts: 19 tables (unchanged), policies 48 -> 49
-- (shared_drivers_delete). Migrations 47 -> 48 in this chain
-- (20261123 was reserved during the UX round and never used; the
-- numbering gap is harmless).
-- All statements are idempotent / guarded for plain-Postgres CI rebuilds
-- and for production application.
-- ==============================================================================

-- 1. Owner-only delete on the shared directory -------------------------------
GRANT DELETE ON TABLE public.shared_trusted_drivers TO authenticated;

DROP POLICY IF EXISTS "shared_drivers_delete" ON public.shared_trusted_drivers;
CREATE POLICY "shared_drivers_delete" ON public.shared_trusted_drivers
  FOR DELETE TO authenticated
  USING (added_by = (SELECT auth.uid()));

-- UPDATE stays revoked for clients (entries are immutable once listed);
-- restated so this file is self-contained about the privilege surface.
REVOKE UPDATE ON TABLE public.shared_trusted_drivers FROM authenticated;

-- 2. Private trusted drivers: allow cabs --------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'trusted_vehicles_vehicle_type_check'
      AND conrelid = 'public.trusted_vehicles'::regclass
  ) THEN
    ALTER TABLE public.trusted_vehicles
      DROP CONSTRAINT trusted_vehicles_vehicle_type_check;
  END IF;
  ALTER TABLE public.trusted_vehicles
    ADD CONSTRAINT trusted_vehicles_vehicle_type_check
    CHECK (vehicle_type IN ('bike', 'auto', 'share_auto', 'cab'));
END $$;

NOTIFY pgrst, 'reload schema';
