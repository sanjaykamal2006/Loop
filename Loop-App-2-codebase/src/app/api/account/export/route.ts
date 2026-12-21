import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rateLimit";
import type { Database } from "@/lib/database.types";

export const dynamic = "force-dynamic";

/**
 * Download-my-data export.
 *
 * Identity comes ONLY from the caller's bearer token, verified server-side
 * with auth.getUser(token). No user id is accepted from the request, so
 * there is no parameter to tamper with. Every query below is additionally
 * filtered to that verified id (service role is used so rows the user can
 * no longer read through RLS — e.g. messages in rides they left — are
 * still included; the eq filters are what keep it own-data-only).
 *
 * Scope is stated in the payload itself (`scope` / `excluded`) and must
 * match the profile UI copy: own profile, phone, emergency contacts,
 * hosted rides, joined-ride memberships, messages sent,
 * trusted-driver entries/votes/reports, fare entries, route alerts,
 * rider reports you filed, people you blocked, your warning
 * points/warnings/notifications/sanctions, waiting-list entries,
 * ride participation ledger, and push
 * subscription metadata (never endpoint/keys). Other people's rows
 * (including reports about you and blocks against you),
 * reactions, and avatar image files are excluded.
 *
 * Fail-closed: any query error aborts with a generic 500 instead of
 * returning a partial file that looks complete.
 */

type AdminClient = ReturnType<typeof createClient<Database>>;

const PAGE = 1000;

async function fetchAll<T>(
  label: string,
  run: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await run(offset, offset + PAGE - 1);
    if (error) {
      logger.error(`Account export failed at "${label}":`, error.message);
      throw new Error(`account-export:${label}`);
    }
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

type UntypedQuery = {
  select: (columns: string) => UntypedQuery;
  eq: (column: string, value: string) => UntypedQuery;
  order: (
    column: string,
    opts: { ascending: boolean }
  ) => UntypedQuery;
  range: (
    from: number,
    to: number
  ) => PromiseLike<{
    data: Record<string, unknown>[] | null;
    error: { message: string } | null;
  }>;
};

/**
 * Tables missing from the generated Database types (chat_read_state,
 * shared_trusted_drivers) still hold own rows worth exporting. Same
 * fail-closed, eq-filtered treatment via a narrow untyped shim.
 */
function fetchAllUntyped(
  admin: AdminClient,
  table: string,
  label: string,
  column: string,
  userId: string,
  orderColumn: string
): Promise<Record<string, unknown>[]> {
  const from = (
    admin as unknown as { from: (t: string) => UntypedQuery }
  ).from.bind(admin);
  return fetchAll(label, (rangeFrom, rangeTo) =>
    from(table)
      .select("*")
      .eq(column, userId)
      .order(orderColumn, { ascending: true })
      .range(rangeFrom, rangeTo)
  );
}

export async function GET(req: NextRequest) {
  try {
    const authHeader = req.headers.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Missing or invalid authorization header" },
        { status: 401 }
      );
    }
    const token = authHeader.replace("Bearer ", "").trim();
    if (!token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseServiceKey || !supabaseUrl || !supabaseAnonKey) {
      logger.error("Account export: server configuration is incomplete");
      return NextResponse.json(
        { error: "Server configuration error" },
        { status: 500 }
      );
    }

    // Server-verified identity; the request carries no user id to forge.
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
    const userId = user.id;

    const rateLimit = await checkRateLimit(
      `account-export:${userId}`,
      5,
      60 * 60 * 1000
    );
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many export requests. Please try again later." },
        {
          status: 429,
          headers: { "Retry-After": String(rateLimit.resetInSeconds) },
        }
      );
    }

    const admin: AdminClient = createClient<Database>(
      supabaseUrl,
      supabaseServiceKey,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const [
      profile,
      phoneContacts,
      emergencyContacts,
      hostedRides,
      joinedRideMemberships,
      rideParticipations,
      messagesSent,
      trustedDriverEntries,
      expectedFares,
      sharedDriverVotes,
      sharedDriverReports,
      pushSubscriptions,
      sharedDriversAdded,
      routeAlerts,
      userReportsFiled,
      userBlocksMade,
      chatReadState,
      trustEvents,
      trustWarnings,
      userNotifications,
      userSanctions,
      rideWaitlist,
      rideParticipationLedger,
    ] = await Promise.all([
      fetchAll("profile", (from, to) =>
        admin.from("profiles").select("*").eq("id", userId).range(from, to)
      ),
      fetchAll("phone", (from, to) =>
        admin
          .from("profile_contacts")
          .select("*")
          .eq("user_id", userId)
          .range(from, to)
      ),
      fetchAll("emergency contacts", (from, to) =>
        admin
          .from("emergency_contacts")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("hosted rides", (from, to) =>
        admin
          .from("loops")
          .select("*")
          .eq("creator_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("joined rides", (from, to) =>
        admin
          .from("loop_members")
          .select("*")
          .eq("user_id", userId)
          .order("joined_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("ride participations", (from, to) =>
        admin
          .from("loop_participants")
          .select("*")
          .eq("user_id", userId)
          .order("joined_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("messages sent", (from, to) =>
        admin
          .from("messages")
          .select("id, loop_id, content, created_at, edited_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("trusted driver entries", (from, to) =>
        admin
          .from("trusted_vehicles")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("expected fares", (from, to) =>
        admin
          .from("expected_fares")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("shared driver votes", (from, to) =>
        admin
          .from("shared_driver_votes")
          .select("*")
          .eq("voter_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("shared driver reports", (from, to) =>
        admin
          .from("shared_driver_reports")
          .select("*")
          .eq("reporter_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      // Metadata only: endpoint + p256dh/auth keys are credentials for
      // pushing to the device and are never exported.
      fetchAll("push subscriptions", (from, to) =>
        admin
          .from("push_subscriptions")
          .select("id, created_at, updated_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAllUntyped(
        admin,
        "shared_trusted_drivers",
        "shared drivers added",
        "added_by",
        userId,
        "created_at"
      ),
      fetchAll("route alerts", (from, to) =>
        admin
          .from("route_alerts")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      // Own rows only: reports you filed (not reports about you) and
      // blocks you made (not blocks against you).
      fetchAll("user reports filed", (from, to) =>
        admin
          .from("user_reports")
          .select("*")
          .eq("reporter_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("user blocks made", (from, to) =>
        admin
          .from("user_blocks")
          .select("*")
          .eq("blocker_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAllUntyped(
        admin,
        "chat_read_state",
        "chat read state",
        "user_id",
        userId,
        "last_read_at"
      ),
      // Own trust rows (20261134/35). Actor ids on trust events are
      // other people's ids; the kind/points/dates are the subject's
      // own moderation record, so actor_id is stripped below.
      fetchAll("trust events", (from, to) =>
        admin
          .from("trust_events")
          .select("id, kind, points, loop_id, created_at, expires_at, consumed_at, retracted_at")
          .eq("subject_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("trust warnings", (from, to) =>
        admin
          .from("trust_warnings")
          .select("*")
          .eq("subject_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("notifications", (from, to) =>
        admin
          .from("user_notifications")
          .select("id, kind, loop_id, payload, read_at, created_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("sanctions", (from, to) =>
        admin
          .from("user_sanctions")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("ride waitlist", (from, to) =>
        admin
          .from("ride_waitlist")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
      fetchAll("ride participation ledger", (from, to) =>
        admin
          .from("ride_participation")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: true })
          .range(from, to)
      ),
    ]);

    const exportedAt = new Date();
    const payload = {
      exported_at: exportedAt.toISOString(),
      scope:
        "Your own Loop data only: account, profile, phone, emergency contacts, rides you hosted, memberships of rides you joined, messages you sent, trusted-driver entries and shared drivers you added, fare entries, shared-driver votes/reports you made, chat read state, route alerts you set, rider reports you filed, people you blocked, your warning points/warnings/notifications/sanctions, waiting-list entries, ride participation ledger, and push-subscription metadata.",
      excluded: [
        "Other people's profiles, phone numbers, and messages",
        "Rider reports about you and blocks against you (only reports you filed and blocks you made are included)",
        "Reactions (yours and others')",
        "Push-notification endpoint and encryption keys",
        "Avatar image files (the stored avatar path is in your profile row)",
        "Ride details of rides you joined but did not host (only your membership rows are included)",
      ],
      account: {
        id: user.id,
        email: user.email ?? null,
        created_at: user.created_at ?? null,
        last_sign_in_at: user.last_sign_in_at ?? null,
      },
      profile: profile[0] ?? null,
      phone_contacts: phoneContacts,
      emergency_contacts: emergencyContacts,
      hosted_rides: hostedRides,
      joined_ride_memberships: joinedRideMemberships,
      ride_participations: rideParticipations,
      messages_sent: messagesSent,
      trusted_driver_entries: trustedDriverEntries,
      expected_fares: expectedFares,
      shared_driver_votes: sharedDriverVotes,
      shared_driver_reports: sharedDriverReports,
      push_subscriptions_metadata: pushSubscriptions,
      shared_drivers_you_added: sharedDriversAdded,
      chat_read_state: chatReadState,
      route_alerts: routeAlerts,
      user_reports_you_filed: userReportsFiled,
      user_blocks_you_made: userBlocksMade,
      trust_events_about_you: trustEvents,
      trust_warnings: trustWarnings,
      notifications: userNotifications,
      sanctions: userSanctions,
      ride_waitlist: rideWaitlist,
      ride_participation_ledger: rideParticipationLedger,
    };

    const filename = `loop-my-data-${exportedAt.toISOString().slice(0, 10)}.json`;
    return new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err: unknown) {
    logger.error(
      "Account export error:",
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      { error: "Unable to prepare your data export right now. Please try again later." },
      { status: 500 }
    );
  }
}
