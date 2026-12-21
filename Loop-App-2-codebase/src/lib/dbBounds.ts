/**
 * Client-side mirrors of the database bounds (20261116_v2_major_hardening
 * and the older quota trigger), plus mapping of known DB constraint /
 * trigger errors to specific user-facing messages.
 *
 * The DB remains the authority — these checks exist so the user gets a
 * precise message before (or instead of) a generic "please try again".
 */

/** Rides may be scheduled at most this many days ahead. */
export const MAX_ADVANCE_DAYS = 60;
/** Expected-fare entries per user (enforce_expected_fares_cap). */
export const MAX_EXPECTED_FARES_PER_USER = 20;
/** Community fare board page size (get_expected_fares LIMIT). */
export const FARE_BOARD_LIMIT = 200;
/** Expected fare range (check_expected_fares_fare_range). */
export const EXPECTED_FARE_MAX = 100000;
/** Fare location length cap (check_expected_fares_locations_len). */
export const FARE_LOCATION_MAX_LENGTH = 120;

/** YYYY-MM-DD for today + MAX_ADVANCE_DAYS in local time (date-input max). */
export function getMaxTravelDateStr(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + MAX_ADVANCE_DAYS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** True when a YYYY-MM-DD date is beyond today + MAX_ADVANCE_DAYS. */
export function isDateBeyondAdvanceLimit(dateStr: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  return dateStr > getMaxTravelDateStr(now);
}

/** True when a departure instant is more than MAX_ADVANCE_DAYS ahead. */
export function isDepartureBeyondAdvanceLimit(departure: Date, nowMs: number = Date.now()): boolean {
  return departure.getTime() > nowMs + MAX_ADVANCE_DAYS * 24 * 60 * 60 * 1000;
}

export const ADVANCE_LIMIT_MESSAGE = `Date is too far ahead — pick a date within the next ${MAX_ADVANCE_DAYS} days.`;

/**
 * Validate an expected-fare entry against the DB caps. Returns a specific
 * error message, or null when acceptable.
 */
export function validateExpectedFare(input: {
  fromLocation: string;
  toLocation: string;
  amount: number;
}): string | null {
  const from = input.fromLocation.trim();
  const to = input.toLocation.trim();
  if (!to) return "Please enter a destination";
  if (from.length > FARE_LOCATION_MAX_LENGTH || to.length > FARE_LOCATION_MAX_LENGTH) {
    return `Locations must be under ${FARE_LOCATION_MAX_LENGTH} characters.`;
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return "Please enter a valid fare amount";
  }
  if (input.amount > EXPECTED_FARE_MAX) {
    return `Fare is too high — the maximum is ₹${EXPECTED_FARE_MAX.toLocaleString("en-IN")}.`;
  }
  return null;
}

interface DbErrorLike {
  message?: string | null;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
}

// Known DB messages (trigger RAISEs) and constraint names, mapped to the
// specific thing the user can fix. Order matters: first match wins.
const KNOWN_DB_ERRORS: readonly (readonly [RegExp, string])[] = [
  [/departure time is too far in the future/i, ADVANCE_LIMIT_MESSAGE],
  [/ride expiry is too far in the future/i, ADVANCE_LIMIT_MESSAGE],
  [/others have joined this ride plan/i, "Others have joined this plan, so it can't be deleted."],
  [/too many expected-fare entries posted in the last 24 hours/i, "Too many fare entries posted or edited in the last 24 hours. Please try again later."],
  [/too many expected-fare entries/i, `Too many expected-fare entries (max ${MAX_EXPECTED_FARES_PER_USER}). Delete an old one first.`],
  [/check_expected_fares_fare_range/i, `Fare must be between ₹1 and ₹${EXPECTED_FARE_MAX.toLocaleString("en-IN")}.`],
  [/check_expected_fares_locations_len/i, `Locations must be 1–${FARE_LOCATION_MAX_LENGTH} characters.`],
  [/check_expected_fares_vehicle_type/i, "That vehicle type isn't supported for fares."],
  [/check_loops_status_valid|check_loops_expires_bounded/i, "This ride's schedule isn't valid anymore — pick a new date and time."],
  [/passenger capacity must be between 1 and 10/i, "Passenger capacity must be between 1 and 10."],
  [/total fare must be between 0 and 20000/i, "Total fare must be between ₹0 and ₹20,000."],
  [/destination cannot be empty/i, "Destination is required"],
  [/more than 5 active rides/i, "You already have 5 active rides — finish or cancel one first."],
  [/cannot reopen this female-only ride/i, "Can't reopen this female-only ride while members who have not self-reported as female are enrolled."],
  [/cannot switch this ride to female-only/i, "Can't switch this ride to female-only while members who have not self-reported as female are enrolled."],
  [/this ride has already expired/i, "This ride has already expired. Edit its departure time before reopening it."],
  [/too many rides (joined|created) in the last 24 hours/i, "Too many rides in the last 24 hours. Please try again later."],
];

/**
 * Map a Supabase/Postgres error to a specific user message when it is a
 * known bound/constraint failure; otherwise return the caller's fallback.
 * Accepts an error object, a raw message string, or null/undefined.
 */
export function mapDbConstraintError(
  error: DbErrorLike | string | null | undefined,
  fallback: string
): string {
  const text =
    typeof error === "string"
      ? error
      : [error?.message, error?.details, error?.hint].filter(Boolean).join(" ");
  if (!text) return fallback;
  for (const [pattern, message] of KNOWN_DB_ERRORS) {
    if (pattern.test(text)) return message;
  }
  return fallback;
}
