/**
 * Pure helpers for the ride-cancelled push notification.
 *
 * Mirrors pushNotifyJoin: the client may only say "loop X was cancelled".
 * Recipients and copy are always derived server-side from the database
 * (joined members minus the host; fixed template with the destination the
 * members already see), so a member can never fabricate a cancellation
 * alert or control its wording.
 */

import { sanitizePushText, type JoinPushPayload } from "./pushNotifyJoin";

/**
 * A cancellation older than this is not "just cancelled" and must not push:
 * passengers have long since seen it in the app, and a late first call must
 * not resurrect a stale alert. Generous vs the join window so a retry after
 * a failed send still lands.
 */
export const CANCEL_NOTIFY_WINDOW_MS = 60 * 60 * 1000;

export function isRecentCancel(
  statusChangedAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!statusChangedAt) return false;
  const changedMs = new Date(statusChangedAt).getTime();
  if (!Number.isFinite(changedMs)) return false;
  const age = nowMs - changedMs;
  // Small clock-skew allowance, same as isRecentJoin.
  return age >= -60_000 && age <= CANCEL_NOTIFY_WINDOW_MS;
}

export function buildCancelPushPayload(args: {
  loopId: string;
  destination: string | null | undefined;
}): JoinPushPayload {
  const destination = sanitizePushText(args.destination, 60);
  return {
    title: "Ride cancelled",
    body: destination
      ? `Your ride to ${destination} was cancelled by the host.`
      : "Your ride was cancelled by the host.",
    // Relative deep link only; never client-controlled.
    url: `/?loop=${args.loopId}`,
    // One notification slot per ride; replaces any join alert for it.
    tag: `loop-cancel-${args.loopId}`,
  };
}
