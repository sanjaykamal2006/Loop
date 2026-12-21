import { describe, it, expect } from "vitest";
import {
  REPORT_CATEGORIES,
  REPORT_HONEST_COPY,
  BLOCK_HONEST_COPY,
  isReportCategory,
  mapTrustError,
  validateReportInput,
} from "@/lib/trust";
import { mapJoinLoopError } from "@/lib/rideState";

describe("report categories and validation", () => {
  it("offers fixed categories including an escape hatch", () => {
    const ids = REPORT_CATEGORIES.map((c) => c.id);
    expect(ids).toContain("harassment");
    expect(ids).toContain("unsafe");
    expect(ids).toContain("other");
    expect(new Set(ids).size).toBe(ids.length);
    expect(isReportCategory("harassment")).toBe(true);
    expect(isReportCategory("rude")).toBe(false);
  });

  it("requires a category and caps the note at 500 chars", () => {
    expect(validateReportInput({ category: "" })).toMatch(/pick a reason/i);
    expect(validateReportInput({ category: "unsafe" })).toBeNull();
    expect(validateReportInput({ category: "unsafe", note: "x".repeat(500) })).toBeNull();
    expect(validateReportInput({ category: "unsafe", note: "x".repeat(501) })).toMatch(/500/);
  });

  it("copy promises manual review only, no guaranteed action", () => {
    expect(REPORT_HONEST_COPY).toMatch(/review.*manually/i);
    expect(REPORT_HONEST_COPY).toMatch(/doesn't guarantee/i);
    // Delete + re-register does not erase a report (20261130), and
    // the copy says so, including that the note is not carried.
    expect(REPORT_HONEST_COPY).toMatch(/re-register with the same email within 62 days/i);
    expect(REPORT_HONEST_COPY).toMatch(/without your note/i);
    expect(BLOCK_HONEST_COPY).toMatch(/won't be notified/i);
    // Block separates everywhere (20261130): rides the other is in,
    // phone sharing, and chat in a ride already shared.
    expect(BLOCK_HONEST_COPY).toMatch(/rides the other is in/i);
    expect(BLOCK_HONEST_COPY).toMatch(/phone numbers won't be shared/i);
    expect(BLOCK_HONEST_COPY).toMatch(/both lose that ride's chat/i);
    expect(BLOCK_HONEST_COPY).toMatch(/re-register with the same email within 62 days/i);
  });
});

describe("trust error mapping", () => {
  it("maps cap and duplicate rejections to specific messages", () => {
    expect(mapTrustError({ message: "Too many reports in the last 24 hours." })).toMatch(/5 reports/);
    expect(
      mapTrustError({ message: "You have already reported this person in the last 7 days." })
    ).toMatch(/already reported/i);
    expect(
      mapTrustError({ message: "Too many people blocked in the last 24 hours." })
    ).toMatch(/20 people/);
    expect(mapTrustError({ message: "Your block list is full (200 people)." })).toMatch(/full/);
    expect(mapTrustError({ message: "You cannot report yourself." })).toMatch(/yourself/);
    expect(mapTrustError({ message: "boom" })).toBeNull();
    expect(mapTrustError(null)).toBeNull();
  });

  it("join rejection stays generic and does not reveal a block", () => {
    const message = mapJoinLoopError("You cannot join this ride.");
    expect(message).toBe("You can't join this ride.");
    expect(message?.toLowerCase()).not.toContain("block");
  });
});
