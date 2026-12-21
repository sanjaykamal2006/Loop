/**
 * Pure helpers for the chat-message push notification.
 *
 * Privacy contract (round 5 decision): the ping is generic. It carries
 * NO sender name and NO message text — only that a message arrived in
 * the ride to a destination the recipients already see. The client may
 * only say "I sent a message in loop X"; sender identity, membership,
 * recipients and copy are all derived server-side.
 */

import { sanitizePushText, type JoinPushPayload } from "./pushNotifyJoin";

/** At most one chat ping per ride per recipient per this window. */
export const CHAT_PUSH_CAP_WINDOW_MS = 10 * 60 * 1000;

/**
 * A message older than this is not "just sent" and must not ping:
 * replaying the endpoint long after sending cannot resurrect a stale
 * alert. Generous vs network retries, tight vs abuse.
 */
export const CHAT_MESSAGE_RECENT_WINDOW_MS = 5 * 60 * 1000;

export function isRecentChatMessage(
  createdAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!createdAt) return false;
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return false;
  const age = nowMs - createdMs;
  // Small clock-skew allowance, same as isRecentJoin/isRecentCancel.
  return age >= -60_000 && age <= CHAT_MESSAGE_RECENT_WINDOW_MS;
}

/** Dedupe/cap key: one slot per (ride, recipient). */
export function chatPushCapKey(loopId: string, recipientId: string): string {
  return `push-notify-chat:${loopId}:${recipientId}`;
}

/**
 * Recipients = the ride's other members. The sender is always excluded,
 * duplicates collapse, and the host is included even if their
 * loop_members row is missing (creator auto-enrolment can fail).
 */
export function chatPushRecipientIds(args: {
  memberIds: (string | null | undefined)[];
  creatorId: string | null | undefined;
  senderId: string;
}): string[] {
  const ids = new Set<string>();
  for (const id of args.memberIds) {
    if (id && id !== args.senderId) ids.add(id);
  }
  if (args.creatorId && args.creatorId !== args.senderId) {
    ids.add(args.creatorId);
  }
  return Array.from(ids);
}

export function buildChatPushPayload(args: {
  loopId: string;
  destination: string | null | undefined;
}): JoinPushPayload {
  const destination = sanitizePushText(args.destination, 60);
  return {
    title: "New message",
    body: destination
      ? `New message in your ride to ${destination}`
      : "New message in your ride",
    // Relative deep link only; never client-controlled.
    url: `/?loop=${args.loopId}`,
    // One notification slot per ride: repeat pings replace, not stack.
    tag: `loop-chat-${args.loopId}`,
  };
}
