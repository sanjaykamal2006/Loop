import { setVapidDetails, sendNotification } from "web-push";
import { createClient } from "@supabase/supabase-js";
import { logger } from "./logger";
import type { Database } from "./database.types";
import { isAllowedPushEndpoint } from "./pushValidation";

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface SendPushOptions {
  userIds: string[];
  payload: PushPayload;
}

export interface SendPushResult {
  sent: number;
  failed: number;
  pruned: number;
  /**
   * False when push could not even be attempted (VAPID keys or service
   * credentials missing). Lets callers distinguish "nobody subscribed"
   * (sent 0, failed 0, configured true) from a total send failure whose
   * dedupe slot should be released for retry.
   */
  configured: boolean;
  /** Users with at least one subscription that accepted the push. */
  sentUserIds: string[];
  /**
   * Users with at least one subscription that failed (a user can be in
   * both lists when one device accepted and another did not). Lets
   * dedupe-owning callers release claims only for users the push never
   * reached, instead of keeping a partial failure's claims forever.
   * Users with no subscription appear in neither list.
   */
  failedUserIds: string[];
}

/**
 * Configure VAPID details for web-push library using environment variables.
 * Returns true if configured properly, false otherwise.
 */
export function configureWebPush(): boolean {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@loop-vitap.edu";

  if (!publicKey || !privateKey) {
    logger.warn("Web Push VAPID keys not configured. Skipping push send.");
    return false;
  }

  try {
    setVapidDetails(subject, publicKey, privateKey);
    return true;
  } catch (err) {
    logger.error("Failed to configure Web Push VAPID details:", err);
    return false;
  }
}

/**
 * Server-side Web Push dispatcher.
 * Dispatches encrypted Web Push notifications to all active subscriptions of target users.
 * Automatically prunes expired (404/410) subscriptions from the database.
 */
export async function sendWebPushNotification({
  userIds,
  payload,
}: SendPushOptions): Promise<SendPushResult> {
  const result: SendPushResult = {
    sent: 0,
    failed: 0,
    pruned: 0,
    configured: true,
    sentUserIds: [],
    failedUserIds: [],
  };
  const sentUserIdSet = new Set<string>();
  const failedUserIdSet = new Set<string>();
  const finish = (): SendPushResult => {
    result.sentUserIds = Array.from(sentUserIdSet);
    result.failedUserIds = Array.from(failedUserIdSet);
    return result;
  };

  if (!userIds || userIds.length === 0) {
    return finish();
  }

  const isConfigured = configureWebPush();
  if (!isConfigured) {
    result.configured = false;
    return finish();
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    logger.error("Supabase service role credentials not configured for web push");
    result.configured = false;
    return finish();
  }

  const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey);

  // Fetch all subscriptions for the target users, paginated: an
  // unpaginated PostgREST read silently truncates at the server row
  // cap, which would drop later recipients without any error.
  const subscriptions: {
    id: string;
    user_id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }[] = [];
  const SUBSCRIPTION_PAGE_SIZE = 500;
  for (let offset = 0; ; offset += SUBSCRIPTION_PAGE_SIZE) {
    const { data: page, error } = await adminClient
      .from("push_subscriptions")
      .select("id, user_id, endpoint, p256dh, auth")
      .in("user_id", userIds)
      .order("id", { ascending: true })
      .range(offset, offset + SUBSCRIPTION_PAGE_SIZE - 1);
    if (error) {
      logger.error("Failed to query push_subscriptions:", error.message);
      // A lookup failure is a total send failure, not "nobody subscribed":
      // count it so dedupe slots are released for retry.
      result.failed = userIds.length;
      for (const userId of userIds) failedUserIdSet.add(userId);
      return finish();
    }
    subscriptions.push(...(page ?? []));
    if (!page || page.length < SUBSCRIPTION_PAGE_SIZE) break;
  }

  if (subscriptions.length === 0) {
    return finish();
  }

  const stringPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url || "/",
    tag: payload.tag,
  });

  // Defence in depth: never POST to a stored endpoint that is not a known
  // push service (legacy rows predate the DB allowlist constraint).
  const deliverable = subscriptions.filter((sub) => {
    if (isAllowedPushEndpoint(sub.endpoint)) return true;
    result.failed++;
    failedUserIdSet.add(sub.user_id);
    logger.warn(`Skipping push subscription with disallowed endpoint for user ${sub.user_id}`);
    return false;
  });

  const endpointsToPrune: string[] = [];

  // Bounded fan-out: at most 10 concurrent deliveries, so a large recipient
  // batch cannot open unbounded outbound connections.
  const CONCURRENCY = 10;
  for (let i = 0; i < deliverable.length; i += CONCURRENCY) {
    await Promise.allSettled(
      deliverable.slice(i, i + CONCURRENCY).map(async (sub) => {
        const pushSubscription = {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        };

        try {
          await sendNotification(pushSubscription, stringPayload);
          result.sent++;
          sentUserIdSet.add(sub.user_id);
        } catch (pushErr: unknown) {
          result.failed++;
          failedUserIdSet.add(sub.user_id);
          const statusCode = (pushErr as { statusCode?: number })?.statusCode;
          // 404 or 410 Gone means the subscription has expired or was revoked by the user/browser
          if (statusCode === 404 || statusCode === 410) {
            endpointsToPrune.push(sub.endpoint);
          } else {
            logger.warn(`Push delivery failed for user ${sub.user_id}:`, pushErr);
          }
        }
      })
    );
  }

  // Prune dead subscriptions in batch
  if (endpointsToPrune.length > 0) {
    const { error: pruneError } = await adminClient
      .from("push_subscriptions")
      .delete()
      .in("endpoint", endpointsToPrune);

    if (pruneError) {
      logger.warn("Failed to prune expired push subscriptions:", pruneError.message);
    } else {
      result.pruned = endpointsToPrune.length;
    }
  }

  return finish();
}
