import { describe, it, expect, beforeEach } from "vitest";
import {
  buildReminderPushPayload,
  buildRouteAlertPushPayload,
  dismissNotificationPrompt,
  dueReminderKind,
  kolkataDateString,
  markNotificationPromptPending,
  normalizeRouteText,
  notifPromptDismissedKey,
  notifPromptPendingKey,
  readNotificationPromptState,
  routeAlertMatchesRide,
  routeLegMatches,
  shouldShowNotificationPrompt,
} from "@/lib/reminders";

const NOW = new Date("2026-12-25T10:00:00+05:30").getTime();
const inMinutes = (m: number) => new Date(NOW + m * 60_000).toISOString();

describe("dueReminderKind", () => {
  it("is null more than an hour out, 60m inside the hour, 15m inside 15", () => {
    expect(dueReminderKind(inMinutes(61), NOW)).toBeNull();
    expect(dueReminderKind(inMinutes(60), NOW)).toBe("60m");
    expect(dueReminderKind(inMinutes(16), NOW)).toBe("60m");
    expect(dueReminderKind(inMinutes(15), NOW)).toBe("15m");
    expect(dueReminderKind(inMinutes(1), NOW)).toBe("15m");
  });

  it("never fires at/after departure or on bad input", () => {
    expect(dueReminderKind(inMinutes(0), NOW)).toBeNull();
    expect(dueReminderKind(inMinutes(-5), NOW)).toBeNull();
    expect(dueReminderKind(null, NOW)).toBeNull();
    expect(dueReminderKind("not-a-date", NOW)).toBeNull();
  });

  it("a missed 60m window falls through to only the 15m reminder", () => {
    // Cron down from T-70 to T-10: first tick back sees 15m, not both.
    expect(dueReminderKind(inMinutes(10), NOW)).toBe("15m");
  });
});

describe("buildReminderPushPayload", () => {
  it("states the real minutes remaining, not the nominal threshold", () => {
    const payload = buildReminderPushPayload({
      loopId: "11111111-1111-4111-8111-111111111111",
      destination: "Vijayawada Railway Station",
      departureTime: inMinutes(30),
      nowMs: NOW,
    });
    expect(payload.body).toBe(
      "Your ride to Vijayawada Railway Station leaves in about 30 minutes."
    );
    expect(payload.url).toBe("/?loop=11111111-1111-4111-8111-111111111111");
    expect(payload.tag).toBe("loop-reminder-11111111-1111-4111-8111-111111111111");
  });

  it("handles missing destination and singular minute honestly", () => {
    const payload = buildReminderPushPayload({
      loopId: "11111111-1111-4111-8111-111111111111",
      destination: null,
      departureTime: inMinutes(1),
      nowMs: NOW,
    });
    expect(payload.body).toBe("Your ride leaves in about 1 minute.");
  });
});

describe("normalizeRouteText / routeLegMatches", () => {
  it("normalises case, punctuation, spacing and accents", () => {
    expect(normalizeRouteText("  VIT-AP   Campus! ")).toBe("vit ap campus");
    expect(normalizeRouteText("Café & Bar")).toBe("cafe and bar");
    expect(normalizeRouteText(null)).toBe("");
  });

  it("matches token subsets in both directions", () => {
    expect(routeLegMatches("station", "Vijayawada Railway Station")).toBe(true);
    expect(routeLegMatches("Vijayawada Railway Station", "Station")).toBe(true);
    expect(routeLegMatches("VIT-AP Campus", "vit ap")).toBe(true);
    expect(routeLegMatches("airport", "Vijayawada Airport")).toBe(true);
  });

  it("matches joined campus spellings", () => {
    expect(routeLegMatches("vitap", "VIT-AP Campus")).toBe(true);
    expect(routeLegMatches("VITAP Campus", "vit-ap campus")).toBe(true);
  });

  it("does not match different places or blanks", () => {
    expect(routeLegMatches("airport", "Railway Station")).toBe(false);
    expect(routeLegMatches("Gate 2", "Gate 3")).toBe(false);
    expect(routeLegMatches("", "Station")).toBe(false);
    expect(routeLegMatches("Station", "")).toBe(false);
    expect(routeLegMatches(null, null)).toBe(false);
  });
});

describe("kolkataDateString / routeAlertMatchesRide", () => {
  it("uses the IST calendar date, not UTC", () => {
    // 2026-12-25T19:30Z is 2026-12-26 01:00 IST.
    expect(kolkataDateString("2026-12-25T19:30:00.000Z")).toBe("2026-12-26");
    expect(kolkataDateString("garbage")).toBeNull();
  });

  const alert = {
    from_location: "VIT-AP Campus",
    to_location: "station",
    travel_date: "2026-12-26",
  };

  it("matches route + IST date", () => {
    expect(
      routeAlertMatchesRide(alert, {
        start_point: "vit ap campus",
        destination: "Vijayawada Railway Station",
        departure_time: "2026-12-26T09:00:00+05:30",
      })
    ).toBe(true);
  });

  it("expired/other-date alerts never match (expiry rule)", () => {
    expect(
      routeAlertMatchesRide(alert, {
        start_point: "VIT-AP Campus",
        destination: "Vijayawada Railway Station",
        departure_time: "2026-12-27T09:00:00+05:30",
      })
    ).toBe(false);
  });

  it("both legs must match; reversed route does not", () => {
    expect(
      routeAlertMatchesRide(alert, {
        start_point: "Vijayawada Railway Station",
        destination: "VIT-AP Campus",
        departure_time: "2026-12-26T09:00:00+05:30",
      })
    ).toBe(false);
    expect(
      routeAlertMatchesRide(alert, {
        start_point: "VIT-AP Campus",
        destination: "Airport",
        departure_time: "2026-12-26T09:00:00+05:30",
      })
    ).toBe(false);
  });
});

describe("buildRouteAlertPushPayload", () => {
  it("names only the ride route, deep-links to the ride", () => {
    const payload = buildRouteAlertPushPayload({
      loopId: "22222222-2222-4222-8222-222222222222",
      startPoint: "VIT-AP Campus",
      destination: "Airport",
    });
    expect(payload.body).toContain("VIT-AP Campus");
    expect(payload.body).toContain("Airport");
    expect(payload.url).toBe("/?loop=22222222-2222-4222-8222-222222222222");
  });
});

describe("notification opt-in prompt state", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shows only when pending, undismissed, permission undecided", () => {
    expect(
      shouldShowNotificationPrompt({
        pending: true,
        dismissed: false,
        permission: "default",
      })
    ).toBe(true);
    expect(
      shouldShowNotificationPrompt({
        pending: false,
        dismissed: false,
        permission: "default",
      })
    ).toBe(false);
    expect(
      shouldShowNotificationPrompt({
        pending: true,
        dismissed: true,
        permission: "default",
      })
    ).toBe(false);
    expect(
      shouldShowNotificationPrompt({
        pending: true,
        dismissed: false,
        permission: "granted",
      })
    ).toBe(false);
    expect(
      shouldShowNotificationPrompt({
        pending: true,
        dismissed: false,
        permission: "denied",
      })
    ).toBe(false);
    expect(
      shouldShowNotificationPrompt({
        pending: true,
        dismissed: false,
        permission: "unsupported",
      })
    ).toBe(false);
  });

  it("pending is per-account and dismissal is forever", () => {
    // jsdom Notification permission is "default" unless stubbed; guard
    // so the test still proves the storage contract either way.
    markNotificationPromptPending("user-a");
    const stateA = readNotificationPromptState("user-a");
    if (stateA.permission === "default") {
      expect(stateA.pending).toBe(true);
      expect(shouldShowNotificationPrompt(stateA)).toBe(true);
    }
    // Another account on the same device is unaffected.
    expect(readNotificationPromptState("user-b").pending).toBe(false);

    dismissNotificationPrompt("user-a");
    expect(localStorage.getItem(notifPromptDismissedKey("user-a"))).toBe("true");
    expect(localStorage.getItem(notifPromptPendingKey("user-a"))).toBeNull();
    expect(readNotificationPromptState("user-a").dismissed).toBe(true);

    // A later join/create never re-arms a dismissed prompt.
    markNotificationPromptPending("user-a");
    expect(readNotificationPromptState("user-a").pending).toBe(false);
  });
});
