/**
 * Pure helpers for the host ride-update push (edit + return-trip
 * announcements).
 *
 * Privacy contract, same shape as the chat ping: the client may only
 * say "I announced an update in loop X". The server verifies from the
 * database that the caller is the ride's host and really posted a
 * recent announcement there, derives recipients (the ride's other
 * members) and fixed copy itself, and never puts announcement text,
 * the host's name, or contact details in the payload. The one detail
 * carried is whether phone sharing was reset — read server-side from
 * the announcement row the host posted (the same line members read in
 * chat), because members must learn their number-sharing consent was
 * switched off without having to open the app first.
 */

import { sanitizePushText, type JoinPushPayload } from "./pushNotifyJoin";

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

/**
 * Classify a host announcement message. Only the two announcement
 * shapes the app itself posts count — an ordinary chat message from
 * the host is a chat ping, not a ride-update ping. Returns null for
 * anything else. The return-trip shape carries the new ride's id in
 * `[return_loop:<uuid>]`; the caller must still verify that ride
 * exists and belongs to the host before pushing.
 */
export function classifyRideAnnouncement(
  content: string | null | undefined
): { kind: RideAnnouncementKind; returnLoopId: string | null } | null {
  if (!content) return null;
  if (content.startsWith("[Update] Ride updated by host")) {
    return { kind: "update", returnLoopId: null };
  }
  const returnMatch = content.match(
    /^Return trip available! Check it out \[return_loop:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i
  );
  if (returnMatch) {
    return { kind: "return-trip", returnLoopId: returnMatch[1] };
  }
  return null;
}

/**
 * True when the announcement carries the phone-sharing reset line the
 * edit flow posts when the DB resets consent (route change or earlier
 * departure). Exact-prefix match on the app's own wording.
 */
export function announcementResetsPhoneSharing(
  content: string | null | undefined
): boolean {
  return Boolean(content && content.includes("Phone sharing reset:"));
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
