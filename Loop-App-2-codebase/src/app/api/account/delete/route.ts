import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/requestBody";
import {
  hasTypedConfirmation,
  isRecentSignIn,
  parseDeleteBody,
} from "@/lib/accountDeleteAuth";
import { dispatchRideCancelledPush } from "@/lib/notifyRideCancelled";
import { dispatchNotificationOutbox } from "@/lib/notificationOutbox";
import { isRideExpired } from "@/lib/pushNotifyJoin";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

const GENERIC_ERROR = "Unable to delete the account right now. Please try again later.";
const PARTIAL_ERROR =
  "Account deletion did not finish. Some of your hosted rides may already have been cancelled and detached from your account. Please try again to complete deletion.";

type DbResult = { error: { message: string } | null };

/**
 * Fail-closed guard for every admin query in this route.
 *
 * A silent failure mid-deletion (for example failing to load the user's rides)
 * previously fell through and continued deleting rows, which could orphan
 * rides or leave a half-deleted account. Any error aborts the whole operation;
 * the internal message is logged, never returned to the caller.
 */
function assertOk(result: DbResult, step: string): void {
  if (result.error) {
    logger.error(`Account delete failed at step "${step}":`, result.error.message);
    throw new Error(`account-delete:${step}`);
  }
}

type AdminClient = ReturnType<typeof createClient<Database>>;

/**
 * Deletes the user's avatar objects through the Storage API (service role).
 * Deleting storage.objects rows in SQL is blocked by Supabase
 * (storage.protect_delete) and does not remove the underlying objects.
 * Objects are named `<userId>-<ts>.<ext>` at the bucket root, with a legacy
 * `<userId>/...` folder shape; both are listed and removed, prefix-checked
 * so another user's objects can never be touched.
 */
async function deleteAvatarObjects(adminClient: AdminClient, userId: string): Promise<void> {
  const bucket = adminClient.storage.from("avatars");
  const paths = new Set<string>();
  const PAGE = 1000;

  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list("", {
      limit: PAGE,
      offset,
      search: userId,
    });
    if (error) {
      logger.error('Account delete failed at step "list avatar objects":', error.message);
      throw new Error("account-delete:list-avatar-objects");
    }
    const entries = data ?? [];
    for (const entry of entries) {
      if (entry.name.startsWith(`${userId}-`)) paths.add(entry.name);
    }
    if (entries.length < PAGE) break;
  }

  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(userId, { limit: PAGE, offset });
    if (error) {
      logger.error('Account delete failed at step "list avatar folder":', error.message);
      throw new Error("account-delete:list-avatar-folder");
    }
    const entries = data ?? [];
    for (const entry of entries) {
      // Folder entries have no id; only real objects can be removed.
      if (entry.id) paths.add(`${userId}/${entry.name}`);
    }
    if (entries.length < PAGE) break;
  }

  const all = Array.from(paths);
  for (let i = 0; i < all.length; i += PAGE) {
    const { error } = await bucket.remove(all.slice(i, i + PAGE));
    if (error) {
      logger.error('Account delete failed at step "remove avatar objects":', error.message);
      throw new Error("account-delete:remove-avatar-objects");
    }
  }
}

/**
 * Removes the user's id from every message's reactions map
 * (Record<emoji, userId[]>), including reactions on other people's
 * messages. There is no RPC for this, so scan messages with non-empty
 * reactions in pages and update only rows that actually contain the id.
 */
async function scrubReactions(adminClient: AdminClient, userId: string): Promise<void> {
  const PAGE = 500;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await adminClient
      .from("messages")
      .select("id, reactions")
      .not("reactions", "is", null)
      .order("id", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) {
      logger.error('Account delete failed at step "scan reactions":', error.message);
      throw new Error("account-delete:scan-reactions");
    }
    const rows = data ?? [];
    for (const row of rows) {
      const reactions = row.reactions;
      if (!reactions || typeof reactions !== "object" || Array.isArray(reactions)) continue;
      let changed = false;
      const next: Record<string, string[]> = {};
      for (const [emoji, ids] of Object.entries(reactions as Record<string, unknown>)) {
        if (!Array.isArray(ids)) continue;
        const kept = ids.filter((id): id is string => typeof id === "string" && id !== userId);
        if (kept.length !== ids.length) changed = true;
        if (kept.length > 0) next[emoji] = kept;
      }
      if (!changed) continue;
      assertOk(
        await adminClient.from("messages").update({ reactions: next }).eq("id", row.id),
        "scrub reaction"
      );
    }
    if (rows.length < PAGE) break;
  }
}

export async function POST(req: NextRequest) {
  // Set once any hosted ride has been cancelled/detached, so a later
  // failure can honestly disclose the partial state instead of implying
  // nothing happened.
  let hostedRidesTouched = false;
  try {
    const authHeader = req.headers.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Missing or invalid authorization header" }, { status: 401 });
    }
    const token = authHeader.replace("Bearer ", "").trim();

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseServiceKey || !supabaseUrl || !supabaseAnonKey) {
      logger.error("Account delete: server configuration is incomplete");
      return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
    }

    // 1. Verify user identity using the caller's own access token
    const userClient = createClient<Database>(supabaseUrl, supabaseAnonKey);
    const { data: { user }, error: userError } = await userClient.auth.getUser(token);

    if (userError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const userId = user.id;

    // 1b. Re-authentication gate: a session token alone (e.g. stolen from a
    //     shared device) must not suffice for irreversible deletion. Require
    //     typed confirmation plus either the account password (verified
    //     server-side below) or a sign-in within the last 10 minutes.
    const parsedBody = await readJsonBody(req, 2048);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error === "too_large" ? "Request body too large" : "Invalid JSON body" },
        { status: parsedBody.error === "too_large" ? 413 : 400 }
      );
    }
    const deleteBody = parseDeleteBody(parsedBody.value);
    if (!hasTypedConfirmation(deleteBody)) {
      return NextResponse.json(
        { error: 'Type DELETE to confirm account deletion.', code: "confirmation_required" },
        { status: 400 }
      );
    }

    // 2. Destructive endpoint: throttle per account (5 attempts / hour).
    //    Checked before password verification so guessing is throttled too.
    const rateLimit = await checkRateLimit(`account-delete:${userId}`, 5, 60 * 60 * 1000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many deletion attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rateLimit.resetInSeconds) } }
      );
    }

    if (!isRecentSignIn(user.last_sign_in_at)) {
      if (!deleteBody.password || !user.email) {
        return NextResponse.json(
          {
            error:
              "For your security, enter your password or sign in again, then retry deletion.",
            code: "reauth_required",
          },
          { status: 403 }
        );
      }
      // Verify the password against Supabase Auth with a throwaway client
      // (no session persistence; the minted session is never stored/used).
      const reauthClient = createClient<Database>(supabaseUrl, supabaseAnonKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { data: reauthData, error: reauthError } =
        await reauthClient.auth.signInWithPassword({
          email: user.email,
          password: deleteBody.password,
        });
      if (reauthError || reauthData.user?.id !== userId) {
        return NextResponse.json(
          { error: "Password verification failed.", code: "reauth_failed" },
          { status: 403 }
        );
      }
    }

    // 3. Service-role admin client to perform account decommissioning
    const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // 3b. Avatar objects via the Storage API FIRST, before rides or any
    //     account rows are touched: if listing/removing fails, deletion
    //     aborts with nothing changed and the user can retry. (SQL must
    //     never delete storage.objects rows — Supabase blocks it and the
    //     whole delete rolls back; see migration 20261140.)
    await deleteAvatarObjects(adminClient, userId);

    // 4. Inspect all rides hosted by this user. If this fails we abort before
    //    touching anything: deleting the profile while rides still reference
    //    the creator would orphan them.
    const hostedLoopsRes = await adminClient
      .from("loops")
      .select("id, status, destination, expires_at")
      .eq("creator_id", userId);
    assertOk(hostedLoopsRes, "load hosted loops");
    const hostedLoops = hostedLoopsRes.data ?? [];

    for (const loop of hostedLoops) {
      const otherMembersRes = await adminClient
        .from("loop_members")
        .select("user_id")
        .eq("loop_id", loop.id)
        .neq("user_id", userId);
      assertOk(otherMembersRes, "load loop members");
      const hasOtherPassengers = (otherMembersRes.data?.length ?? 0) > 0;

      const isActive = Boolean(
        loop.status && ["open", "started", "active", "in_progress"].includes(loop.status)
      );

      if (hasOtherPassengers && isActive) {
        // Never hard-delete a ride that still has passengers. Insert the
        // passenger notice FIRST, while the ride is still in its original
        // state: if the notice insert fails we abort before cancelling, so
        // passengers are never left with a silently-cancelled ride and no
        // explanation. (The DB guard is also being exempted for system
        // notices; this ordering is belt and braces.)
        assertOk(
          await adminClient.from("messages").insert({
            loop_id: loop.id,
            user_id: null,
            content: "[Notice] The ride host's account was closed. This ride has been cancelled.",
          }),
          "insert cancellation notice"
        );
        hostedRidesTouched = true;
        assertOk(
          await adminClient
            .from("loops")
            .update({ status: "cancelled", creator_id: null })
            .eq("id", loop.id),
          "cancel shared loop"
        );
        // Push the passengers too, not just the chat notice: they may not
        // open the app until departure. Same fixed template + per-ride
        // dedupe as a host-initiated cancel. Non-fatal by design — a push
        // failure must never abort account deletion (the notice above is
        // already in place). Note a deletion retry cannot re-attempt this
        // push: the ride is already detached from the host by then.
        if (!isRideExpired(loop.expires_at)) {
          try {
            await dispatchRideCancelledPush({
              loopId: loop.id,
              destination: loop.destination,
              recipientIds: (otherMembersRes.data ?? [])
                .map((m) => m.user_id)
                .filter((id): id is string => Boolean(id)),
              actorId: userId,
            });
          } catch (pushErr) {
            logger.warn("Account delete: cancel push failed (non-fatal):", pushErr);
          }
        }
      } else {
        // Shared-but-finished rides, and solo/empty rides: detach the creator
        // and mark an active ride cancelled. Rows are never hard-deleted here;
        // scheduled maintenance (purge_old_data) removes old rides later.
        hostedRidesTouched = true;
        assertOk(
          await adminClient
            .from("loops")
            .update({ status: isActive ? "cancelled" : loop.status, creator_id: null })
            .eq("id", loop.id),
          "detach loop"
        );
      }
    }

    // 5. Remove the user from rides joined as a passenger, then all personal data
    assertOk(await adminClient.from("loop_members").delete().eq("user_id", userId), "remove memberships");
    // Removing memberships can promote a waitlisted rider into a freed seat
    // (promote_waitlist_on_change trigger), which queues a 15-minute offer
    // in the notification outbox. The deleting user will never trigger the
    // dispatch route, so drain the outbox here or the offer push waits for
    // an unrelated event. Non-fatal: the in-app offer row already exists.
    try {
      await dispatchNotificationOutbox(adminClient, 50);
    } catch (dispatchErr) {
      logger.warn("Account delete: notification dispatch failed (non-fatal):", dispatchErr);
    }
    assertOk(await adminClient.from("loop_participants").delete().eq("user_id", userId), "remove participations");
    assertOk(await adminClient.from("emergency_contacts").delete().eq("user_id", userId), "remove emergency contacts");
    assertOk(await adminClient.from("profile_contacts").delete().eq("user_id", userId), "remove profile contacts");
    assertOk(await adminClient.from("trusted_vehicles").delete().eq("user_id", userId), "remove trusted vehicles");
    assertOk(await adminClient.from("expected_fares").delete().eq("user_id", userId), "remove expected fares");

    // 5b. True erasure: avatar objects were already removed via the
    //     Storage API in step 3b. Now the user's id out of every message's
    //     reactions map, then the SQL scrub of own message content.
    await scrubReactions(adminClient, userId);
    assertOk(await adminClient.rpc("tools_delete_user_assets", { p_user_id: userId }), "scrub user assets");

    // 6. Delete the profile, then the auth record last so a failed run can
    //    always be retried by the user.
    assertOk(await adminClient.from("profiles").delete().eq("id", userId), "delete profile");

    const { error: deleteAuthError } = await adminClient.auth.admin.deleteUser(userId);
    const authErrorStatus = (deleteAuthError as { status?: number } | null)?.status;
    if (deleteAuthError && authErrorStatus !== 404) {
      logger.error('Account delete failed at step "delete auth user":', deleteAuthError.message);
      throw new Error("account-delete:delete-auth-user");
    }

    return NextResponse.json({ success: true, message: "Account deleted successfully" });
  } catch (err: unknown) {
    logger.error("Account delete error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json(
      { error: hostedRidesTouched ? PARTIAL_ERROR : GENERIC_ERROR },
      { status: 500 }
    );
  }
}
