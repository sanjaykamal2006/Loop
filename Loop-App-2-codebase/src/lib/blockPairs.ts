/**
 * Server-side block-pair filtering for push dispatch (20261133).
 *
 * Blocking is secret: a blocked person must not learn about the
 * blocker's rides/actions through push. Every actor-triggered push
 * (join, chat, cancel, ride-update, departure reminder) therefore
 * drops recipients in a block pair with the actor, in either
 * direction. Route alerts already filtered in their route.
 *
 * Fail closed: if the block lookup cannot be performed, nobody is
 * pushed. A missed push is recoverable; leaking a blocked person's
 * activity is not. (When service credentials are absent push cannot
 * be sent at all anyway, so failing closed changes nothing.)
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger";
import type { Database } from "./database.types";

export type BlockPairAdminClient = SupabaseClient<Database>;

function serviceClient(): BlockPairAdminClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Recipients NOT in a block pair with `actorId`. The actor themselves
 * is always kept (reminders include the host).
 */
export async function filterRecipientsNotBlockedWithActor(
  actorId: string | null | undefined,
  recipientIds: string[],
  adminClient?: BlockPairAdminClient
): Promise<string[]> {
  const recipients = Array.from(new Set(recipientIds.filter(Boolean)));
  if (!actorId || recipients.length === 0) return recipients;
  const others = recipients.filter((id) => id !== actorId);
  if (others.length === 0) return recipients;

  const admin = adminClient ?? serviceClient();
  if (!admin) {
    logger.warn("blockPairs: service credentials missing; failing closed (no push)");
    return recipients.filter((id) => id === actorId);
  }

  let blockedByActor, blockedActor;
  try {
    [blockedByActor, blockedActor] = await Promise.all([
    admin
      .from("user_blocks")
      .select("blocked_id")
      .eq("blocker_id", actorId)
      .in("blocked_id", others),
    admin
      .from("user_blocks")
      .select("blocker_id")
      .eq("blocked_id", actorId)
      .in("blocker_id", others),
    ]);
  } catch (err) {
    logger.warn("blockPairs: lookup threw; failing closed (no push):", err);
    return recipients.filter((id) => id === actorId);
  }
  if (blockedByActor.error || blockedActor.error) {
    logger.warn(
      "blockPairs: lookup failed; failing closed (no push):",
      blockedByActor.error?.message ?? blockedActor.error?.message
    );
    return recipients.filter((id) => id === actorId);
  }

  const excluded = new Set<string>([
    ...(blockedByActor.data ?? []).map((r) => r.blocked_id),
    ...(blockedActor.data ?? []).map((r) => r.blocker_id),
  ]);
  return recipients.filter((id) => !excluded.has(id));
}
