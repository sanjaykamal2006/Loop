"use client";

import { logger } from "@/lib/logger";

/**
 * Fire-and-forget client triggers for the server-derived push routes.
 * The client only ever names the ride; the server verifies the
 * caller, derives recipients and copy from the database, and (for
 * route alerts) returns a bare success so the host learns nothing
 * about private alerts. A failure here must never affect the ride
 * action that triggered it.
 */
function postPushTrigger(
  path: string,
  loopId: string,
  accessToken: string | null | undefined
): void {
  if (!loopId || !accessToken) return;
  void fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ loopId }),
    keepalive: true,
  }).catch((notifyErr) => {
    logger.warn(`Push notification request to ${path} failed:`, notifyErr);
  });
}

/**
 * After creating a ride (normal or return) or editing one into a new
 * route/date: ask the server to push students whose private route
 * alert matches. The host is never told who or how many matched.
 */
export function notifyRouteAlertPush(
  loopId: string,
  accessToken: string | null | undefined
): void {
  postPushTrigger("/api/push/notify-route-alert", loopId, accessToken);
}

/**
 * After posting a host announcement (ride edit or return-trip notice)
 * in the ride's chat: ask the server to push the ride's other members
 * a generic update ping. Call only once the announcement has landed —
 * the server verifies it from the database.
 */
export function notifyRideUpdatePush(
  loopId: string,
  accessToken: string | null | undefined
): void {
  postPushTrigger("/api/push/notify-ride-update", loopId, accessToken);
}
