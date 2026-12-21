import type { Loop, Message } from "@/lib/types";

/**
 * Client mirror of the DB's "live ride" definition (members_insert /
 * messages_insert policies and the capacity trigger, 20261117):
 * status in ('open','started','active','in_progress') AND expires_at > now.
 *
 * expires_at is departure + 5h by app invariant, so a ride that has merely
 * departed is still live: joining, chatting, leaving, cancelling and fare
 * entry must stay available until expiry or a terminal status. Keying
 * "past" off departure alone bricked started rides.
 */
export const LIVE_RIDE_STATUSES = ["open", "started", "active", "in_progress"] as const;

export const TERMINAL_RIDE_STATUSES = ["cancelled", "ended", "completed", "expired"] as const;

/** App invariant: expires_at = departure_time + 5 hours. */
export const RIDE_EXPIRY_AFTER_DEPARTURE_MS = 5 * 60 * 60 * 1000;

type RideTiming = Pick<Loop, "status" | "departure_time" | "expires_at">;

/** Expiry instant in ms; falls back to departure + 5h for legacy rows. */
export function rideExpiresAtMs(loop: RideTiming): number {
  const expires = loop.expires_at ? new Date(loop.expires_at).getTime() : NaN;
  if (Number.isFinite(expires)) return expires;
  const departure = loop.departure_time ? new Date(loop.departure_time).getTime() : NaN;
  return Number.isFinite(departure) ? departure + RIDE_EXPIRY_AFTER_DEPARTURE_MS : NaN;
}

/** Live per the DB definition: live status and not yet expired. */
export function isRideLive(loop: RideTiming, nowMs: number = Date.now()): boolean {
  const status = loop.status ?? "open";
  if (!(LIVE_RIDE_STATUSES as readonly string[]).includes(status)) return false;
  const expires = rideExpiresAtMs(loop);
  // No parseable timing at all: don't brick the ride on missing data.
  if (!Number.isFinite(expires)) return true;
  return expires > nowMs;
}

/** Terminal status or expired — the only states that are truly "past". */
export function isRidePast(loop: RideTiming, nowMs: number = Date.now()): boolean {
  return !isRideLive(loop, nowMs);
}

/** Departed but still live: the ride is under way, not completed. */
export function isRideInProgress(loop: RideTiming, nowMs: number = Date.now()): boolean {
  if (!isRideLive(loop, nowMs)) return false;
  const departure = loop.departure_time ? new Date(loop.departure_time).getTime() : NaN;
  return Number.isFinite(departure) && departure <= nowMs;
}

/**
 * Why chat is read-only, or null when sending is allowed. messages_select
 * lets members/creator read history regardless of status, while
 * messages_insert requires a live, unexpired ride — so cancelled/ended
 * chats are readable but not writable.
 */
export function chatReadOnlyMessage(loop: RideTiming, nowMs: number = Date.now()): string | null {
  if (isRideLive(loop, nowMs)) return null;
  if (loop.status === "cancelled") {
    return "This ride was cancelled. Chat is read-only — you can read earlier messages, but no new ones can be sent.";
  }
  return "This ride has ended. Chat is read-only — you can read earlier messages, but no new ones can be sent.";
}

export const REMOVED_FROM_RIDE_MESSAGE =
  "You were removed from this ride by the host and cannot rejoin it.";

/**
 * Map a join failure to an honest, specific message. The DB triggers raise
 * user-readable text for ban/full/ended/expired/rate-cap; RLS rejections
 * arrive as a generic policy error, for which this returns null so the
 * caller can probe the ban state before falling back to a generic toast.
 */
export function mapJoinLoopError(message: string | null | undefined): string | null {
  if (!message) return null;
  const m = message.toLowerCase();
  if (m.includes("removed from this ride") || m.includes("cannot rejoin")) {
    return REMOVED_FROM_RIDE_MESSAGE;
  }
  if (m.includes("already full") || m.includes("loop is full")) {
    return "This ride is full — all seats are taken.";
  }
  if (m.includes("ended or is closed")) {
    return "This ride has ended or been cancelled, so it can't be joined.";
  }
  if (m.includes("already expired")) {
    return "This ride has already expired, so it can't be joined.";
  }
  if (m.includes("too many rides joined")) {
    return "You've joined too many rides in the last 24 hours. Please try again later.";
  }
  if (m.includes("female")) {
    return "This ride is female-only (self-reported gender).";
  }
  return null;
}

/** True for DB errors that mean "chat is closed", not a raw RLS failure. */
export function isChatClosedError(message: string | null | undefined): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  return (
    m.includes("chat is read-only") ||
    m.includes("ride has ended or been cancelled") ||
    m.includes("row-level security")
  );
}

function compareMessages(a: Message, b: Message): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Merge a freshly fetched page into the messages already on screen, by id.
 * Replacing state with the latest page wiped older history the user had
 * paged in whenever realtime/polling refetched. Incoming rows win on an id
 * clash (edits/reactions), optimistic temp rows survive, order is the
 * (created_at, id) keyset order used for pagination.
 */
export function mergeMessagesById(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values()).sort(compareMessages);
}
