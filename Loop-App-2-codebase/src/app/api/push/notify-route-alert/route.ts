import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/requestBody";
import {
  LIVE_LOOP_STATUSES,
  isRecentJoin,
  isRideExpired,
  parseLoopIdBody,
} from "@/lib/pushNotifyJoin";
import {
  kolkataDateString,
  routeAlertMatchesRide,
} from "@/lib/reminders";
import { dispatchRouteAlertPush } from "@/lib/reminderDispatch";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

/**
 * Route-alert push for a newly created ride — same trust shape as
 * notify-join: the client sends only `{ loopId }` with its own access
 * token, and everything else is derived here from the database:
 *   - caller identity from the verified token (never the body),
 *   - proof the caller created this ride within the last 10 minutes
 *     (`loops.created_at` is server-forced), so an old ride cannot be
 *     replayed to re-alert students,
 *   - recipients = owners of private route alerts matching the ride's
 *     route + IST departure date, excluding the host, students the
 *     host banned from this ride, and — for a female-only ride —
 *     anyone whose self-reported gender is not female,
 *   - fixed template copy naming only the ride's route.
 * Alerts stay private: the host learns only aggregate counts, never
 * who was alerted. Claim rows dedupe repeat calls per (alert, ride).
 */
const MAX_ALERT_CANDIDATES = 500;
const MAX_RECIPIENTS = 50;

export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Missing or invalid authorization header" },
        { status: 401 }
      );
    }
    const token = authHeader.replace("Bearer ", "").trim();

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
      logger.error("push/notify-route-alert: server configuration is incomplete");
      return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
    }

    const userClient = createClient<Database>(supabaseUrl, supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const {
      data: { user },
      error: userError,
    } = await userClient.auth.getUser(token);
    if (userError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const parsedBody = await readJsonBody(req, 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        {
          error:
            parsedBody.error === "too_large"
              ? "Request body too large"
              : "Invalid JSON body",
        },
        { status: parsedBody.error === "too_large" ? 413 : 400 }
      );
    }
    const parsed = parseLoopIdBody(parsedBody.value);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    const { loopId } = parsed;

    const overall = await checkRateLimit(
      `push-notify-route-alert:${user.id}`,
      30,
      60 * 60 * 1000
    );
    if (!overall.allowed) {
      return NextResponse.json(
        { error: "Too many notification requests. Please wait." },
        { status: 429, headers: { "Retry-After": String(overall.resetInSeconds) } }
      );
    }

    const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: loop, error: loopError } = await adminClient
      .from("loops")
      .select(
        "id, creator_id, start_point, destination, status, departure_time, expires_at, created_at, is_female_only"
      )
      .eq("id", loopId)
      .maybeSingle();

    if (loopError) {
      logger.error("push/notify-route-alert: lookup failed:", loopError.message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
    if (!loop) {
      return NextResponse.json({ error: "Ride not found" }, { status: 404 });
    }
    // Only the host, only for a ride they just created.
    if (loop.creator_id !== user.id || !isRecentJoin(loop.created_at)) {
      return NextResponse.json(
        { error: "Caller did not just create this ride" },
        { status: 403 }
      );
    }
    if (!loop.status || !(LIVE_LOOP_STATUSES as readonly string[]).includes(loop.status)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_not_live" });
    }
    if (isRideExpired(loop.expires_at)) {
      return NextResponse.json({ success: true, notified: false, reason: "ride_expired" });
    }
    const departureMs = loop.departure_time
      ? new Date(loop.departure_time).getTime()
      : NaN;
    if (!Number.isFinite(departureMs) || departureMs <= Date.now()) {
      return NextResponse.json(
        { success: true, notified: false, reason: "ride_departed" }
      );
    }
    const travelDate = kolkataDateString(loop.departure_time as string);
    if (!travelDate) {
      return NextResponse.json({ success: true, notified: false, reason: "no_date" });
    }

    const [alertsRes, bansRes] = await Promise.all([
      adminClient
        .from("route_alerts")
        .select("id, user_id, from_location, to_location, travel_date")
        .eq("travel_date", travelDate)
        .order("created_at", { ascending: true })
        .limit(MAX_ALERT_CANDIDATES),
      adminClient.from("loop_bans").select("user_id").eq("loop_id", loopId),
    ]);

    if (alertsRes.error) {
      logger.error(
        "push/notify-route-alert: alert lookup failed:",
        alertsRes.error.message
      );
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const bannedIds = new Set((bansRes.data ?? []).map((b) => b.user_id));
    const matches = (alertsRes.data ?? []).filter(
      (alert) =>
        alert.user_id !== user.id &&
        !bannedIds.has(alert.user_id) &&
        routeAlertMatchesRide(alert, loop)
    );

    // Female-only ride: only alert students who could actually join it
    // (self-reported gender, same basis as the join gate). Alerting
    // everyone else would advertise a ride they are barred from.
    let eligible = matches;
    if (loop.is_female_only && matches.length > 0) {
      const candidateIds = Array.from(new Set(matches.map((m) => m.user_id)));
      const { data: profiles, error: profilesError } = await adminClient
        .from("profiles")
        .select("id, gender")
        .in("id", candidateIds);
      if (profilesError) {
        logger.error(
          "push/notify-route-alert: profile lookup failed:",
          profilesError.message
        );
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
      }
      const femaleIds = new Set(
        (profiles ?? []).filter((p) => p.gender === "female").map((p) => p.id)
      );
      eligible = matches.filter((m) => femaleIds.has(m.user_id));
    }

    const result = await dispatchRouteAlertPush({
      adminClient,
      loopId,
      startPoint: loop.start_point,
      destination: loop.destination,
      matches: eligible
        .slice(0, MAX_RECIPIENTS)
        .map((m) => ({ alertId: m.id, userId: m.user_id })),
    });

    return NextResponse.json({
      success: true,
      notified: result.sent > 0,
      claimed: result.claimed,
      sent: result.sent,
      failed: result.failed,
    });
  } catch (err: unknown) {
    logger.error(
      "push/notify-route-alert error:",
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
