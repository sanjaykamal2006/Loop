import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/requestBody";
import { isRideExpired, parseLoopIdBody } from "@/lib/pushNotifyJoin";
import { isRecentCancel } from "@/lib/pushNotifyCancel";
import { dispatchRideCancelledPush } from "@/lib/notifyRideCancelled";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

/**
 * Host-cancelled push notification — joined members are told the ride is off
 * instead of finding out when they next open the app.
 *
 * The client sends only `{ loopId }` with its own access token, right after
 * its cancel write succeeds. Everything else is derived here from the
 * database, so a member (or anyone else) cannot fabricate a cancellation
 * alert for a ride that is still running:
 *   - caller identity from the verified token (never the body),
 *   - caller must be the ride's creator (`loops.creator_id`),
 *   - the ride must actually be `cancelled` in the database, recently
 *     (`status_changed_at` is trigger-forced, so it cannot be backdated),
 *   - recipients = joined members minus the host (never client-supplied),
 *   - fixed template copy built from the destination members already see.
 * A per-ride dedupe slot means repeated cancel calls notify at most once;
 * the slot is released on total send failure so a retry can still land.
 */
export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Missing or invalid authorization header" }, { status: 401 });
    }
    const token = authHeader.replace("Bearer ", "").trim();

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
      logger.error("push/notify-cancel: server configuration is incomplete");
      return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
    }

    const userClient = createClient<Database>(supabaseUrl, supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user }, error: userError } = await userClient.auth.getUser(token);
    if (userError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const parsedBody = await readJsonBody(req, 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error === "too_large" ? "Request body too large" : "Invalid JSON body" },
        { status: parsedBody.error === "too_large" ? 413 : 400 }
      );
    }
    const parsed = parseLoopIdBody(parsedBody.value);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    const { loopId } = parsed;

    // Overall per-caller budget bounds abuse of the endpoint itself.
    const overall = await checkRateLimit(`push-notify-cancel:${user.id}`, 30, 60 * 60 * 1000);
    if (!overall.allowed) {
      return NextResponse.json(
        { error: "Too many notification requests. Please wait." },
        { status: 429, headers: { "Retry-After": String(overall.resetInSeconds) } }
      );
    }

    const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const loopRes = await adminClient
      .from("loops")
      .select("id, creator_id, destination, status, status_changed_at, expires_at")
      .eq("id", loopId)
      .maybeSingle();

    if (loopRes.error) {
      logger.error("push/notify-cancel: lookup failed:", loopRes.error.message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const loop = loopRes.data;
    if (!loop) {
      return NextResponse.json({ error: "Ride not found" }, { status: 404 });
    }
    // Only the host can trigger this — a member must not be able to send
    // fake "ride cancelled" pushes, even after a real cancellation.
    if (!loop.creator_id || loop.creator_id !== user.id) {
      return NextResponse.json(
        { error: "Only the ride host can send a cancellation notification" },
        { status: 403 }
      );
    }
    // The ride must actually be cancelled in the database. Checked before
    // the dedupe slot is consumed, so calling early (or on a live ride)
    // never burns the one real notification.
    if (loop.status !== "cancelled") {
      return NextResponse.json({ success: true, notified: false, reason: "ride_not_cancelled" });
    }
    if (!isRecentCancel(loop.status_changed_at)) {
      return NextResponse.json({ success: true, notified: false, reason: "cancel_not_recent" });
    }
    if (isRideExpired(loop.expires_at)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_expired" });
    }

    const membersRes = await adminClient
      .from("loop_members")
      .select("user_id")
      .eq("loop_id", loopId);
    if (membersRes.error) {
      logger.error("push/notify-cancel: member lookup failed:", membersRes.error.message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const recipientIds = (membersRes.data ?? [])
      .map((m) => m.user_id)
      .filter((id): id is string => Boolean(id) && id !== user.id);

    const result = await dispatchRideCancelledPush({
      loopId,
      destination: loop.destination,
      recipientIds,
      actorId: user.id,
    });

    return NextResponse.json({
      success: true,
      notified: result.notified,
      ...(result.reason ? { reason: result.reason } : {}),
      sent: result.sent,
      failed: result.failed,
    });
  } catch (err: unknown) {
    logger.error("push/notify-cancel error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
