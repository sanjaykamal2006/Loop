import { describe, it, expect } from "vitest";
import { normalizeIndianMobile, indianMobileError } from "@/lib/phoneNumber";

describe("normalizeIndianMobile (FRESH5 major 8, mirrors DB trigger)", () => {
  it("accepts and normalizes plausible mobiles", () => {
    expect(normalizeIndianMobile("9812345670")).toBe("9812345670");
    expect(normalizeIndianMobile("+91 98123 45670")).toBe("9812345670");
    expect(normalizeIndianMobile("09812345670")).toBe("9812345670");
    expect(normalizeIndianMobile("00919812345670")).toBe("9812345670");
    expect(normalizeIndianMobile("6123456789")).toBe("6123456789");
  });

  it("rejects fakes and implausible numbers", () => {
    for (const fake of [
      "1234567890",
      "9876543210",
      "9999999999",
      "6666666666",
      "5876543210",
      "12345",
      "98123456789",
      "abcdefghij",
      "",
    ]) {
      expect(normalizeIndianMobile(fake)).toBeNull();
    }
  });

  it("error copy is honest about unverified ownership", () => {
    expect(indianMobileError("")).toBeNull();
    expect(indianMobileError("9812345670")).toBeNull();
    expect(indianMobileError("1234567890")).toMatch(/cannot verify/i);
  });
});
