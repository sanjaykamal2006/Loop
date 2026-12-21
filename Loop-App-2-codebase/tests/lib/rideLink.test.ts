import { describe, it, expect, vi, afterEach } from "vitest";
import {
  buildRideInviteUrl,
  rideLinkParam,
  authReturnUrl,
  rememberPendingRide,
  resolveRideLinkTarget,
  deadRideLinkMessage,
  shareRideInvite,
  PENDING_RIDE_STORAGE_KEY,
} from "@/lib/rideLink";

const RIDE_ID = "123e4567-e89b-12d3-a456-426614174000";
const ORIGIN = "https://loop.example";

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

describe("buildRideInviteUrl", () => {
  it("builds a link to the exact ride", () => {
    expect(buildRideInviteUrl(ORIGIN, RIDE_ID)).toBe(
      `${ORIGIN}/?loop=${RIDE_ID}`
    );
    expect(buildRideInviteUrl(`${ORIGIN}/`, RIDE_ID)).toBe(
      `${ORIGIN}/?loop=${RIDE_ID}`
    );
  });
});

describe("rideLinkParam / resolveRideLinkTarget", () => {
  it("resolves a valid invite id from the URL", () => {
    expect(resolveRideLinkTarget(`?loop=${RIDE_ID}`, fakeStorage())).toEqual({
      rideId: RIDE_ID,
    });
  });

  it("flags a malformed id as invalid instead of silently ignoring it", () => {
    expect(resolveRideLinkTarget("?loop=loop-9", fakeStorage())).toEqual({
      invalid: true,
    });
    expect(resolveRideLinkTarget("?loop=../../etc", fakeStorage())).toEqual({
      invalid: true,
    });
  });

  it("returns no target when there is no invite", () => {
    expect(resolveRideLinkTarget("", fakeStorage())).toEqual({});
    expect(rideLinkParam("?foo=bar")).toBeNull();
  });

  it("never honours an open-redirect style return parameter", () => {
    const storage = fakeStorage();
    expect(
      resolveRideLinkTarget("?next=https://evil.example/phish", storage)
    ).toEqual({});
    expect(
      authReturnUrl(ORIGIN, "?next=https://evil.example/phish")
    ).toBe(ORIGIN);
    expect(
      authReturnUrl(ORIGIN, `?loop=${RIDE_ID}&next=https://evil.example`)
    ).toBe(`${ORIGIN}/?loop=${RIDE_ID}`);
  });
});

describe("pending ride across login", () => {
  it("remembers a valid invite and resolves it after a bare-origin redirect", () => {
    const storage = fakeStorage();
    rememberPendingRide(`?loop=${RIDE_ID}`, storage);
    expect(storage.map.get(PENDING_RIDE_STORAGE_KEY)).toBe(RIDE_ID);
    // Auth flow redirected to "/" and dropped the param:
    expect(resolveRideLinkTarget("", storage)).toEqual({ rideId: RIDE_ID });
    // Consumed: a later unrelated login is not hijacked.
    expect(resolveRideLinkTarget("", storage)).toEqual({});
  });

  it("does not remember a malformed id", () => {
    const storage = fakeStorage();
    rememberPendingRide("?loop=not-a-uuid", storage);
    expect(storage.map.size).toBe(0);
  });

  it("URL param wins over a remembered ride, and clears it", () => {
    const storage = fakeStorage();
    const other = "123e4567-e89b-12d3-a456-426614174001";
    rememberPendingRide(`?loop=${other}`, storage);
    expect(resolveRideLinkTarget(`?loop=${RIDE_ID}`, storage)).toEqual({
      rideId: RIDE_ID,
    });
    expect(storage.map.size).toBe(0);
  });
});

describe("deadRideLinkMessage", () => {
  const now = Date.parse("2026-12-21T10:00:00Z");
  const base = {
    departure_time: "2026-12-21T12:00:00Z",
    expires_at: "2026-12-21T17:00:00Z",
  };

  it("is null for a live ride, including one that already departed", () => {
    expect(deadRideLinkMessage({ ...base, status: "open" }, now)).toBeNull();
    // Departed 1h ago, expires in 4h: still live (not the old +2h cutoff).
    expect(
      deadRideLinkMessage(
        {
          status: "started",
          departure_time: "2026-12-21T09:00:00Z",
          expires_at: "2026-12-21T14:00:00Z",
        },
        now
      )
    ).toBeNull();
  });

  it("names cancelled, ended and expired rides honestly", () => {
    expect(deadRideLinkMessage({ ...base, status: "cancelled" }, now)).toMatch(
      /cancelled by the host/
    );
    expect(deadRideLinkMessage({ ...base, status: "ended" }, now)).toMatch(
      /already ended/
    );
    expect(
      deadRideLinkMessage(
        {
          status: "open",
          departure_time: "2026-12-21T01:00:00Z",
          expires_at: "2026-12-21T06:00:00Z",
        },
        now
      )
    ).toMatch(/expired/);
  });
});

describe("shareRideInvite", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("copies the exact ride link when no share sheet exists", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const result = await shareRideInvite({
      rideId: RIDE_ID,
      text: "Join my ride",
      origin: ORIGIN,
    });
    expect(result).toBe("copied");
    expect(writeText).toHaveBeenCalledWith(`${ORIGIN}/?loop=${RIDE_ID}`);
  });

  it("shares text containing the link via the share sheet", async () => {
    const share = vi.fn(async () => {});
    vi.stubGlobal("navigator", { share, clipboard: { writeText: vi.fn() } });
    const result = await shareRideInvite({
      rideId: RIDE_ID,
      text: "Join my ride",
      origin: ORIGIN,
    });
    expect(result).toBe("shared");
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${ORIGIN}/?loop=${RIDE_ID}`,
        text: expect.stringContaining(`${ORIGIN}/?loop=${RIDE_ID}`),
      })
    );
  });

  it("reports cancellation without copying", async () => {
    const abort = new Error("cancelled");
    abort.name = "AbortError";
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", {
      share: vi.fn(async () => {
        throw abort;
      }),
      clipboard: { writeText },
    });
    expect(
      await shareRideInvite({ rideId: RIDE_ID, text: "x", origin: ORIGIN })
    ).toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
  });
});
