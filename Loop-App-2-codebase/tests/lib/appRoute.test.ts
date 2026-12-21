import { describe, it, expect, beforeEach } from "vitest";
import { parseAppRoute, buildAppRoute, rememberPendingRideRoute } from "@/lib/appRoute";
import { PENDING_RIDE_STORAGE_KEY } from "@/lib/rideLink";

const RIDE_ID = "123e4567-e89b-12d3-a456-426614174000";

describe("appRoute", () => {
  it("maps every screen to its canonical path and back", () => {
    const cases = [
      ["home", "/"],
      ["create", "/create"],
      ["chat-list", "/chats"],
      ["profile", "/profile"],
      ["trusted-vehicles", "/profile/drivers"],
      ["past-loops", "/profile/past-loops"],
    ] as const;
    for (const [view, path] of cases) {
      expect(buildAppRoute(view)).toBe(path);
      expect(parseAppRoute(path)).toEqual({ view, known: true });
    }
  });

  it("the removed ride-wanted board path is an unknown route (404)", () => {
    expect(parseAppRoute("/wants")).toEqual({ view: "home", known: false });
  });

  it("builds and parses ride and chat URLs from a validated UUID", () => {
    expect(buildAppRoute("ride-details", RIDE_ID)).toBe(`/ride/${RIDE_ID}`);
    expect(buildAppRoute("chat", RIDE_ID)).toBe(`/ride/${RIDE_ID}/chat`);
    expect(parseAppRoute(`/ride/${RIDE_ID}`)).toEqual({
      view: "ride-details",
      rideId: RIDE_ID,
      known: true,
    });
    expect(parseAppRoute(`/ride/${RIDE_ID}/chat`)).toEqual({
      view: "chat",
      rideId: RIDE_ID,
      known: true,
    });
    // No ride selected: ride screens have no URL, fall back home.
    expect(buildAppRoute("ride-details", null)).toBe("/");
    expect(buildAppRoute("chat", "not-a-uuid")).toBe("/");
  });

  it("keeps the legacy share link /?loop=<uuid> working", () => {
    expect(parseAppRoute("/", `?loop=${RIDE_ID}`)).toEqual({
      view: "ride-details",
      rideId: RIDE_ID,
      known: true,
    });
    expect(parseAppRoute("/", "?loop=garbage")).toEqual({
      view: "home",
      invalidRideId: true,
      known: true,
    });
    // A stray ?loop= on another screen does not hijack it.
    expect(parseAppRoute("/profile", `?loop=${RIDE_ID}`)).toEqual({
      view: "profile",
      known: true,
    });
  });

  it("rejects malformed ride ids and unknown paths", () => {
    expect(parseAppRoute("/ride/not-a-uuid")).toEqual({
      view: "home",
      invalidRideId: true,
      known: true,
    });
    expect(parseAppRoute("/ride/%2e%2e%2fetc")).toMatchObject({ invalidRideId: true });
    expect(parseAppRoute("/definitely-not-a-screen")).toEqual({
      view: "home",
      known: false,
    });
    expect(parseAppRoute(`/ride/${RIDE_ID}/extra`)).toEqual({
      view: "home",
      known: false,
    });
  });

  it("tolerates trailing slashes and hand-typed aliases", () => {
    expect(parseAppRoute("/profile/")).toEqual({ view: "profile", known: true });
    expect(parseAppRoute("/chat")).toEqual({ view: "chat-list", known: true });
    expect(parseAppRoute("/drivers")).toEqual({ view: "trusted-vehicles", known: true });
  });

  describe("rememberPendingRideRoute", () => {
    beforeEach(() => sessionStorage.clear());

    it("remembers a valid /ride/<uuid> link across login", () => {
      rememberPendingRideRoute(`/ride/${RIDE_ID}`);
      expect(sessionStorage.getItem(PENDING_RIDE_STORAGE_KEY)).toBe(RIDE_ID);
    });

    it("stores nothing for other paths or malformed ids", () => {
      rememberPendingRideRoute("/profile");
      rememberPendingRideRoute("/ride/not-a-uuid");
      expect(sessionStorage.getItem(PENDING_RIDE_STORAGE_KEY)).toBeNull();
    });
  });
});
