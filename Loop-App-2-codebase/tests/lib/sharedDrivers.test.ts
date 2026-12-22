import { describe, it, expect } from "vitest";
import {
  sharedDriverRatingLabel,
  validateSharedDriverInput,
  normalizeSharedDriverPhone,
  isValidSharedDriverPhone,
  MIN_VOTES_TO_SHOW_RATING,
} from "@/lib/sharedDrivers";

describe("sharedDriverRatingLabel", () => {
  it("hides the rating below the vote threshold", () => {
    expect(
      sharedDriverRatingLabel({ upvotes: 4, vote_count: 4, rating_percent: null })
    ).toBe("Not enough ratings yet");
    // Even if a percent somehow arrives early, counts stay hidden.
    expect(
      sharedDriverRatingLabel({ upvotes: 1, vote_count: 1, rating_percent: 100 })
    ).toBe("Not enough ratings yet");
    expect(
      sharedDriverRatingLabel({ upvotes: 0, vote_count: 0, rating_percent: null })
    ).toBe("Not enough ratings yet");
  });

  it("shows X of Y at and above the threshold", () => {
    expect(MIN_VOTES_TO_SHOW_RATING).toBe(5);
    expect(
      sharedDriverRatingLabel({ upvotes: 4, vote_count: 5, rating_percent: 80 })
    ).toBe("4 of 5 Loop members recommend");
    expect(
      sharedDriverRatingLabel({ upvotes: 9, vote_count: 12, rating_percent: 75 })
    ).toBe("9 of 12 Loop members recommend");
  });
});

describe("validateSharedDriverInput", () => {
  const valid = {
    driverName: "Raju",
    vehicleType: "auto",
    phoneNumber: "+91 98765 43210",
  };

  it("accepts name + vehicle + phone and normalizes the phone", () => {
    const result = validateSharedDriverInput(valid);
    expect(result).toEqual({
      ok: true,
      value: {
        driver_name: "Raju",
        vehicle_type: "auto",
        phone_number: "9876543210",
      },
    });
  });

  it("normalizes +91 / 0 / spaces variants to the same number", () => {
    for (const variant of [
      "9876543210",
      "+91 98765 43210",
      "+91-98765-43210",
      "91 98765 43210",
      "09876543210",
      "0 98765 43210",
    ]) {
      const result = validateSharedDriverInput({ ...valid, phoneNumber: variant });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.phone_number).toBe("9876543210");
    }
  });

  it("requires name, vehicle type and a valid Indian mobile", () => {
    expect(validateSharedDriverInput({ ...valid, driverName: "  " }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, vehicleType: "" }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, vehicleType: "car" }).ok).toBe(true); // cab
    expect(validateSharedDriverInput({ ...valid, vehicleType: "truck" }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, phoneNumber: "" }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, phoneNumber: "98765" }).ok).toBe(false);
    // 10 digits but not an Indian mobile (must start 6-9, matching the DB CHECK).
    expect(validateSharedDriverInput({ ...valid, phoneNumber: "1234567890" }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, phoneNumber: "5876543210" }).ok).toBe(false);
  });

  it("rejects a phone number smuggled into the name (phone has its own field)", () => {
    const byName = validateSharedDriverInput({
      ...valid,
      driverName: "Raju 9876543210",
    });
    expect(byName.ok).toBe(false);
    if (!byName.ok) expect(byName.error).toMatch(/use the phone number field/);
  });

  it("enforces the DB name length", () => {
    expect(
      validateSharedDriverInput({ ...valid, driverName: "x".repeat(81) }).ok
    ).toBe(false);
    expect(
      validateSharedDriverInput({ ...valid, driverName: "x".repeat(80) }).ok
    ).toBe(true);
  });
});

describe("normalizeSharedDriverPhone / isValidSharedDriverPhone", () => {
  it("strips prefixes and separators", () => {
    expect(normalizeSharedDriverPhone("+91 98765 43210")).toBe("9876543210");
    expect(normalizeSharedDriverPhone("09876543210")).toBe("9876543210");
    expect(normalizeSharedDriverPhone("98765 43210")).toBe("9876543210");
  });

  it("validates Indian mobiles only", () => {
    expect(isValidSharedDriverPhone("9876543210")).toBe(true);
    expect(isValidSharedDriverPhone("+91 87654 32109")).toBe(true);
    expect(isValidSharedDriverPhone("1234567890")).toBe(false);
    expect(isValidSharedDriverPhone("98765")).toBe(false);
    expect(isValidSharedDriverPhone("")).toBe(false);
  });
});
