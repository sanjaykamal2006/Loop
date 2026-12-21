/**
 * Server-side dispatch for departure reminders and route-alert pushes.
 *
 * Callers must already have verified the ride from the database (live
 * status, departure, creator/members) — these helpers trust the ride
 * fields they are given and own only claim/dedupe + send, mirroring
 * dispatchRideCancelledPush / dispatchChatMessagePush.
 *
 * Dedupe is claim-first in Postgres (departure_reminder_log /
 * route_alert_notifications, service-role only): INSERT ... ON CONFLICT
 * DO NOTHING via upsert(ignoreDuplicates) and push only to rows this
 * call actually claimed, so overlapping cron ticks or retried client
 * calls cannot double-send. Claims are released for exactly the users
 * the push never reached — a total send failure (push down / VAPID
 * missing) releases all of this call's claims, and a partial failure
 * releases only the failed users' claims, so a later tick/call can
 * retry them inside the window without double-notifying anyone who
 * already got it. "Nobody subscribed" (0 sent, 0 failed, configured)
 * keeps the claim: there was nothing to deliver to.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger";
import { sendWebPushNotification } from "./webPush";
import { filterRecipientsNotBlockedWithActor } from "./blockPairs";
import {
  buildReminderPushPayload,
  buildRouteAlertPushPayload,
  type ReminderKind,
} from "./reminders";
import type { Database } from "./database.types";

export type AdminClient = SupabaseClient<Database>;

export interface ReminderDispatchResult {
  claimed: number;
  sent: number;
  failed: number;
}

/**
 * Claim + send one reminder kind for one ride to the given members
 * (host included by the caller when they are a member/creator).
 */
export async function dispatchDepartureReminder(args: {
  adminClient: AdminClient;
  loopId: string;
  destination: string | null | undefined;
  departureTime: string;
  kind: ReminderKind;
  memberIds: string[];
  nowMs?: number;
  /** Host: members in a block pair with them get no reminder. */
  hostId?: string | null;
}): Promise<ReminderDispatchResult> {
  const memberIds = await filterRecipientsNotBlockedWithActor(
    args.hostId,
    Array.from(new Set(args.memberIds.filter(Boolean))),
    args.adminClient
  );
  if (memberIds.length === 0) return { claimed: 0, sent: 0, failed: 0 };

  const { data: claimedRows, error: claimError } = await args.adminClient
    .from("departure_reminder_log")
    .upsert(
      memberIds.map((userId) => ({
        loop_id: args.loopId,
        user_id: userId,
        kind: args.kind,
      })),
      { onConflict: "loop_id,user_id,kind", ignoreDuplicates: true }
    )
    .select("user_id");

  if (claimError) {
    logger.error(
      `departure reminder claim failed for loop ${args.loopId}:`,
      claimError.message
    );
    return { claimed: 0, sent: 0, failed: memberIds.length };
  }

  const claimedIds = (claimedRows ?? []).map((r) => r.user_id);
  if (claimedIds.length === 0) return { claimed: 0, sent: 0, failed: 0 };

  const payload = buildReminderPushPayload({
    loopId: args.loopId,
    destination: args.destination,
    departureTime: args.departureTime,
    nowMs: args.nowMs,
  });
  const result = await sendWebPushNotification({
    userIds: claimedIds,
    payload,
  });

  const reachedIds = new Set(result.sentUserIds ?? []);
  const unreachedIds =
    result.configured === false
      ? claimedIds
      : (result.failedUserIds ?? []).filter(
          (id) => claimedIds.includes(id) && !reachedIds.has(id)
        );
  if (unreachedIds.length > 0) {
    logger.warn(
      `departure reminder send failure for loop ${args.loopId} kind=${args.kind} (sent=${result.sent}, failed=${result.failed}, configured=${result.configured}); releasing ${unreachedIds.length} unreached claim(s) for retry`
    );
    const { error: releaseError } = await args.adminClient
      .from("departure_reminder_log")
      .delete()
      .eq("loop_id", args.loopId)
      .eq("kind", args.kind)
      .in("user_id", unreachedIds);
    if (releaseError) {
      logger.error(
        `departure reminder claim release failed for loop ${args.loopId}:`,
        releaseError.message
      );
    }
  }

  return { claimed: claimedIds.length, sent: result.sent, failed: result.failed };
}

export interface RouteAlertDispatchResult {
  claimed: number;
  sent: number;
  failed: number;
  /**
   * Claimed users the push never reached (every subscription failed,
   * or push unconfigured). Their claims are released here; the caller
   * releases their re-push window slots so a later trigger can retry.
   */
  failedUserIds: string[];
}

/**
 * Claim + send route-alert pushes for one created-or-edited ride to the
 * students whose alerts matched (matching/eligibility is the caller's
 * job; one claim row per alert, so a student with two matching alerts
 * is still pushed once — the caller dedupes by user, keeping one
 * alert id per user).
 */
export async function dispatchRouteAlertPush(args: {
  adminClient: AdminClient;
  loopId: string;
  startPoint: string | null | undefined;
  destination: string | null | undefined;
  matches: { alertId: string; userId: string }[];
}): Promise<RouteAlertDispatchResult> {
  const byUser = new Map<string, string>();
  for (const match of args.matches) {
    if (match.alertId && match.userId && !byUser.has(match.userId)) {
      byUser.set(match.userId, match.alertId);
    }
  }
  if (byUser.size === 0) {
    return { claimed: 0, sent: 0, failed: 0, failedUserIds: [] };
  }

  const { data: claimedRows, error: claimError } = await args.adminClient
    .from("route_alert_notifications")
    .upsert(
      Array.from(byUser.entries()).map(([userId, alertId]) => ({
        alert_id: alertId,
        loop_id: args.loopId,
        user_id: userId,
      })),
      { onConflict: "alert_id,loop_id", ignoreDuplicates: true }
    )
    .select("alert_id, user_id");

  if (claimError) {
    logger.error(
      `route alert claim failed for loop ${args.loopId}:`,
      claimError.message
    );
    return {
      claimed: 0,
      sent: 0,
      failed: byUser.size,
      failedUserIds: Array.from(byUser.keys()),
    };
  }

  const claimed = claimedRows ?? [];
  if (claimed.length === 0) {
    return { claimed: 0, sent: 0, failed: 0, failedUserIds: [] };
  }

  const payload = buildRouteAlertPushPayload({
    loopId: args.loopId,
    startPoint: args.startPoint,
    destination: args.destination,
  });
  const result = await sendWebPushNotification({
    userIds: claimed.map((r) => r.user_id),
    payload,
  });

  const reachedIds = new Set(result.sentUserIds ?? []);
  const unreached = claimed.filter(
    (r) =>
      result.configured === false ||
      ((result.failedUserIds ?? []).includes(r.user_id) &&
        !reachedIds.has(r.user_id))
  );
  if (unreached.length > 0) {
    logger.warn(
      `route alert send failure for loop ${args.loopId} (sent=${result.sent}, failed=${result.failed}, configured=${result.configured}); releasing ${unreached.length} unreached claim(s) for retry`
    );
    const { error: releaseError } = await args.adminClient
      .from("route_alert_notifications")
      .delete()
      .eq("loop_id", args.loopId)
      .in(
        "alert_id",
        unreached.map((r) => r.alert_id)
      );
    if (releaseError) {
      logger.error(
        `route alert claim release failed for loop ${args.loopId}:`,
        releaseError.message
      );
    }
  }

  return {
    claimed: claimed.length,
    sent: result.sent,
    failed: result.failed,
    failedUserIds: unreached.map((r) => r.user_id),
  };
}
