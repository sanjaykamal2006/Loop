import { describe, expect, it } from "vitest";
import { splitFare, splitFareLabel } from "@/lib/fareSplit";

describe("splitFare", () => {
  it("splits ₹100 three ways exactly (no ceil over-collection)", () => {
    const shares = splitFare(100, 3);
    expect(shares).toEqual([34, 33, 33]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("splits evenly when divisible", () => {
    expect(splitFare(99, 3)).toEqual([33, 33, 33]);
    expect(splitFare(200, 4)).toEqual([50, 50, 50, 50]);
  });

  it("always sums exactly to the total", () => {
    for (const total of [1, 7, 50, 101, 333, 1000]) {
      for (const count of [1, 2, 3, 4, 5, 6, 7]) {
        const shares = splitFare(total, count);
        expect(shares).toHaveLength(count);
        expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
        expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("handles degenerate inputs", () => {
    expect(splitFare(100, 0)).toEqual([100]);
    expect(splitFare(0, 3)).toEqual([0, 0, 0]);
    expect(splitFare(-50, 2)).toEqual([0, 0]);
  });
});

describe("splitFareLabel", () => {
  it("labels uneven splits honestly", () => {
    expect(splitFareLabel(100, 3)).toBe("₹34 + ₹33 × 2");
    expect(splitFareLabel(101, 3)).toBe("₹34 × 2 + ₹33");
    expect(splitFareLabel(10, 4)).toBe("₹3 × 2 + ₹2 × 2");
  });

  it("labels even splits and solo fares", () => {
    expect(splitFareLabel(99, 3)).toBe("₹33 each");
    expect(splitFareLabel(100, 1)).toBe("₹100");
  });
});
