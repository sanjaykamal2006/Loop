import { describe, it, expect } from "vitest";
import {
  getNameInitials,
  formatGroupedPhone,
} from "@/lib/nameInitials";

describe("getNameInitials", () => {
  it("uses first + last word initials, matching the displayed name", () => {
    expect(getNameInitials("Sanjay Kamal")).toBe("SK");
    expect(getNameInitials("Rahul Sharma")).toBe("RS");
    expect(getNameInitials("  priya   nair  ")).toBe("PN");
  });

  it("single-word name yields one letter, not the first two letters", () => {
    expect(getNameInitials("Sanjay")).toBe("S");
  });

  it("falls back for empty names", () => {
    expect(getNameInitials("")).toBe("U");
    expect(getNameInitials(null)).toBe("U");
    expect(getNameInitials(undefined)).toBe("U");
  });
});

describe("formatGroupedPhone", () => {
  it("groups a 10-digit number 5+5", () => {
    expect(formatGroupedPhone("9876543210")).toBe("98765 43210");
    expect(formatGroupedPhone("+91 9876543210")).toBe("98765 43210");
    expect(formatGroupedPhone("09876543210")).toBe("98765 43210");
  });
});
