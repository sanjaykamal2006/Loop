import { describe, it, expect } from "vitest";
import { textHasPhoneOrEmail, validateProfileNameBio } from "@/lib/profilePii";
import { REPORT_HONEST_COPY, BLOCK_HONEST_COPY } from "@/lib/trust";
import { WAITLIST_COPY } from "@/lib/waitlist";

describe("profilePii (decision 4)", () => {
  it("rejects phone-like runs and emails in name/bio", () => {
    expect(textHasPhoneOrEmail("call 9876543210")).toBe(true);
    expect(textHasPhoneOrEmail("+91 98765 43210")).toBe(true);
    expect(textHasPhoneOrEmail("98-765-432-10")).toBe(true);
    expect(textHasPhoneOrEmail("mail a@b.com")).toBe(true);
    expect(validateProfileNameBio({ displayName: "Sanjay 9876543210" })).toMatch(/phone number or email/);
    expect(validateProfileNameBio({ bio: "reach me at x@y.in" })).toMatch(/phone number or email/);
  });
  it("allows ordinary names, reg-like text and short numbers", () => {
    expect(textHasPhoneOrEmail("Sanjay Kamal")).toBe(false);
    expect(textHasPhoneOrEmail("24MIC7130")).toBe(false);
    expect(textHasPhoneOrEmail("hostel block 4, room 212")).toBe(false);
    expect(validateProfileNameBio({ displayName: "Sanjay", bio: "rides to station" })).toBeNull();
    expect(validateProfileNameBio({})).toBeNull();
  });
});

describe("tomorrow-round honest copy", () => {
  it("report copy states co-rider, 30 days, undo, 5-reporter warning", () => {
    expect(REPORT_HONEST_COPY).toMatch(/only co-riders/i);
    expect(REPORT_HONEST_COPY).toMatch(/30 days/i);
    expect(REPORT_HONEST_COPY).toMatch(/undo/i);
    expect(REPORT_HONEST_COPY).toMatch(/5 different co-riders/i);
  });
  it("block copy states secrecy and fare/push separation", () => {
    expect(BLOCK_HONEST_COPY).toMatch(/no way to confirm/i);
    expect(BLOCK_HONEST_COPY).toMatch(/fare-board/i);
    expect(BLOCK_HONEST_COPY).toMatch(/push notifications/i);
  });
  it("waitlist copy states 15-minute hold", () => {
    expect(WAITLIST_COPY).toMatch(/15 minutes/i);
  });
});
