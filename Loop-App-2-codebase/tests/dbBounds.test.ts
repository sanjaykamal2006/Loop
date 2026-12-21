import { describe, expect, it } from "vitest";
import {
  getMaxTravelDateStr,
  isDateBeyondAdvanceLimit,
  isDepartureBeyondAdvanceLimit,
  mapDbConstraintError,
  validateExpectedFare,
  validateRideWantDestination,
} from "@/lib/dbBounds";

describe("advance-date bound (today + 60)", () => {
  it("computes the max travel date in local time", () => {
    expect(getMaxTravelDateStr(new Date(2026, 11, 21))).toBe("2027-02-19");
    expect(getMaxTravelDateStr(new Date(2026, 0, 31))).toBe("2026-04-01");
  });

  it("flags dates beyond the limit, allows the boundary", () => {
    const now = new Date(2026, 11, 21, 12, 0);
    expect(isDateBeyondAdvanceLimit("2027-02-19", now)).toBe(false);
    expect(isDateBeyondAdvanceLimit("2027-02-20", now)).toBe(true);
    expect(isDateBeyondAdvanceLimit("not-a-date", now)).toBe(false);
  });

  it("flags departure instants more than 60 days ahead", () => {
    const now = Date.UTC(2026, 11, 21);
    expect(isDepartureBeyondAdvanceLimit(new Date(now + 60 * 86400000), now)).toBe(false);
    expect(isDepartureBeyondAdvanceLimit(new Date(now + 61 * 86400000), now)).toBe(true);
  });
});

describe("validateRideWantDestination mirrors check_ride_intents_destination_key", () => {
  it("accepts ordinary destinations", () => {
    expect(validateRideWantDestination("Vijayawada Railway Station")).toBeNull();
    expect(validateRideWantDestination("Gate 2")).toBeNull();
  });

  it("rejects empty, over-long, @ and phone-like destinations", () => {
    expect(validateRideWantDestination("  ")).toMatch(/required/i);
    expect(validateRideWantDestination("x".repeat(81))).toMatch(/too long/i);
    expect(validateRideWantDestination("mail me at a@b.com")).toMatch(/@/);
    expect(validateRideWantDestination("call 9876543210")).toMatch(/phone/i);
    expect(validateRideWantDestination("1234567")).toMatch(/phone/i);
  });
});

describe("validateExpectedFare mirrors expected_fares caps", () => {
  it("accepts a normal fare", () => {
    expect(
      validateExpectedFare({ fromLocation: "Campus", toLocation: "Airport", amount: 400 })
    ).toBeNull();
  });

  it("rejects missing destination, bad amount, over-cap amount, long locations", () => {
    expect(validateExpectedFare({ fromLocation: "Campus", toLocation: " ", amount: 100 })).toMatch(
      /destination/i
    );
    expect(validateExpectedFare({ fromLocation: "Campus", toLocation: "Airport", amount: NaN })).toMatch(
      /valid fare/i
    );
    expect(validateExpectedFare({ fromLocation: "Campus", toLocation: "Airport", amount: 0 })).toMatch(
      /valid fare/i
    );
    expect(
      validateExpectedFare({ fromLocation: "Campus", toLocation: "Airport", amount: 100001 })
    ).toMatch(/maximum/i);
    expect(
      validateExpectedFare({ fromLocation: "x".repeat(121), toLocation: "Airport", amount: 100 })
    ).toMatch(/characters/i);
  });
});

describe("mapDbConstraintError", () => {
  const fallback = "Failed. Please try again.";

  it("maps known trigger messages to specific toasts", () => {
    expect(
      mapDbConstraintError(
        { message: "Departure time is too far in the future (max 60 days ahead)." },
        fallback
      )
    ).toMatch(/within the next 60 days/);
    expect(
      mapDbConstraintError({ message: "Too many active ride wants (max 20). Remove an old one first." }, fallback)
    ).toMatch(/max 20/);
    expect(
      mapDbConstraintError(
        { message: "Too many expected-fare entries (max 20). Delete an old one first." },
        fallback
      )
    ).toMatch(/max 20/);
    // Round-4: daily post/edit caps and the creator-delete guard get
    // their own honest toasts, not the row-cap message.
    expect(
      mapDbConstraintError(
        { message: "Too many expected-fare entries posted in the last 24 hours (edits count too). Please try again later." },
        fallback
      )
    ).toMatch(/posted or edited in the last 24 hours/);
    expect(
      mapDbConstraintError(
        { message: "Too many ride wants posted in the last 24 hours (edits count too). Please try again later." },
        fallback
      )
    ).toMatch(/posted or edited in the last 24 hours/);
    expect(
      mapDbConstraintError(
        { message: "Others have joined this ride plan, so it can't be deleted." },
        fallback
      )
    ).toMatch(/can't be deleted/);
    expect(
      mapDbConstraintError({ message: "You cannot have more than 5 active rides at the same time" }, fallback)
    ).toMatch(/5 active rides/);
    expect(
      mapDbConstraintError({ message: "Passenger capacity must be between 1 and 10" }, fallback)
    ).toMatch(/capacity/);
  });

  it("maps known constraint names", () => {
    expect(
      mapDbConstraintError(
        { message: 'new row violates check constraint "check_ride_intents_destination_key"' },
        fallback
      )
    ).toMatch(/destination/i);
    expect(
      mapDbConstraintError(
        { message: 'violates check constraint "check_expected_fares_fare_range"' },
        fallback
      )
    ).toMatch(/Fare must be/);
    expect(
      mapDbConstraintError(
        { message: 'violates check constraint "check_expected_fares_locations_len"' },
        fallback
      )
    ).toMatch(/Locations/);
  });

  it("falls back for unknown errors and empty input", () => {
    expect(mapDbConstraintError({ message: "network down" }, fallback)).toBe(fallback);
    expect(mapDbConstraintError(null, fallback)).toBe(fallback);
    expect(mapDbConstraintError(undefined, fallback)).toBe(fallback);
    expect(mapDbConstraintError("", fallback)).toBe(fallback);
  });
});
