/**
 * Server-side dispatch for the host ride-update push.
 *
 * Callers must already have verified, from the database, that the
 * caller is the ride's host and just posted a real announcement there
 * — this helper trusts `recipientIds` (host already excluded) and
 * only owns the per-recipient cap + send. Used by
 * POST /api/push/notify-ride-update.
 *
 * Cap: at most one ping per ride per recipient per 10 minutes, via
 * the shared rate_limits-backed limiter (checkRateLimit), so the cap
 * holds across serverless instances. A host editing repeatedly
 * therefore pings each member once, then stays quiet until the
 * window rolls; every edit still lands in chat either way.
 */

import { logger } from "./logger";
import { checkRateLimit, releaseRateLimit } from "./rateLimit";
import { sendWebPushNotification } from "./webPush";
import { filterRecipientsNotBlockedWithActor } from "./blockPairs";
import {
  RIDE_UPDATE_PUSH_CAP_WINDOW_MS,
  buildRideUpdatePushPayload,
  rideUpdatePushCapKey,
  type RideAnnouncementKind,
} from "./pushNotifyRideUpdate";

export interface RideUpdatePushResult {
  notified: boolean;
  reason?: "no_recipients" | "capped";
  sent: number;
  failed: number;
  /** Recipients whose 10-minute slot was already used. */
  cappedRecipientIds: string[];
}

export async function dispatchRideUpdatePush(args: {
  loopId: string;
  destination: string | null | undefined;
  kind: RideAnnouncementKind;
  phoneSharingReset: boolean;
  recipientIds: string[];
  /** Host: recipients in a block pair with them are never pinged. */
  actorId?: string | null;
}): Promise<RideUpdatePushResult> {
  const recipientIds = await filterRecipientsNotBlockedWithActor(
    args.actorId,
    Array.from(new Set(args.recipientIds))
  );
  if (recipientIds.length === 0) {
    return {
      notified: false,
      reason: "no_recipients",
      sent: 0,
      failed: 0,
      cappedRecipientIds: [],
    };
  }

  // Claim each recipient's slot first; only slot-holders are sent to.
  const allowedIds: string[] = [];
  const cappedRecipientIds: string[] = [];
  for (const recipientId of recipientIds) {
    const slot = await checkRateLimit(
      rideUpdatePushCapKey(args.loopId, recipientId),
      1,
      RIDE_UPDATE_PUSH_CAP_WINDOW_MS
    );
    if (slot.allowed) {
      allowedIds.push(recipientId);
    } else {
      cappedRecipientIds.push(recipientId);
    }
  }

  if (allowedIds.length === 0) {
    return {
      notified: false,
      reason: "capped",
      sent: 0,
      failed: 0,
      cappedRecipientIds,
    };
  }

  const payload = buildRideUpdatePushPayload({
    loopId: args.loopId,
    destination: args.destination,
    kind: args.kind,
    phoneSharingReset: args.phoneSharingReset,
  });
  // sendWebPushNotification only delivers to users with a stored push
  // subscription and prunes dead ones — unsubscribed members are skipped.
  const result = await sendWebPushNotification({ userIds: allowedIds, payload });

  // Release the cap slot of anyone the push never reached (every
  // subscription failed, or push was not configured at all) so the
  // next announcement can retry them. Members who received it — and
  // members with no subscription, who cannot be reached either way —
  // keep their slot: re-sending would double-ping the first group.
  const reachedIds = new Set(result.sentUserIds);
  const unreachedIds =
    result.configured === false
      ? allowedIds
      : result.failedUserIds.filter((id) => !reachedIds.has(id));
  if (unreachedIds.length > 0) {
    logger.warn(
      `push notify-ride-update: ${unreachedIds.length} recipient(s) unreached for loop ${args.loopId} (sent=${result.sent}, failed=${result.failed}, configured=${result.configured}); releasing their cap slots for retry`
    );
    await Promise.all(
      unreachedIds.map((recipientId) =>
        releaseRateLimit(rideUpdatePushCapKey(args.loopId, recipientId))
      )
    );
  }

  return {
    notified: result.sent > 0,
    sent: result.sent,
    failed: result.failed,
    cappedRecipientIds,
  };
}
