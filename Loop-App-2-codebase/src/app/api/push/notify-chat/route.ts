import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/requestBody";
import {
  LIVE_LOOP_STATUSES,
  isRideExpired,
  parseLoopIdBody,
} from "@/lib/pushNotifyJoin";
import {
  chatPushRecipientIds,
  isRecentChatMessage,
} from "@/lib/pushNotifyChat";
import { dispatchChatMessagePush } from "@/lib/notifyChatMessage";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

/**
 * Chat-message push notification — a generic ping so members who are not
 * in the app learn a message arrived.
 *
 * The client sends only `{ loopId }` with its own access token, right
 * after its message insert succeeds. Everything else is derived here
 * from the database, so nobody can fabricate a ping, name a sender, or
 * leak message text into a lock-screen notification:
 *   - caller identity from the verified token (never the body),
 *   - caller must be a member of the ride (or its host),
 *   - caller must actually have sent a message in this ride within the
 *     last 5 minutes (messages.created_at is server-set),
 *   - recipients = other members (+ host), never the sender,
 *   - fixed generic copy: "New message in your ride to <destination>"
 *     — no sender name, no message text,
 *   - capped at one ping per ride per recipient per 10 minutes
 *     (shared rate_limits limiter; see notifyChatMessage).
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
      logger.error("push/notify-chat: server configuration is incomplete");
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
    // Chat is bursty, so this is looser than join/cancel; the real
    // anti-spam bound is the per-recipient 10-minute cap in dispatch.
    const overall = await checkRateLimit(`push-notify-chat:${user.id}`, 120, 60 * 60 * 1000);
    if (!overall.allowed) {
      return NextResponse.json(
        { error: "Too many notification requests. Please wait." },
        { status: 429, headers: { "Retry-After": String(overall.resetInSeconds) } }
      );
    }

    const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const [loopRes, membersRes, lastMessageRes] = await Promise.all([
      adminClient
        .from("loops")
        .select("id, creator_id, destination, status, expires_at")
        .eq("id", loopId)
        .maybeSingle(),
      adminClient.from("loop_members").select("user_id").eq("loop_id", loopId),
      adminClient
        .from("messages")
        .select("id, created_at")
        .eq("loop_id", loopId)
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (loopRes.error || membersRes.error || lastMessageRes.error) {
      logger.error(
        "push/notify-chat: lookup failed:",
        loopRes.error?.message ?? membersRes.error?.message ?? lastMessageRes.error?.message
      );
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const loop = loopRes.data;
    if (!loop) {
      return NextResponse.json({ error: "Ride not found" }, { status: 404 });
    }

    const memberIds = (membersRes.data ?? []).map((m) => m.user_id);
    // Server-verified membership: a loop_members row, or being the host
    // (whose auto-enrolment row can be missing). Anyone else is rejected
    // before any cap slot is consumed.
    const isMember = memberIds.includes(user.id) || loop.creator_id === user.id;
    if (!isMember) {
      return NextResponse.json(
        { error: "Caller is not a member of this ride" },
        { status: 403 }
      );
    }
    // The ping must follow a real, just-sent message — an old message
    // cannot be replayed to ping members again.
    if (!lastMessageRes.data || !isRecentChatMessage(lastMessageRes.data.created_at)) {
      return NextResponse.json(
        { error: "Caller has not just sent a message in this ride" },
        { status: 403 }
      );
    }
    if (!loop.status || !(LIVE_LOOP_STATUSES as readonly string[]).includes(loop.status)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_not_live" });
    }
    if (isRideExpired(loop.expires_at)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_expired" });
    }

    const recipientIds = chatPushRecipientIds({
      memberIds,
      creatorId: loop.creator_id,
      senderId: user.id,
    });

    const result = await dispatchChatMessagePush({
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
      capped: result.cappedRecipientIds.length,
    });
  } catch (err: unknown) {
    logger.error("push/notify-chat error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
