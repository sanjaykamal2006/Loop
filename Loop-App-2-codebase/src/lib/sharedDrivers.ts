/**
 * Shared driver directory — pure helpers (validation + rating display).
 *
 * DB CONTRACT (migration 20261121_round5_decisions.sql):
 *   - table `shared_trusted_drivers`
 *       id, driver_name (1-80 chars), vehicle_type
 *       ('bike' | 'auto' | 'share_auto'), plate_number (required;
 *       plate_normalized is a generated column, UNIQUE — one listing per
 *       plate), added_by, is_hidden (moderation), created_at.
 *       NO phone column exists, so none can be published.
 *   - rpc `add_shared_trusted_driver(p_driver_name, p_vehicle_type,
 *     p_plate_number)` -> { id, created }: created=false when the plate is
 *     already listed (dedupe instead of an error). Add cap 5/day.
 *   - rpc `get_shared_trusted_drivers()` -> directory rows (see SharedDriver).
 *     rating_percent is NULL until vote_count >= 5. Note the raw
 *     upvotes/downvotes/vote_count/rating_percent are NULL below 5 votes;
 *     the UI must not display them below the threshold (rating label below).
 *   - table `shared_driver_votes`
 *       driver_id, voter_id, vote smallint (1 = recommend, -1 = don't),
 *       PK (driver_id, voter_id) — one vote per student, changeable via
 *       upsert on conflict (driver_id, voter_id). Own votes only readable.
 *   - table `shared_driver_reports`
 *       driver_id, reporter_id, reason (null or 1-500 chars),
 *       UNIQUE (driver_id, reporter_id) — one report per student per
 *       driver. Insert-only for students; reviewed via service role.
 */

export const MIN_VOTES_TO_SHOW_RATING = 5;

export const SHARED_DRIVER_VEHICLE_TYPES = ["auto", "bike", "share_auto"] as const;
export type SharedDriverVehicleType =
  (typeof SHARED_DRIVER_VEHICLE_TYPES)[number];

/** One row of get_shared_trusted_drivers(). */
export interface SharedDriver {
  id: string;
  driver_name: string;
  vehicle_type: string;
  plate_number: string;
  plate_normalized?: string;
  added_by?: string | null;
  is_mine?: boolean;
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
  return `${driver.upvotes} of ${driver.vote_count} students recommend`;
}

/** Uppercase alphanumeric plate, spaces/hyphens stripped ("ap 39-ab 1234" -> "AP39AB1234"). */
export function normalizePlateNumber(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * True when free text carries a phone-number-looking run of digits. The
 * directory publishes name + vehicle/plate only; without this, the name
 * field is a trivial way to publish a driver's phone number anyway.
 */
export function containsPhoneLikeDigits(text: string): boolean {
  const digitsOnly = text.replace(/[\s\-()+]/g, "");
  return /\d{10,}/.test(digitsOnly);
}

export interface SharedDriverInput {
  driverName: string;
  vehicleType: string;
  plateNumber: string;
}

export type SharedDriverValidation =
  | {
      ok: true;
      value: {
        driver_name: string;
        vehicle_type: SharedDriverVehicleType;
        plate_number: string;
      };
    }
  | { ok: false; error: string };

/**
 * Validate an add-driver submission against the DB constraints. There is
 * deliberately no phone field: directory entries are name + vehicle/plate
 * only, and phone numbers are not published.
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
      error:
        "Don't put a phone number in the name — phone numbers aren't published in the shared directory.",
    };
  }
  if (
    !(SHARED_DRIVER_VEHICLE_TYPES as readonly string[]).includes(
      input.vehicleType
    )
  ) {
    return { ok: false, error: "Pick a vehicle type." };
  }
  const plate = normalizePlateNumber(input.plateNumber);
  if (plate.length < 4 || plate.length > 15) {
    return {
      ok: false,
      error:
        "Enter the plate number (like AP39AB1234) — it stops the same driver being listed twice.",
    };
  }
  if (containsPhoneLikeDigits(plate)) {
    return {
      ok: false,
      error:
        "That looks like a phone number, not a plate — phone numbers aren't published in the shared directory.",
    };
  }
  return {
    ok: true,
    value: {
      driver_name: name,
      vehicle_type: input.vehicleType as SharedDriverVehicleType,
      plate_number: plate,
    },
  };
}
