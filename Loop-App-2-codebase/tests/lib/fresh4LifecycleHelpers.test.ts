import { describe, it, expect } from "vitest";
import {
  isProfileCompleteForRide,
  missingProfileFields,
  requiresStudentProfileFields,
} from "@/lib/profileCompleteness";
import { classifyLoginError, loginErrorMessage } from "@/lib/authErrors";
import { formatOfferCountdown, offerSecondsLeft } from "@/lib/waitlist";
import {
  departureDateBounds,
  findSimilarRides,
  VEHICLE_TYPE_VARIANTS,
} from "@/lib/loopFeed";
import type { Loop } from "@/lib/types";

describe("profile completeness by account kind (FRESH4 major 10)", () => {
  const nameOnly = { display_name: "Prof Rao", reg_no: "", gender: null };

  it("faculty and allowlisted accounts need only a display name", () => {
    expect(requiresStudentProfileFields("rao@vitap.ac.in")).toBe(false);
    expect(requiresStudentProfileFields("advisor@example.com")).toBe(false);
    expect(isProfileCompleteForRide(nameOnly, "rao@vitap.ac.in")).toBe(true);
    expect(isProfileCompleteForRide(nameOnly, "advisor@example.com")).toBe(true);
    expect(missingProfileFields(nameOnly, "rao@vitap.ac.in")).toEqual([]);
  });

  it("students still need reg-no and a gender choice", () => {
    const email = "sanjay.24mic7130@vitapstudent.ac.in";
    expect(requiresStudentProfileFields(email)).toBe(true);
    expect(isProfileCompleteForRide(nameOnly, email)).toBe(false);
    expect(missingProfileFields(nameOnly, email)).toEqual(["reg_no", "gender"]);
    expect(
      isProfileCompleteForRide(
        { display_name: "Sanjay", reg_no: "24MIC7130", gender: "unspecified" },
        email
      )
    ).toBe(true);
  });

  it("a display name is always required; lookalike domains are not students", () => {
    expect(
      isProfileCompleteForRide(
        { display_name: "  ", reg_no: "x", gender: "male" },
        "rao@vitap.ac.in"
      )
    ).toBe(false);
    expect(requiresStudentProfileFields(undefined)).toBe(true);
    expect(requiresStudentProfileFields("x@fakevitapstudent.ac.in")).toBe(false);
    expect(requiresStudentProfileFields("x@vitapstudent.ac.in.evil.com")).toBe(false);
  });
});

describe("distinct login errors (FRESH4 major 10)", () => {
  it("unconfirmed and banned are not wrong-password", () => {
    expect(classifyLoginError({ code: "email_not_confirmed", message: "Email not confirmed" })).toBe(
      "email_not_confirmed"
    );
    expect(loginErrorMessage({ code: "email_not_confirmed" })).toMatch(/isn't verified/i);
    expect(classifyLoginError({ code: "user_banned", message: "User is banned" })).toBe("user_banned");
    expect(loginErrorMessage({ code: "user_banned" })).toMatch(/banned/i);
    expect(loginErrorMessage({ code: "user_banned" })).not.toMatch(/incorrect/i);
  });

  it("wrong credentials, rate limit, network and unknown stay distinct", () => {
    expect(loginErrorMessage({ code: "invalid_credentials" })).toMatch(/incorrect email or password/i);
    expect(classifyLoginError({ status: 429, message: "rate limit" })).toBe("rate_limited");
    expect(classifyLoginError({ name: "AuthRetryableFetchError", message: "Failed to fetch" })).toBe(
      "network"
    );
    expect(loginErrorMessage({ message: "something odd" })).not.toMatch(/incorrect/i);
  });
});

describe("waitlist offer countdown (FRESH4 major 3)", () => {
  const now = Date.parse("2026-12-22T10:00:00.000Z");
  it("counts down and expires at zero", () => {
    expect(offerSecondsLeft("2026-12-22T10:14:32.000Z", now)).toBe(872);
    expect(formatOfferCountdown("2026-12-22T10:14:32.000Z", now)).toBe("14:32");
    expect(formatOfferCountdown("2026-12-22T09:59:00.000Z", now)).toBe("expired");
    expect(formatOfferCountdown(null, now)).toBe("expired");
    expect(formatOfferCountdown("not-a-date", now)).toBe("expired");
  });
});

describe("server-side filter helpers (FRESH4 major 9)", () => {
  it("vehicle variants cover stored spellings", () => {
    expect(VEHICLE_TYPE_VARIANTS.car).toContain("cab");
    expect(VEHICLE_TYPE_VARIANTS.auto).toContain("share_auto");
  });

  it("date bounds are a local calendar day; invalid dates are null", () => {
    const bounds = departureDateBounds("2026-12-25");
    expect(bounds).not.toBeNull();
    const start = new Date(bounds!.startIso);
    const end = new Date(bounds!.endIso);
    expect(start.getDate()).toBe(25);
    expect(end.getTime() - start.getTime()).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(departureDateBounds("2026-02-31")).toBeNull();
    expect(departureDateBounds("tomorrow")).toBeNull();
    expect(departureDateBounds(null)).toBeNull();
  });
});

describe("similar-ride warning (FRESH4 major 9)", () => {
  const now = Date.parse("2026-12-22T08:00:00.000Z");
  const base: Loop = {
    id: "ride-1",
    creator_id: "host-1",
    start_point: "VIT-AP Campus",
    destination: "Vijayawada Railway Station",
    departure_time: "2026-12-22T10:00:00.000Z",
    expires_at: "2026-12-22T15:00:00.000Z",
    created_at: "2026-12-22T07:00:00.000Z",
    participants_limit: 4,
    is_female_only: false,
    status: "open",
    member_count: 2,
  };
  const candidate = {
    startPoint: "VIT-AP Campus",
    destination: "BZA",
    departureMs: Date.parse("2026-12-22T11:00:00.000Z"),
    creatorId: "me",
  };

  it("matches alias destination within ±2h", () => {
    expect(findSimilarRides([base], candidate, now).map((l) => l.id)).toEqual(["ride-1"]);
  });

  it("ignores own rides, far departures and different routes", () => {
    expect(findSimilarRides([base], { ...candidate, creatorId: "host-1" }, now)).toEqual([]);
    expect(
      findSimilarRides(
        [base],
        { ...candidate, departureMs: Date.parse("2026-12-22T15:00:00.000Z") },
        now
      )
    ).toEqual([]);
    expect(
      findSimilarRides([base], { ...candidate, destination: "Vijayawada Airport" }, now)
    ).toEqual([]);
    expect(
      findSimilarRides([{ ...base, status: "cancelled" }], candidate, now)
    ).toEqual([]);
  });
});
