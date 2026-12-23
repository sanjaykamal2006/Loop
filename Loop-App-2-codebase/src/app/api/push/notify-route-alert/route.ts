import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit, releaseRateLimit } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/requestBody";
import {
  LIVE_LOOP_STATUSES,
  isRecentJoin,
  isRideExpired,
  parseLoopIdBody,
} from "@/lib/pushNotifyJoin";
import {
  ROUTE_ALERT_REPUSH_WINDOW_MS,
  kolkataDateString,
  routeAlertMatchesRide,
  routeAlertRepushKey,
} from "@/lib/reminders";
import { dispatchRouteAlertPush } from "@/lib/reminderDispatch";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

/**
 * Route-alert push for a ride that was just created, or just edited
 * into a matching route/date — same trust shape as notify-join: the
 * client sends only `{ loopId }` with its own access token, and
 * everything else is derived here from the database:
 *   - caller identity from the verified token (never the body),
 *   - proof the caller is the host and either created this ride within
 *     the last 10 minutes (`loops.created_at` is server-forced) or
 *     really edited it within the last 10 minutes
 *     (`loops.host_edited_at` is DB-stamped on actual edits and cannot
 *     be written by clients — a typed "[Update]" chat prefix proves
 *     nothing, B2), so an old ride cannot be replayed at will,
 *   - recipients = owners of private route alerts matching the ride's
 *     route + IST departure date, excluding the host, students the
 *     host banned from this ride, block pairs in either direction
 *     (a blocked student must not learn the blocker created a ride,
 *     and vice versa), and — for a female-only ride — anyone whose
 *     self-reported gender is not female,
 *   - fixed template copy naming only the ride's route.
 * Alerts stay private: the response is a bare `{ success: true }` for
 * every non-error outcome — no claimed/sent/failed counts, no
 * notified flag, no reason — so the host cannot probe how many
 * private alerts match a route/date or whether owners are subscribed.
 * Re-push bound: at most one push per (host, alert owner, travel
 * date) per 24h via the shared rate-limit store, so cancelling and
 * recreating the ride (or the alert) does not reset it; claim rows
 * additionally dedupe repeat calls per (alert, ride).
 */
const MAX_ALERT_CANDIDATES = 2000;
const ALERT_CANDIDATE_PAGE_SIZE = 500;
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

    const { data: loopData, error: loopError } = await adminClient
      .from("loops")
      .select(
        "id, creator_id, start_point, destination, status, departure_time, expires_at, created_at, is_female_only, host_edited_at"
      )
      .eq("id", loopId)
      .maybeSingle();

    // App-first deploy: before 20261138 host_edited_at does not exist;
    // fall back to the legacy shape (creation proof still works, the
    // just-edited path simply stays closed until the migration lands).
    let loopRow = loopData as
      | (NonNullable<typeof loopData> & { host_edited_at?: string | null })
      | null;
    let loopErr = loopError;
    if (loopErr && /host_edited_at|schema cache/i.test(loopErr.message)) {
      const legacy = await adminClient
        .from("loops")
        .select(
          "id, creator_id, start_point, destination, status, departure_time, expires_at, created_at, is_female_only"
        )
        .eq("id", loopId)
        .maybeSingle();
      loopRow = legacy.data as typeof loopRow;
      loopErr = legacy.error;
    }
    if (loopErr) {
      logger.error("push/notify-route-alert: lookup failed:", loopErr.message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
    if (!loopRow) {
      return NextResponse.json({ error: "Ride not found" }, { status: 404 });
    }
    if (loopRow.creator_id !== user.id) {
      return NextResponse.json(
        { error: "Caller is not the host of this ride" },
        { status: 403 }
      );
    }
    // Just created, or just edited (DB-stamped). Anything else is a
    // replay of an old ride.
    if (
      !isRecentJoin(loopRow.created_at) &&
      !isRecentJoin(loopRow.host_edited_at)
    ) {
      return NextResponse.json(
        { error: "Caller did not just create or edit this ride" },
        { status: 403 }
      );
    }
    const loop = loopRow;
    // From here every outcome is the same bare success: whether the
    // ride is live, expired, departed, matched nobody, or pushed fifty
    // students is exactly what the host must not learn.
    const ok = () => NextResponse.json({ success: true });

    if (!loop.status || !(LIVE_LOOP_STATUSES as readonly string[]).includes(loop.status)) {
      return ok();
    }
    if (isRideExpired(loop.expires_at)) {
      return ok();
    }
    const departureMs = loop.departure_time
      ? new Date(loop.departure_time).getTime()
      : NaN;
    if (!Number.isFinite(departureMs) || departureMs <= Date.now()) {
      return ok();
    }
    const travelDate = kolkataDateString(loop.departure_time as string);
    if (!travelDate) {
      return ok();
    }

    // Candidate alerts for this date, oldest first, paginated so the
    // cap is a deliberate bound (disclosed in the alerts panel) rather
    // than silent PostgREST truncation.
    const candidateAlerts: {
      id: string;
      user_id: string;
      from_location: string;
      to_location: string;
      travel_date: string;
    }[] = [];
    for (
      let offset = 0;
      offset < MAX_ALERT_CANDIDATES;
      offset += ALERT_CANDIDATE_PAGE_SIZE
    ) {
      const { data: page, error: alertsError } = await adminClient
        .from("route_alerts")
        .select("id, user_id, from_location, to_location, travel_date")
        .eq("travel_date", travelDate)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + ALERT_CANDIDATE_PAGE_SIZE - 1);
      if (alertsError) {
        logger.error(
          "push/notify-route-alert: alert lookup failed:",
          alertsError.message
        );
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
      }
      candidateAlerts.push(...(page ?? []));
      if (!page || page.length < ALERT_CANDIDATE_PAGE_SIZE) break;
    }

    const [bansRes, blocksRes] = await Promise.all([
      adminClient.from("loop_bans").select("user_id").eq("loop_id", loopId),
      // Block pairs in both directions: neither side of a block learns
      // about the other's matching ride through a route-alert push.
      adminClient
        .from("user_blocks")
        .select("blocker_id, blocked_id")
        .or(`blocker_id.eq.${user.id},blocked_id.eq.${user.id}`),
    ]);

    // Fail closed: a failed ban/block lookup must not alert students
    // who are banned from, or in a block pair with the host of, this ride.
    if (bansRes.error || blocksRes.error) {
      logger.error(
        "push/notify-route-alert: ban/block lookup failed:",
        bansRes.error?.message ?? blocksRes.error?.message
      );
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const bannedIds = new Set((bansRes.data ?? []).map((b) => b.user_id));
    const blockPairIds = new Set<string>();
    for (const block of blocksRes.data ?? []) {
      if (block.blocker_id === user.id) blockPairIds.add(block.blocked_id);
      if (block.blocked_id === user.id) blockPairIds.add(block.blocker_id);
    }
    const matches = candidateAlerts.filter(
      (alert) =>
        alert.user_id !== user.id &&
        !bannedIds.has(alert.user_id) &&
        !blockPairIds.has(alert.user_id) &&
        routeAlertMatchesRide(alert, loop)
    );

    // Female-only ride: only alert students who could actually join it
    // (self-reported gender, same basis as the join gate). Alerting
    // everyone else would advertise a ride they are barred from.
    let eligible = matches;
    if (loop.is_female_only && matches.length > 0) {
      const candidateIds = Array.from(new Set(matches.map((m) => m.user_id)));
      // Chunked: one huge .in() list could truncate at the PostgREST
      // row cap and silently drop eligible owners.
      const femaleIds = new Set<string>();
      for (let offset = 0; offset < candidateIds.length; offset += 500) {
        const { data: profiles, error: profilesError } = await adminClient
          .from("profiles")
          .select("id, gender")
          .in("id", candidateIds.slice(offset, offset + 500));
        if (profilesError) {
          logger.error(
            "push/notify-route-alert: profile lookup failed:",
            profilesError.message
          );
          return NextResponse.json({ error: "Internal server error" }, { status: 500 });
        }
        for (const profile of profiles ?? []) {
          if (profile.gender === "female") femaleIds.add(profile.id);
        }
      }
      eligible = matches.filter((m) => femaleIds.has(m.user_id));
    }

    // One push per student even with two matching alerts (earliest
    // alert wins), capped at MAX_RECIPIENTS oldest-first — the panel
    // copy discloses that very popular routes are best-effort.
    const byUser = new Map<string, string>();
    for (const match of eligible) {
      if (!byUser.has(match.user_id)) byUser.set(match.user_id, match.id);
      if (byUser.size >= MAX_RECIPIENTS) break;
    }

    // Re-push window: claim each recipient's (host, owner, date) slot
    // before dispatch. A host who cancels/recreates the ride, or an
    // owner who deletes/recreates the alert, does not reset this.
    // Distinct keys, so claims are safe to run in parallel — 50
    // sequential limiter round-trips would risk the request timeout.
    const slotResults = await Promise.all(
      Array.from(byUser.entries()).map(async ([userId, alertId]) => {
        const slot = await checkRateLimit(
          routeAlertRepushKey(user.id, userId, travelDate),
          1,
          ROUTE_ALERT_REPUSH_WINDOW_MS
        );
        return slot.allowed ? { alertId, userId } : null;
      })
    );
    const slotClaimed = slotResults.filter(
      (entry): entry is { alertId: string; userId: string } => entry !== null
    );

    if (slotClaimed.length > 0) {
      const result = await dispatchRouteAlertPush({
        adminClient,
        loopId,
        startPoint: loop.start_point,
        destination: loop.destination,
        matches: slotClaimed,
      });
      // Anyone the push never reached gets their window slot back, so
      // a later trigger (edit, recreate) can retry them instead of
      // the failure consuming their one push for the day.
      if (result.failedUserIds.length > 0) {
        await Promise.all(
          result.failedUserIds.map((userId) =>
            releaseRateLimit(routeAlertRepushKey(user.id, userId, travelDate))
          )
        );
      }
    }

    return ok();
  } catch (err: unknown) {
    logger.error(
      "push/notify-route-alert error:",
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
