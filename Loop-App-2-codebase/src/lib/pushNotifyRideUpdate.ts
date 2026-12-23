/**
 * Pure helpers for the host ride-update push (edit + return-trip
 * announcements).
 *
 * Privacy contract, same shape as the chat ping: the client may only
 * say "I announced an update in loop X". The server verifies from the
 * database that the caller is the ride's host and a real server event
 * just happened (DB-stamped host edit / phone-consent reset, or a
 * DB-validated structured return-trip message — never typed chat text),
 * derives recipients (the ride's other members) and fixed copy itself,
 * and never puts announcement text, the host's name, or contact
 * details in the payload. The one detail carried is whether phone
 * sharing was reset, read from the DB reset stamp, because members
 * must learn their number-sharing consent was switched off without
 * having to open the app first.
 */

import { sanitizePushText, type JoinPushPayload } from "./pushNotifyJoin";
import { returnTripCard } from "./chatCards";

/** At most one ride-update ping per ride per recipient per this window. */
export const RIDE_UPDATE_PUSH_CAP_WINDOW_MS = 10 * 60 * 1000;

/**
 * An announcement older than this is not "just posted" and must not
 * ping: replaying the endpoint later cannot resurrect a stale alert.
 * Same window as the chat ping.
 */
export const RIDE_UPDATE_RECENT_WINDOW_MS = 5 * 60 * 1000;

export function isRecentRideAnnouncement(
  createdAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!createdAt) return false;
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return false;
  const age = nowMs - createdMs;
  // Small clock-skew allowance, same as the other push recency checks.
  return age >= -60_000 && age <= RIDE_UPDATE_RECENT_WINDOW_MS;
}

/** Dedupe/cap key: one slot per (ride, recipient). */
export function rideUpdatePushCapKey(loopId: string, recipientId: string): string {
  return `push-notify-ride-update:${loopId}:${recipientId}`;
}

export type RideAnnouncementKind = "update" | "return-trip";

export type RideUpdateEvent =
  | { kind: "update"; phoneSharingReset: boolean }
  | { kind: "return-trip"; returnLoopId: string };

/**
 * Decide what (if anything) just happened, from SERVER-generated events
 * only (B2): `loops.host_edited_at` / `phone_reset_at` are stamped by a
 * DB trigger on real edits/resets and cannot be written by clients, and
 * return-trip notices are DB-validated structured messages. A host
 * typing "[Update] Ride updated by host: Phone sharing reset: …" in
 * chat produces neither stamp, so it can never trigger this push or
 * falsely claim consent was reset. Returns the most recent event
 * inside the recency window, or null.
 */
export function resolveRideUpdateEvent(args: {
  hostEditedAt: string | null | undefined;
  phoneResetAt: string | null | undefined;
  returnMessages: readonly {
    created_at: string | null | undefined;
    payload: { return_loop_id?: string } | null | undefined;
  }[];
  nowMs?: number;
}): RideUpdateEvent | null {
  const nowMs = args.nowMs ?? Date.now();
  const editedMs = args.hostEditedAt
    ? new Date(args.hostEditedAt).getTime()
    : NaN;
  const updateEvent: RideUpdateEvent | null =
    Number.isFinite(editedMs) &&
    isRecentRideAnnouncement(args.hostEditedAt, nowMs)
      ? {
          kind: "update",
          // The stamp trigger writes both stamps in the same edit; a
          // reset from an earlier edit must not be re-claimed by a
          // later seats-only edit.
          phoneSharingReset: Boolean(
            args.phoneResetAt &&
              Math.abs(new Date(args.phoneResetAt).getTime() - editedMs) <=
                5000
          ),
        }
      : null;

  let returnEvent: (RideUpdateEvent & { atMs: number }) | null = null;
  for (const message of args.returnMessages) {
    const card = returnTripCard({
      kind: "return_trip",
      payload: message.payload,
    });
    if (!card) continue;
    if (!isRecentRideAnnouncement(message.created_at, nowMs)) continue;
    const atMs = new Date(message.created_at as string).getTime();
    if (!returnEvent || atMs > returnEvent.atMs) {
      returnEvent = {
        kind: "return-trip",
        returnLoopId: card.returnLoopId,
        atMs,
      };
    }
  }

  if (updateEvent && returnEvent) {
    return returnEvent.atMs > editedMs
      ? { kind: "return-trip", returnLoopId: returnEvent.returnLoopId }
      : updateEvent;
  }
  if (returnEvent) {
    return { kind: "return-trip", returnLoopId: returnEvent.returnLoopId };
  }
  return updateEvent;
}

export function buildRideUpdatePushPayload(args: {
  loopId: string;
  destination: string | null | undefined;
  kind: RideAnnouncementKind;
  phoneSharingReset: boolean;
}): JoinPushPayload {
  const destination = sanitizePushText(args.destination, 60);
  if (args.kind === "return-trip") {
    return {
      title: "Return trip added",
      body: destination
        ? `A return trip was added for your ride to ${destination}. Open Loop to see it in chat.`
        : "A return trip was added for your ride. Open Loop to see it in chat.",
      url: `/?loop=${args.loopId}`,
      tag: `loop-ride-update-${args.loopId}`,
    };
  }
  const base = destination
    ? `The host updated your ride to ${destination}. Open Loop to check the new details.`
    : "The host updated your ride. Open Loop to check the new details.";
  return {
    title: "Your ride was updated",
    body: args.phoneSharingReset
      ? `${base} Phone sharing was reset to off — opt in again on the ride page if you still want to share your number.`
      : base,
    url: `/?loop=${args.loopId}`,
    // One notification slot per ride: repeat updates replace, not stack.
    tag: `loop-ride-update-${args.loopId}`,
  };
}
