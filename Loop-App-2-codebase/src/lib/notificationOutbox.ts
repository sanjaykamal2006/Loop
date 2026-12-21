/**
 * Push outbox for user_notifications (20261134): warnings, report
 * outcomes, waitlist offers/expiry, sanctions.
 *
 * The DB writes the in-app notification (the reliable channel) with
 * push_status='pending'. This dispatcher claims pending rows and
 * sends fixed-template pushes — the client that triggers dispatch
 * cannot choose recipients or copy.
 *
 * Claiming: rows are claimed by a conditional update
 * (pending -> sent/failed is only written after the send attempt, so
 * to avoid double-send races each row is first flipped to 'failed'
 * with attempts+1 only if still pending with the attempts value we
 * read; the loser of that race skips the row. A crash between claim
 * and send leaves the row 'failed', which is retried while
 * attempts < 3. Push is best-effort; the in-app row always remains.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger";
import { sendWebPushNotification, type PushPayload } from "./webPush";
import type { Database } from "./database.types";

export type OutboxAdminClient = SupabaseClient<Database>;

const MAX_ATTEMPTS = 3;
const BATCH = 50;

export function notificationPushPayload(kind: string, loopId: string | null): PushPayload {
  const rideUrl = loopId ? `/rides/${loopId}` : "/";
  switch (kind) {
    case "warning":
      return {
        title: "Warning from Loop",
        body: "Loop issued you a warning. Open Loop to see why.",
        url: "/profile",
        tag: "loop-warning",
      };
    case "report_outcome":
      return {
        title: "Report update",
        body: "Action was taken on a report you sent.",
        url: "/",
        tag: "loop-report-outcome",
      };
    case "waitlist_offer":
      return {
        title: "A seat opened for you",
        body: "A seat on a ride you're waiting for is held for 15 minutes. Open the ride to claim it.",
        url: rideUrl,
        tag: `loop-waitlist-${loopId ?? "offer"}`,
      };
    case "waitlist_expired":
      return {
        title: "Seat offer expired",
        body: "Your 15-minute seat offer expired, so the seat went to the next person waiting.",
        url: rideUrl,
        tag: `loop-waitlist-${loopId ?? "expired"}`,
      };
    case "sanction":
      return {
        title: "Account suspended",
        body: "Your Loop account is suspended by moderation. Open Loop for details.",
        url: "/profile",
        tag: "loop-sanction",
      };
    case "sanction_lifted":
      return {
        title: "Suspension lifted",
        body: "Your Loop suspension has been lifted. You can use Loop normally again.",
        url: "/",
        tag: "loop-sanction-lifted",
      };
    default:
      return { title: "Loop update", body: "You have a new update in Loop.", url: "/" };
  }
}

export interface OutboxDispatchResult {
  claimed: number;
  sent: number;
  failed: number;
  skipped: number;
}

function serviceClient(): OutboxAdminClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export async function dispatchNotificationOutbox(
  adminClient?: OutboxAdminClient,
  limit = BATCH
): Promise<OutboxDispatchResult> {
  const result: OutboxDispatchResult = { claimed: 0, sent: 0, failed: 0, skipped: 0 };
  const admin = adminClient ?? serviceClient();
  if (!admin) {
    logger.warn("notificationOutbox: service credentials missing; skipping");
    return result;
  }

  const { data: rows, error } = await admin
    .from("user_notifications")
    .select("id, user_id, kind, loop_id, push_status, push_attempts, created_at")
    .in("push_status", ["pending", "failed"])
    .lt("push_attempts", MAX_ATTEMPTS)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) {
    logger.warn("notificationOutbox: lookup failed:", error.message);
    return result;
  }

  for (const row of rows ?? []) {
    // Claim: only the dispatcher that flips this exact attempts value
    // sends. 'failed' as the claim state means a crash mid-send is
    // retried (attempts < MAX_ATTEMPTS) instead of double-sent.
    const { data: claimedRows, error: claimError } = await admin
      .from("user_notifications")
      .update({ push_status: "failed", push_attempts: row.push_attempts + 1 })
      .eq("id", row.id)
      .eq("push_attempts", row.push_attempts)
      .in("push_status", ["pending", "failed"])
      .select("id");
    if (claimError || !claimedRows || claimedRows.length === 0) {
      result.skipped++;
      continue;
    }
    result.claimed++;

    const payload = notificationPushPayload(row.kind, row.loop_id);
    const send = await sendWebPushNotification({ userIds: [row.user_id], payload });

    if (send.sent > 0) {
      await admin
        .from("user_notifications")
        .update({ push_status: "sent" })
        .eq("id", row.id);
      result.sent++;
    } else if (send.configured && send.failed === 0) {
      // Nobody subscribed: nothing to deliver, do not retry forever.
      await admin
        .from("user_notifications")
        .update({ push_status: "skipped" })
        .eq("id", row.id);
      result.skipped++;
    } else {
      // Leave 'failed' with the incremented attempt count for retry.
      result.failed++;
    }
  }

  return result;
}
