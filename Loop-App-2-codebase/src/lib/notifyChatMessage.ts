/**
 * Server-side dispatch for the generic chat-message push.
 *
 * Callers must already have verified, from the database, that the sender
 * is a member of the ride and just sent a message there — this helper
 * trusts `recipientIds` (sender already excluded) and only owns the
 * per-recipient cap + send. Used by POST /api/push/notify-chat.
 *
 * Cap: at most one ping per ride per recipient per 10 minutes, via the
 * shared rate_limits-backed limiter (checkRateLimit), so the cap holds
 * across serverless instances. A busy chat therefore pings each member
 * once, then stays quiet until the window rolls.
 */

import { logger } from "./logger";
import { checkRateLimit, releaseRateLimit } from "./rateLimit";
import { sendWebPushNotification } from "./webPush";
import { filterRecipientsNotBlockedWithActor } from "./blockPairs";
import {
  CHAT_PUSH_CAP_WINDOW_MS,
  buildChatPushPayload,
  chatPushCapKey,
} from "./pushNotifyChat";

export interface ChatPushResult {
  notified: boolean;
  reason?: "no_recipients" | "capped";
  sent: number;
  failed: number;
  /** Recipients whose 10-minute slot was already used. */
  cappedRecipientIds: string[];
}

export async function dispatchChatMessagePush(args: {
  loopId: string;
  destination: string | null | undefined;
  recipientIds: string[];
  /** Sender: recipients in a block pair with them are never pinged. */
  actorId?: string | null;
}): Promise<ChatPushResult> {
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
      chatPushCapKey(args.loopId, recipientId),
      1,
      CHAT_PUSH_CAP_WINDOW_MS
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

  const payload = buildChatPushPayload({
    loopId: args.loopId,
    destination: args.destination,
  });
  // sendWebPushNotification only delivers to users with a stored push
  // subscription and prunes dead ones — unsubscribed members are skipped.
  const result = await sendWebPushNotification({ userIds: allowedIds, payload });

  // Total failure (push service down / not configured) must not consume
  // everyone's 10-minute slot: release so the next message can retry.
  // Partial success keeps the slots — re-sending would double-ping those
  // who already got it. "Nobody subscribed" (0 sent, 0 failed,
  // configured) also keeps them: there was nothing to deliver.
  if (result.sent === 0 && (result.failed > 0 || result.configured === false)) {
    logger.warn(
      `push notify-chat: total send failure for loop ${args.loopId} (failed=${result.failed}, configured=${result.configured}); releasing cap slots for retry`
    );
    await Promise.all(
      allowedIds.map((recipientId) =>
        releaseRateLimit(chatPushCapKey(args.loopId, recipientId))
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
