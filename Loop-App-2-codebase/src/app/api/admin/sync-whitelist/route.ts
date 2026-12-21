import { NextRequest, NextResponse } from "next/server";
import { syncWhitelistToDatabase } from "@/lib/syncWhitelist";
import { checkRateLimit, getClientIp } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";
import crypto from "crypto";

export const dynamic = "force-dynamic";

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Admin API route to sync the code-based EXTERNAL_EMAIL_WHITELIST in authConfig.ts
 * with the public.allowed_external_emails table in Supabase.
 *
 * Security controls:
 * 1. POST only (GET rejected with 405 Method Not Allowed)
 * 2. Mandatory Bearer Authorization header matching the dedicated
 *    CRON_SECRET. The service-role key is never accepted as a bearer here;
 *    when CRON_SECRET is unset the route fails closed with 503
 * 3. No secrets in URL query parameters
 * 4. PII protection: Returns only status and count, no raw email dumps
 */
export async function GET() {
  return NextResponse.json(
    { error: "Method Not Allowed. Use authenticated POST." },
    { status: 405 }
  );
}

export async function POST(request: NextRequest) {
  // Brute-force throttle ahead of the bearer check, keyed by caller IP.
  const limit = await checkRateLimit(`sync-whitelist:${getClientIp(request)}`, 10, 10 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(limit.resetInSeconds) } }
    );
  }

  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization") || "";

  if (!cronSecret) {
    logger.error("admin/sync-whitelist: CRON_SECRET is not configured; refusing to run (service-role key is not accepted as a bearer)");
    return NextResponse.json(
      { error: "Service unavailable" },
      { status: 503 }
    );
  }

  if (!safeCompare(authHeader, `Bearer ${cronSecret}`)) {
    return NextResponse.json(
      { error: "Unauthorized: Invalid or missing authorization bearer token." },
      { status: 401 }
    );
  }

  const result = await syncWhitelistToDatabase();

  if (!result.success) {
    return NextResponse.json(
      {
        success: false,
        error: result.error || "Failed to sync whitelist",
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    success: true,
    message: "External email whitelist successfully synced to Supabase database",
    count: result.syncedEmails.length,
    timestamp: new Date().toISOString(),
  });
}
