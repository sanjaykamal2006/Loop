import { describe, it, expect } from "vitest";
import {
  chatReadOnlyMessage,
  isChatClosedError,
  isRideInProgress,
  isRideLive,
  isRidePast,
  mapJoinLoopError,
  mergeMessagesById,
  reconcileFetchedMessages,
  removeMessageById,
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
    // Chat stays open until departure + 24h even after expiry (20261135).
    expect(chatReadOnlyMessage(loop, now)).toBeNull();
    expect(chatReadOnlyMessage(loop, now + 24 * HOUR)).toContain("closed");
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

describe("reconcileFetchedMessages (deleted messages disappear)", () => {
  const fetchedAtMs = Date.parse("2026-12-21T10:00:00Z");

  it("drops a deleted location pin inside a full latest-page window, keeps older history", () => {
    const loaded = [
      msg("old-1", "2026-12-21T08:00:00Z"),
      msg("pin", "2026-12-21T09:00:00Z", "Location shared: https://maps.google.com/maps?q=1,2"),
      msg("new-1", "2026-12-21T09:05:00Z"),
    ];
    // Full page (pageSize 2) covering [09:00, ...]: pin absent = deleted.
    const page = [msg("new-1", "2026-12-21T09:05:00Z"), msg("new-2", "2026-12-21T09:10:00Z")];
    // Window lower bound is the oldest fetched row (09:05); pin at 09:00 is
    // older than the window, so use a page whose oldest row is the pin slot:
    const page2 = [msg("a", "2026-12-21T08:55:00Z"), msg("new-1", "2026-12-21T09:05:00Z")];
    expect(
      reconcileFetchedMessages(loaded, page, { pageSize: 2, fetchedAtMs }).map((m) => m.id)
    ).toContain("pin"); // outside window: deletion unproven, kept
    expect(
      reconcileFetchedMessages(loaded, page2, { pageSize: 2, fetchedAtMs }).map((m) => m.id)
    ).toEqual(["old-1", "a", "new-1"]); // pin inside window and absent: gone
  });

  it("short latest page is the whole history: absent rows are deleted", () => {
    const loaded = [msg("a", "2026-12-21T08:00:00Z"), msg("b", "2026-12-21T08:05:00Z")];
    const page = [msg("a", "2026-12-21T08:00:00Z")];
    expect(
      reconcileFetchedMessages(loaded, page, { pageSize: 25, fetchedAtMs }).map((m) => m.id)
    ).toEqual(["a"]);
    expect(
      reconcileFetchedMessages(loaded, [], { pageSize: 25, fetchedAtMs })
    ).toEqual([]);
  });

  it("optimistic rows and rows created during the fetch survive", () => {
    const loaded = [
      msg("temp-1", "2026-12-21T09:59:00Z"),
      msg("loc-2", "2026-12-21T09:59:30Z"),
      msg("just-landed", "2026-12-21T10:00:01Z"),
      msg("gone", "2026-12-21T09:00:00Z"),
    ];
    const merged = reconcileFetchedMessages(loaded, [], { pageSize: 25, fetchedAtMs });
    expect(merged.map((m) => m.id)).toEqual(["temp-1", "loc-2", "just-landed"]);
  });

  it("older-page fetch reconciles only below the cursor", () => {
    const loaded = [
      msg("older-gone", "2026-12-21T07:00:00Z"),
      msg("cursor", "2026-12-21T08:00:00Z"),
      msg("newer-gone-but-unseen", "2026-12-21T09:00:00Z"),
    ];
    const page = [msg("older-kept", "2026-12-21T07:30:00Z")];
    const merged = reconcileFetchedMessages(loaded, page, {
      pageSize: 25,
      fetchedAtMs,
      olderThan: { id: "cursor", created_at: "2026-12-21T08:00:00Z" },
    });
    expect(merged.map((m) => m.id)).toEqual([
      "older-kept",
      "cursor",
      "newer-gone-but-unseen",
    ]);
  });

  it("removeMessageById drops exactly one row", () => {
    const loaded = [msg("a", "2026-12-21T08:00:00Z"), msg("b", "2026-12-21T08:05:00Z")];
    expect(removeMessageById(loaded, "a").map((m) => m.id)).toEqual(["b"]);
    expect(removeMessageById(loaded, "nope")).toHaveLength(2);
  });
});
