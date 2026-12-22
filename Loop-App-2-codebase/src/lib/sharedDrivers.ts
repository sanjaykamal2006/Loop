/**
 * Shared driver directory — pure helpers (validation + rating display).
 *
 * DB CONTRACT (migration 20261124_shared_driver_adder_delete.sql, on top
 * of 20261122_shared_driver_phone.sql and 20261121_round5_decisions.sql):
 *   - table `shared_trusted_drivers`
 *       id, driver_name (1-80 chars, no 10+-digit run), vehicle_type
 *       ('bike' | 'auto' | 'share_auto' | 'car' — 'car' is labelled "Cab"
 *       in the UI), phone_number (required;
 *       phone_normalized is a generated column — digits only, +91/0091/0
 *       prefixes stripped — UNIQUE, so one listing per number however it
 *       is typed), added_by, is_hidden (moderation), created_at.
 *       The phone number IS shown to signed-in Loop members so they can call
 *       the driver; the add form says to only add drivers who agreed to
 *       share their number with signed-in Loop members.
 *   - rpc `add_shared_trusted_driver(p_driver_name, p_vehicle_type,
 *     p_phone_number)` -> { id, created }: created=false when the
 *     normalized phone is already listed (dedupe instead of an error,
 *     votes preserved). Add cap 5/day.
 *   - rpc `get_shared_trusted_drivers()` -> directory rows (see SharedDriver).
 *     rating_percent is NULL until vote_count >= 5, counting only votes
 *     from accounts at least 7 days old (20261136; younger votes are kept
 *     and start counting once the account is old enough). Note the raw
 *     upvotes/downvotes/vote_count/rating_percent are NULL below 5 votes;
 *     the UI must not display them below the threshold (rating label below).
 *   - table `shared_driver_votes`
 *       driver_id, voter_id, vote smallint (1 = recommend, -1 = don't),
 *       PK (driver_id, voter_id) — one vote per member, changeable via
 *       upsert on conflict (driver_id, voter_id). Own votes only readable.
 *   - table `shared_driver_reports`
 *       driver_id, reporter_id, reason (null or 1-500 chars),
 *       UNIQUE (driver_id, reporter_id) — one report per member per
 *       driver. Insert-only for members; reviewed via service role.
 *   - report: the first report hides the listing immediately pending
 *       review (20261127); the adder still sees their own hidden listing
 *       (is_hidden) in the directory RPC so they can delete it.
 *   - delete: the member who added an entry can always delete it, even
 *       when reported/hidden (direct table DELETE; RLS policy
 *       shared_drivers_delete requires added_by = auth.uid()). Since
 *       20261136 deletion tombstones the number's history privately:
 *       re-adding the same number (by anyone) restores its votes and
 *       reports and re-hides it if it was hidden/reported, so deleting
 *       cannot scrub a listing's history. Entries are not editable by
 *       clients (no UPDATE grant, no direct SELECT of name/phone).
 */

import { sanitizeIndianPhoneNumber } from "./utils";

export const MIN_VOTES_TO_SHOW_RATING = 5;

export const SHARED_DRIVER_VEHICLE_TYPES = ["auto", "bike", "share_auto", "car"] as const;
export type SharedDriverVehicleType =
  (typeof SHARED_DRIVER_VEHICLE_TYPES)[number];

/** One row of get_shared_trusted_drivers(). */
export interface SharedDriver {
  id: string;
  driver_name: string;
  vehicle_type: string;
  /** Canonical 10-digit Indian mobile, shown to signed-in Loop members. */
  phone_number: string;
  phone_normalized?: string;
  is_mine?: boolean;
  /** Adder may always delete their own listing (DB-enforced). */
  can_delete?: boolean;
  /** True only on the adder's own listing hidden after a report. */
  is_hidden?: boolean;
  created_at?: string | null;
  upvotes: number | null;
  downvotes: number | null;
  vote_count: number | null;
  /** Null until MIN_VOTES_TO_SHOW_RATING votes. */
  rating_percent: number | null;
  /** Caller's own vote: 1 = recommend, -1 = don't, null = none yet. */
  my_vote: number | null;
}

export const SHARED_DRIVER_SELF_REPORTED_LABEL =
  "Self-reported by Loop users — not verified by Loop";

/**
 * Rating line for a directory card. Counts are shown only at/above the
 * threshold; below it the card says so plainly instead of implying a
 * rating from one or two votes (counts are null in the payload below threshold).
 */
export function sharedDriverRatingLabel(
  driver: Pick<SharedDriver, "upvotes" | "vote_count" | "rating_percent">
): string {
  if (
    driver.rating_percent === null ||
    driver.vote_count === null ||
    driver.upvotes === null ||
    driver.vote_count < MIN_VOTES_TO_SHOW_RATING
  ) {
    return "Not enough ratings yet";
  }
  return `${driver.upvotes} of ${driver.vote_count} Loop members recommend`;
}

/**
 * Canonical 10-digit form of an Indian mobile as typed/pasted
 * ("+91 98765 43210", "09876543210" -> "9876543210"), same normalization
 * the private trusted-driver flow uses. Returns fewer digits for
 * incomplete input; validity is isValidSharedDriverPhone's job.
 */
export function normalizeSharedDriverPhone(raw: string): string {
  return sanitizeIndianPhoneNumber(raw);
}

/** True for a canonical 10-digit Indian mobile (starts 6-9), matching the DB CHECK. */
export function isValidSharedDriverPhone(raw: string): boolean {
  return /^[6-9]\d{9}$/.test(normalizeSharedDriverPhone(raw));
}

/**
 * True when free text carries a phone-number-looking run of digits. The
 * phone has its own field now; the name guard stays so a second number
 * can't be smuggled into the name (mirrors the DB name CHECK).
 */
export function containsPhoneLikeDigits(text: string): boolean {
  const digitsOnly = text.replace(/[\s\-()+]/g, "");
  return /\d{10,}/.test(digitsOnly);
}

export interface SharedDriverInput {
  driverName: string;
  vehicleType: string;
  phoneNumber: string;
}

export type SharedDriverValidation =
  | {
      ok: true;
      value: {
        driver_name: string;
        vehicle_type: SharedDriverVehicleType;
        phone_number: string;
      };
    }
  | { ok: false; error: string };

/**
 * Validate an add-driver submission against the DB constraints. The phone
 * number is required and shown to signed-in Loop members; it is also the
 * dedupe identity, so the same number can't be listed twice.
 */
export function validateSharedDriverInput(
  input: SharedDriverInput
): SharedDriverValidation {
  const name = input.driverName.trim().replace(/\s+/g, " ");
  if (name.length < 1) {
    return { ok: false, error: "Enter the driver's name." };
  }
  if (name.length > 80) {
    return { ok: false, error: "Driver name is too long (80 characters max)." };
  }
  if (containsPhoneLikeDigits(name)) {
    return {
      ok: false,
      error: "Don't put a phone number in the name — use the phone number field.",
    };
  }
  if (
    !(SHARED_DRIVER_VEHICLE_TYPES as readonly string[]).includes(
      input.vehicleType
    )
  ) {
    return { ok: false, error: "Pick a vehicle type." };
  }
  const phone = normalizeSharedDriverPhone(input.phoneNumber);
  if (!/^[6-9]\d{9}$/.test(phone)) {
    return {
      ok: false,
      error: "Enter the driver's 10-digit mobile number — signed-in Loop members use it to call the driver.",
    };
  }
  return {
    ok: true,
    value: {
      driver_name: name,
      vehicle_type: input.vehicleType as SharedDriverVehicleType,
      phone_number: phone,
    },
  };
}
