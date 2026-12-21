import { describe, it, expect } from "vitest";
import {
  sharedDriverRatingLabel,
  validateSharedDriverInput,
  normalizePlateNumber,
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
    ).toBe("4 of 5 students recommend");
    expect(
      sharedDriverRatingLabel({ upvotes: 9, vote_count: 12, rating_percent: 75 })
    ).toBe("9 of 12 students recommend");
  });
});

describe("validateSharedDriverInput", () => {
  const valid = {
    driverName: "Raju",
    vehicleType: "auto",
    plateNumber: "ap 39-ab 1234",
  };

  it("accepts name + vehicle + plate and normalizes the plate", () => {
    const result = validateSharedDriverInput(valid);
    expect(result).toEqual({
      ok: true,
      value: {
        driver_name: "Raju",
        vehicle_type: "auto",
        plate_number: "AP39AB1234",
      },
    });
    // No phone anywhere in the payload.
    if (result.ok) {
      expect(Object.keys(result.value)).not.toContain("phone_number");
    }
  });

  it("requires name, vehicle type and plate", () => {
    expect(validateSharedDriverInput({ ...valid, driverName: "  " }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, vehicleType: "" }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, vehicleType: "car" }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, plateNumber: "" }).ok).toBe(false);
    expect(validateSharedDriverInput({ ...valid, plateNumber: "AB1" }).ok).toBe(false);
  });

  it("rejects phone numbers smuggled into name or plate", () => {
    const byName = validateSharedDriverInput({
      ...valid,
      driverName: "Raju 9876543210",
    });
    expect(byName.ok).toBe(false);
    if (!byName.ok) expect(byName.error).toMatch(/phone numbers aren't published/);

    const byPlate = validateSharedDriverInput({
      ...valid,
      plateNumber: "9876543210",
    });
    expect(byPlate.ok).toBe(false);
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

describe("normalizePlateNumber", () => {
  it("uppercases and strips separators", () => {
    expect(normalizePlateNumber("ap-39 ab 1234")).toBe("AP39AB1234");
  });
});
