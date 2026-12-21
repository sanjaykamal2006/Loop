import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit, releaseRateLimit } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/requestBody";
import { sendWebPushNotification } from "@/lib/webPush";
import { filterRecipientsNotBlockedWithActor } from "@/lib/blockPairs";
import {
  LIVE_LOOP_STATUSES,
  buildJoinPushPayload,
  isRecentJoin,
  isRideExpired,
  parseNotifyJoinBody,
} from "@/lib/pushNotifyJoin";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

/**
 * Member-joined push notification — the one real event wired to dispatch.
 *
 * The client sends only `{ loopId }` with its own access token. Everything
 * else is derived here from the database:
 *   - caller identity from the verified token (never the body),
 *   - proof the caller is a member who joined within the last 10 minutes
 *     (`loop_members.joined_at` is server-forced and immutable),
 *   - recipient = the ride creator (never client-supplied),
 *   - fixed template copy built from the joiner's display name + destination.
 * A per-(caller, loop) dedupe limit means leave/rejoin cycling cannot spam
 * the host: at most one join notification per caller per ride per hour.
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
      logger.error("push/notify-join: server configuration is incomplete");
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
    const parsed = parseNotifyJoinBody(parsedBody.value);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    const { loopId } = parsed;

    // Overall per-caller budget bounds abuse of the endpoint itself.
    const overall = await checkRateLimit(`push-notify-join:${user.id}`, 30, 60 * 60 * 1000);
    if (!overall.allowed) {
      return NextResponse.json(
        { error: "Too many notification requests. Please wait." },
        { status: 429, headers: { "Retry-After": String(overall.resetInSeconds) } }
      );
    }

    const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const [loopRes, membershipRes, profileRes] = await Promise.all([
      adminClient.from("loops").select("id, creator_id, destination, status, expires_at").eq("id", loopId).maybeSingle(),
      adminClient
        .from("loop_members")
        .select("loop_id, user_id, joined_at")
        .eq("loop_id", loopId)
        .eq("user_id", user.id)
        .maybeSingle(),
      adminClient.from("profiles").select("display_name").eq("id", user.id).maybeSingle(),
    ]);

    if (loopRes.error || membershipRes.error) {
      logger.error(
        "push/notify-join: lookup failed:",
        loopRes.error?.message ?? membershipRes.error?.message
      );
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const loop = loopRes.data;
    if (!loop) {
      return NextResponse.json({ error: "Ride not found" }, { status: 404 });
    }
    // Caller must actually be a member, and must have just joined — an old
    // membership cannot be replayed to re-notify the host.
    if (!membershipRes.data || !isRecentJoin(membershipRes.data.joined_at)) {
      return NextResponse.json(
        { error: "Caller is not a recent member of this ride" },
        { status: 403 }
      );
    }
    if (!loop.creator_id || loop.creator_id === user.id) {
      return NextResponse.json({ success: true, notified: false, reason: "no_recipient" });
    }
    if (!loop.status || !(LIVE_LOOP_STATUSES as readonly string[]).includes(loop.status)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_not_live" });
    }
    // Status can still read live after the ride window (departure + 5h)
    // until the expiry cron runs — a join then must not push the host.
    if (isRideExpired(loop.expires_at)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_expired" });
    }

    // Block secrecy: never push the host about a joiner in a block
    // pair with them (the join itself is DB-guarded; this is defence
    // in depth for races where the block landed after the join).
    const allowedHost = await filterRecipientsNotBlockedWithActor(
      user.id,
      [loop.creator_id],
      adminClient
    );
    if (allowedHost.length === 0) {
      return NextResponse.json({ success: true, notified: false, reason: "blocked_pair" });
    }

    // Dedupe: one join notification per (caller, ride) per hour.
    const dedupeKey = `push-notify-join:${user.id}:${loopId}`;
    const dedupe = await checkRateLimit(dedupeKey, 1, 60 * 60 * 1000);
    if (!dedupe.allowed) {
      return NextResponse.json({ success: true, notified: false, reason: "duplicate" });
    }

    const payload = buildJoinPushPayload({
      loopId,
      joinerName: profileRes.data?.display_name,
      destination: loop.destination,
    });
    const result = await sendWebPushNotification({ userIds: [loop.creator_id], payload });

    // Total failure (push service down / not configured) must not consume
    // the dedupe slot for the hour: release it so a retry can still land.
    // "Host has no subscription" (0 sent, 0 failed, configured) keeps it.
    if (result.sent === 0 && (result.failed > 0 || result.configured === false)) {
      await releaseRateLimit(dedupeKey);
    }

    return NextResponse.json({
      success: true,
      notified: result.sent > 0,
      sent: result.sent,
      failed: result.failed,
    });
  } catch (err: unknown) {
    logger.error("push/notify-join error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
