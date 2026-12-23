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
  isRecentRideAnnouncement,
  resolveRideUpdateEvent,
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
 *   - a real server event must have just happened (B2): the DB stamps
 *     loops.host_edited_at / phone_reset_at on actual edits/resets
 *     (clients cannot write them), and return-trip notices are
 *     DB-validated structured messages naming a real, just-created
 *     ride hosted by the caller. Typed chat text — including a forged
 *     "[Update] Ride updated by host: Phone sharing reset:" prefix —
 *     proves nothing and triggers nothing,
 *   - recipients = the ride's other members, never the host,
 *   - fixed generic copy naming only the destination, plus — when the
 *     DB reset stamp is part of this edit — that phone sharing was
 *     reset to off and members must opt in again,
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

    const [loopRes, membersRes, returnMessagesRes] = await Promise.all([
      adminClient
        .from("loops")
        .select(
          "id, creator_id, destination, status, expires_at, host_edited_at, phone_reset_at"
        )
        .eq("id", loopId)
        .maybeSingle(),
      adminClient.from("loop_members").select("user_id").eq("loop_id", loopId),
      adminClient
        .from("messages")
        .select("id, payload, created_at")
        .eq("loop_id", loopId)
        .eq("user_id", user.id)
        .eq("kind", "return_trip")
        .order("created_at", { ascending: false })
        .limit(5),
    ]);

    // App-first deploy: before 20261138 the stamp/kind columns do not
    // exist. Fall back to the legacy loop shape with no stamps — the
    // update push simply does not fire until the migration lands
    // (chat announcements still post), rather than trusting typed text.
    let loop = loopRes.data as
      | (NonNullable<typeof loopRes.data> & {
          host_edited_at?: string | null;
          phone_reset_at?: string | null;
        })
      | null;
    let loopError = loopRes.error;
    if (loopError && /host_edited_at|phone_reset_at|schema cache/i.test(loopError.message)) {
      const legacy = await adminClient
        .from("loops")
        .select("id, creator_id, destination, status, expires_at")
        .eq("id", loopId)
        .maybeSingle();
      loop = legacy.data as typeof loop;
      loopError = legacy.error;
    }
    const returnMessages =
      returnMessagesRes.error &&
      /kind|payload|schema cache/i.test(returnMessagesRes.error.message)
        ? []
        : (returnMessagesRes.data ?? []);

    if (loopError || membersRes.error || (returnMessagesRes.error && returnMessages.length === 0 && !/kind|payload|schema cache/i.test(returnMessagesRes.error.message))) {
      logger.error(
        "push/notify-ride-update: lookup failed:",
        loopError?.message ??
          membersRes.error?.message ??
          returnMessagesRes.error?.message
      );
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    if (!loop) {
      return NextResponse.json({ error: "Ride not found" }, { status: 404 });
    }
    if (loop.creator_id !== user.id) {
      return NextResponse.json(
        { error: "Caller is not the host of this ride" },
        { status: 403 }
      );
    }

    const event = resolveRideUpdateEvent({
      hostEditedAt: loop.host_edited_at,
      phoneResetAt: loop.phone_reset_at,
      returnMessages: returnMessages.map((m) => ({
        created_at: m.created_at,
        payload: m.payload as { return_loop_id?: string } | null,
      })),
    });
    if (!event) {
      return NextResponse.json(
        { error: "Caller has not just announced an update in this ride" },
        { status: 403 }
      );
    }
    const kind = event.kind;
    const returnLoopId = event.kind === "return-trip" ? event.returnLoopId : null;
    const phoneSharingReset =
      event.kind === "update" ? event.phoneSharingReset : false;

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
      return NextResponse.json({ success: true });
    }
    if (isRideExpired(loop.expires_at)) {
      return NextResponse.json({ success: true });
    }

    const recipientIds = chatPushRecipientIds({
      memberIds: (membersRes.data ?? []).map((m) => m.user_id),
      creatorId: loop.creator_id,
      senderId: user.id,
    });

    await dispatchRideUpdatePush({
      loopId,
      destination: loop.destination,
      kind,
      phoneSharingReset,
      recipientIds,
      actorId: user.id,
    });

    // Uniform response (B1): counts/reasons would leak block status and
    // subscription existence to the caller. Same bare success as
    // notify-route-alert for every non-error outcome.
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    logger.error("push/notify-ride-update error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
