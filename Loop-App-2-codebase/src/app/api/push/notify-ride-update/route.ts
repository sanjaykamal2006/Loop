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
import { chatPushRecipientIds } from "@/lib/pushNotifyChat";
import {
  announcementResetsPhoneSharing,
  classifyRideAnnouncement,
  isRecentRideAnnouncement,
} from "@/lib/pushNotifyRideUpdate";
import { dispatchRideUpdatePush } from "@/lib/notifyRideUpdate";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

/**
 * Host ride-update push — members learn the host changed the ride
 * (or added a return trip) without opening the app. Same trust shape
 * as notify-chat: the client sends only `{ loopId }` with its own
 * access token, right after its announcement insert succeeds.
 * Everything else is derived here from the database, so nobody can
 * fabricate an update ping or leak announcement text:
 *   - caller identity from the verified token (never the body),
 *   - caller must be the ride's host,
 *   - caller must actually have posted a host announcement (edit
 *     update or return-trip notice) in this ride within the last
 *     5 minutes (messages.created_at is server-set); a return-trip
 *     notice must name a real, just-created ride hosted by the caller,
 *   - recipients = the ride's other members, never the host,
 *   - fixed generic copy naming only the destination, plus — when the
 *     announcement carries the phone-sharing reset line — that phone
 *     sharing was reset to off and members must opt in again,
 *   - capped at one ping per ride per recipient per 10 minutes
 *     (shared rate_limits limiter; see notifyRideUpdate).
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
      logger.error("push/notify-ride-update: server configuration is incomplete");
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

    const overall = await checkRateLimit(`push-notify-ride-update:${user.id}`, 60, 60 * 60 * 1000);
    if (!overall.allowed) {
      return NextResponse.json(
        { error: "Too many notification requests. Please wait." },
        { status: 429, headers: { "Retry-After": String(overall.resetInSeconds) } }
      );
    }

    const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const [loopRes, membersRes, announcementsRes] = await Promise.all([
      adminClient
        .from("loops")
        .select("id, creator_id, destination, status, expires_at")
        .eq("id", loopId)
        .maybeSingle(),
      adminClient.from("loop_members").select("user_id").eq("loop_id", loopId),
      adminClient
        .from("messages")
        .select("id, content, created_at")
        .eq("loop_id", loopId)
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(5),
    ]);

    if (loopRes.error || membersRes.error || announcementsRes.error) {
      logger.error(
        "push/notify-ride-update: lookup failed:",
        loopRes.error?.message ?? membersRes.error?.message ?? announcementsRes.error?.message
      );
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const loop = loopRes.data;
    if (!loop) {
      return NextResponse.json({ error: "Ride not found" }, { status: 404 });
    }
    if (loop.creator_id !== user.id) {
      return NextResponse.json(
        { error: "Caller is not the host of this ride" },
        { status: 403 }
      );
    }

    // The ping must follow a real, just-posted host announcement — an
    // old announcement (or an ordinary chat message) cannot be
    // replayed to ping members again.
    const announcement = (announcementsRes.data ?? [])
      .map((message) => ({
        message,
        classified: classifyRideAnnouncement(message.content),
      }))
      .find(
        (entry) =>
          entry.classified !== null &&
          isRecentRideAnnouncement(entry.message.created_at)
      );
    if (!announcement || !announcement.classified) {
      return NextResponse.json(
        { error: "Caller has not just announced an update in this ride" },
        { status: 403 }
      );
    }
    const { kind, returnLoopId } = announcement.classified;

    if (kind === "return-trip") {
      // The notice must name a real ride the caller just created —
      // otherwise any host could ping members with a fake return trip.
      const { data: returnLoop, error: returnLoopError } = await adminClient
        .from("loops")
        .select("id, creator_id, created_at")
        .eq("id", returnLoopId as string)
        .maybeSingle();
      if (returnLoopError) {
        logger.error(
          "push/notify-ride-update: return ride lookup failed:",
          returnLoopError.message
        );
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
      }
      if (
        !returnLoop ||
        returnLoop.creator_id !== user.id ||
        !isRecentRideAnnouncement(returnLoop.created_at)
      ) {
        return NextResponse.json(
          { error: "Return ride not found for this announcement" },
          { status: 403 }
        );
      }
    }

    if (!loop.status || !(LIVE_LOOP_STATUSES as readonly string[]).includes(loop.status)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_not_live" });
    }
    if (isRideExpired(loop.expires_at)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_expired" });
    }

    const recipientIds = chatPushRecipientIds({
      memberIds: (membersRes.data ?? []).map((m) => m.user_id),
      creatorId: loop.creator_id,
      senderId: user.id,
    });

    const result = await dispatchRideUpdatePush({
      loopId,
      destination: loop.destination,
      kind,
      phoneSharingReset:
        kind === "update" &&
        announcementResetsPhoneSharing(announcement.message.content),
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
    logger.error("push/notify-ride-update error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
