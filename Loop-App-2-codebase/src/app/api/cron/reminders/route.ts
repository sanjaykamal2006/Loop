import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { logger } from "@/lib/logger";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { LIVE_LOOP_STATUSES, isRideExpired } from "@/lib/pushNotifyJoin";
import { dueReminderKind } from "@/lib/reminders";
import { dispatchDepartureReminder } from "@/lib/reminderDispatch";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Departure reminders: push ride members ~60 and ~15 minutes before
// departure. Web Push can only be sent from the app (VAPID keys live
// here, not in Postgres), so pg_cron cannot do this — an external
// scheduler must POST here every ~5 minutes. Until the owner sets
// REMINDERS_CRON_SECRET in Vercel and adds that schedule, this route
// fails closed with 503 and no reminders are sent (same contract as
// /api/cleanup; the service-role key is never accepted as a bearer).
//
// Each tick: live rides departing within the hour, members only
// (loop_members plus the creator), cancelled/ended/expired excluded,
// claim-first dedupe per (ride, member, kind) in
// departure_reminder_log. Also reaps expired route alerts / old dedupe
// rows so expiry does not depend on the pg_cron housekeeping job.
const MAX_RIDES_PER_TICK = 200;

export async function POST(request: NextRequest) {
  try {
    // Brute-force throttle ahead of the bearer check, keyed by caller
    // IP (a 5-minute schedule is 2 calls/10min; 30 leaves retry room).
    const limit = await checkRateLimit(
      `cron-reminders:${getClientIp(request)}`,
      30,
      10 * 60 * 1000
    );
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many requests" },
        { status: 429, headers: { "Retry-After": String(limit.resetInSeconds) } }
      );
    }

    const authHeader = request.headers.get("authorization") || "";
    const cronSecret = process.env.REMINDERS_CRON_SECRET;

    if (!cronSecret) {
      logger.error(
        "cron/reminders: REMINDERS_CRON_SECRET is not configured; refusing to run (service-role key is not accepted as a bearer)"
      );
      return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
    }

    if (!safeCompare(authHeader, `Bearer ${cronSecret}`)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseServiceKey) {
      logger.error("cron/reminders: Supabase service credentials are not configured");
      return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
    }

    const adminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const nowMs = Date.now();
    const horizonIso = new Date(nowMs + 60 * 60 * 1000).toISOString();
    const nowIso = new Date(nowMs).toISOString();

    const { data: rides, error: ridesError } = await adminClient
      .from("loops")
      .select("id, creator_id, destination, status, departure_time, expires_at")
      .in("status", [...LIVE_LOOP_STATUSES])
      .gt("departure_time", nowIso)
      .lte("departure_time", horizonIso)
      .order("departure_time", { ascending: true })
      .limit(MAX_RIDES_PER_TICK);

    if (ridesError) {
      logger.error("cron/reminders: ride lookup failed:", ridesError.message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const dueRides = (rides ?? []).filter(
      (ride) =>
        ride.departure_time &&
        !isRideExpired(ride.expires_at, nowMs) &&
        dueReminderKind(ride.departure_time, nowMs) !== null
    );

    let claimed = 0;
    let sent = 0;
    let failed = 0;

    if (dueRides.length > 0) {
      const { data: members, error: membersError } = await adminClient
        .from("loop_members")
        .select("loop_id, user_id")
        .in(
          "loop_id",
          dueRides.map((r) => r.id)
        );

      if (membersError) {
        logger.error("cron/reminders: member lookup failed:", membersError.message);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
      }

      const membersByLoop = new Map<string, Set<string>>();
      for (const member of members ?? []) {
        if (!membersByLoop.has(member.loop_id)) {
          membersByLoop.set(member.loop_id, new Set());
        }
        membersByLoop.get(member.loop_id)?.add(member.user_id);
      }

      for (const ride of dueRides) {
        const kind = dueReminderKind(ride.departure_time, nowMs);
        if (!kind || !ride.departure_time) continue;
        const memberIds = membersByLoop.get(ride.id) ?? new Set<string>();
        // The creator is normally auto-enrolled as a member; include
        // them explicitly so a failed auto-enrol does not cost the
        // host their own reminder. Nobody outside the ride is added.
        if (ride.creator_id) memberIds.add(ride.creator_id);

        const result = await dispatchDepartureReminder({
          adminClient,
          loopId: ride.id,
          destination: ride.destination,
          departureTime: ride.departure_time,
          kind,
          memberIds: Array.from(memberIds),
          nowMs,
        });
        claimed += result.claimed;
        sent += result.sent;
        failed += result.failed;
      }
    }

    // Opportunistic housekeeping: expired route alerts + old dedupe
    // rows. Failure here must not fail the reminder tick.
    const { error: purgeError } = await adminClient.rpc("purge_reminder_data");
    if (purgeError) {
      logger.warn("cron/reminders: purge_reminder_data failed:", purgeError.message);
    }

    return NextResponse.json({
      success: true,
      rides: dueRides.length,
      claimed,
      sent,
      failed,
      timestamp: new Date(nowMs).toISOString(),
    });
  } catch (error: unknown) {
    logger.error(
      "cron/reminders route error:",
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({ error: "Method Not Allowed" }, { status: 405 });
}
