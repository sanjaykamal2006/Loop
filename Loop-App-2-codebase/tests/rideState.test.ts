import { describe, it, expect } from "vitest";
import {
  chatReadOnlyMessage,
  isChatClosedError,
  isRideInProgress,
  isRideLive,
  isRidePast,
  mapJoinLoopError,
  mergeMessagesById,
  REMOVED_FROM_RIDE_MESSAGE,
} from "@/lib/rideState";
import type { Loop, Message } from "@/lib/types";

const HOUR = 3600000;
const now = Date.parse("2026-12-21T10:00:00Z");

function ride(overrides: Partial<Loop>): Loop {
  return {
    id: "loop-1",
    creator_id: "host",
    destination: "Vijayawada",
    departure_time: new Date(now - HOUR).toISOString(), // departed 1h ago
    expires_at: new Date(now + 4 * HOUR).toISOString(), // departure + 5h
    participants_limit: 4,
    is_female_only: false,
    created_at: new Date(now - 2 * HOUR).toISOString(),
    status: "open",
    ...overrides,
  };
}

describe("ride live/past/in-progress (DB live definition)", () => {
  it("departed but unexpired ride is live and in progress, not past", () => {
    const loop = ride({});
    expect(isRideLive(loop, now)).toBe(true);
    expect(isRideInProgress(loop, now)).toBe(true);
    expect(isRidePast(loop, now)).toBe(false);
    expect(chatReadOnlyMessage(loop, now)).toBeNull();
  });

  it("future ride is live, not in progress", () => {
    const loop = ride({
      departure_time: new Date(now + HOUR).toISOString(),
      expires_at: new Date(now + 6 * HOUR).toISOString(),
    });
    expect(isRideLive(loop, now)).toBe(true);
    expect(isRideInProgress(loop, now)).toBe(false);
  });

  it("expired ride is past even with open status", () => {
    const loop = ride({ expires_at: new Date(now - 1).toISOString() });
    expect(isRidePast(loop, now)).toBe(true);
    expect(chatReadOnlyMessage(loop, now)).toContain("ended");
  });

  it("cancelled/ended are past regardless of expiry", () => {
    expect(isRidePast(ride({ status: "cancelled" }), now)).toBe(true);
    expect(isRidePast(ride({ status: "ended" }), now)).toBe(true);
    expect(chatReadOnlyMessage(ride({ status: "cancelled" }), now)).toContain("cancelled");
  });

  it("missing expires_at falls back to departure + 5h", () => {
    const loop = ride({ expires_at: "" });
    expect(isRideLive(loop, now)).toBe(true); // departed 1h ago, 4h left
    expect(isRidePast(loop, now + 5 * HOUR)).toBe(true);
  });
});

describe("mapJoinLoopError", () => {
  it("maps the DB ban rejection to the honest message", () => {
    expect(
      mapJoinLoopError("You were removed from this ride by the host and cannot rejoin it.")
    ).toBe(REMOVED_FROM_RIDE_MESSAGE);
  });

  it("maps full / ended / expired / rate-cap rejections", () => {
    expect(mapJoinLoopError("This loop is already full")).toContain("full");
    expect(mapJoinLoopError("Cannot join a ride that has ended or is closed")).toContain("ended");
    expect(mapJoinLoopError("Cannot join a ride that has already expired")).toContain("expired");
    expect(mapJoinLoopError("Too many rides joined in the last 24 hours.")).toContain("24 hours");
  });

  it("returns null for generic RLS errors so the caller probes ban state", () => {
    expect(
      mapJoinLoopError('new row violates row-level security policy for table "loop_members"')
    ).toBeNull();
    expect(mapJoinLoopError(null)).toBeNull();
  });
});

describe("isChatClosedError", () => {
  it("recognizes read-only trigger and RLS errors", () => {
    expect(isChatClosedError("This ride has ended or been cancelled. Chat is read-only now.")).toBe(true);
    expect(isChatClosedError('new row violates row-level security policy for table "messages"')).toBe(true);
    expect(isChatClosedError("Sending too fast")).toBe(false);
  });
});

function msg(id: string, createdAt: string, content = id): Message {
  return { id, loop_id: "loop-1", user_id: "u1", content, created_at: createdAt };
}

describe("mergeMessagesById", () => {
  it("keeps older paged-in history when the latest page refetches", () => {
    const loaded = [
      msg("old-1", "2026-12-21T08:00:00Z"),
      msg("old-2", "2026-12-21T08:05:00Z"),
      msg("new-1", "2026-12-21T09:00:00Z"),
    ];
    const latestPage = [msg("new-1", "2026-12-21T09:00:00Z"), msg("new-2", "2026-12-21T09:05:00Z")];
    expect(mergeMessagesById(loaded, latestPage).map((m) => m.id)).toEqual([
      "old-1",
      "old-2",
      "new-1",
      "new-2",
    ]);
  });

  it("incoming row wins on id clash (edits) and optimistic rows survive", () => {
    const loaded = [msg("a", "2026-12-21T08:00:00Z", "before"), msg("temp-1", "2026-12-21T08:01:00Z")];
    const incoming = [msg("a", "2026-12-21T08:00:00Z", "after")];
    const merged = mergeMessagesById(loaded, incoming);
    expect(merged.map((m) => m.id)).toEqual(["a", "temp-1"]);
    expect(merged[0].content).toBe("after");
  });

  it("orders by (created_at, id) for equal timestamps", () => {
    const merged = mergeMessagesById(
      [msg("b", "2026-12-21T08:00:00Z")],
      [msg("a", "2026-12-21T08:00:00Z")]
    );
    expect(merged.map((m) => m.id)).toEqual(["a", "b"]);
  });
});
