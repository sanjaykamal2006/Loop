/**
 * Server-side dispatch for the ride-cancelled push.
 *
 * Callers must already have verified, from the database, that the ride is
 * actually cancelled and who its joined members are — this helper trusts
 * `recipientIds` (host already excluded) and only owns dedupe + send.
 * Used by POST /api/push/notify-cancel (host-initiated cancel, verified
 * against loops.creator_id/status/status_changed_at) and by account
 * deletion (which cancels shared rides server-side and detaches the host,
 * so the route's creator check could never pass afterwards).
 */

import { logger } from "./logger";
import { checkRateLimit, releaseRateLimit } from "./rateLimit";
import { sendWebPushNotification } from "./webPush";
import { filterRecipientsNotBlockedWithActor } from "./blockPairs";
import { buildCancelPushPayload } from "./pushNotifyCancel";

export interface CancelPushResult {
  notified: boolean;
  reason?: "no_recipients" | "duplicate";
  sent: number;
  failed: number;
}

// A cancelled ride can never reopen (DB-enforced), so one cancel alert per
// ride ever is correct; the window only needs to outlive the ride row,
// which purge removes at departure + 7d.
const CANCEL_DEDUPE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export async function dispatchRideCancelledPush(args: {
  loopId: string;
  destination: string | null | undefined;
  recipientIds: string[];
  /** Host: recipients in a block pair with them are never pinged. */
  actorId?: string | null;
}): Promise<CancelPushResult> {
  const recipientIds = await filterRecipientsNotBlockedWithActor(
    args.actorId,
    Array.from(new Set(args.recipientIds))
  );
  if (recipientIds.length === 0) {
    return { notified: false, reason: "no_recipients", sent: 0, failed: 0 };
  }

  // Dedupe: repeated cancel calls (double-tap, RPC + fallback update,
  // deletion retry) notify members at most once.
  const dedupeKey = `push-notify-cancel:${args.loopId}`;
  const dedupe = await checkRateLimit(dedupeKey, 1, CANCEL_DEDUPE_WINDOW_MS);
  if (!dedupe.allowed) {
    return { notified: false, reason: "duplicate", sent: 0, failed: 0 };
  }

  const payload = buildCancelPushPayload({
    loopId: args.loopId,
    destination: args.destination,
  });
  const result = await sendWebPushNotification({ userIds: recipientIds, payload });

  // Total failure (push service down / not configured) must not consume the
  // one-shot dedupe slot: release it so a retry can still alert members.
  // Partial success keeps the slot — re-sending would double-notify those
  // who already got it. "Nobody subscribed" (0 sent, 0 failed, configured)
  // also keeps it: there was nothing to deliver.
  if (result.sent === 0 && (result.failed > 0 || result.configured === false)) {
    logger.warn(
      `push notify-cancel: total send failure for loop ${args.loopId} (failed=${result.failed}, configured=${result.configured}); releasing dedupe for retry`
    );
    await releaseRateLimit(dedupeKey);
  }

  return { notified: result.sent > 0, sent: result.sent, failed: result.failed };
}
