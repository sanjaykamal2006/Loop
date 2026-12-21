import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { logger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rateLimit";
import { sendWebPushNotification } from "@/lib/webPush";
import { validatePushSendPayload } from "@/lib/pushValidation";
import { readJsonBody } from "@/lib/requestBody";

export const dynamic = "force-dynamic";

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Internal-only push dispatch.
 *
 * Authorization model (2026-12-20 security fix): ONLY server-side callers
 * holding the service-role key may send pushes. Ordinary authenticated users
 * are rejected — previously any logged-in student could push arbitrary
 * title/body/click-URL content to arbitrary user IDs (spam/phishing).
 * The frontend never called this route, so no client flow breaks; future
 * user-triggered notifications must go through a server route that derives
 * recipients and content from a verified event (e.g. "passenger joined
 * loop X"), never from client-supplied userIds/title/body.
 */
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

    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseServiceKey) {
      logger.error("Push send: server configuration error");
      return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
    }

    if (!safeCompare(token, supabaseServiceKey)) {
      return NextResponse.json(
        { error: "Forbidden: push dispatch is internal-only" },
        { status: 403 }
      );
    }

    const rateLimit = await checkRateLimit("push-send:service_role", 30, 60 * 1000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many push notification requests. Please wait." },
        {
          status: 429,
          headers: { "Retry-After": String(rateLimit.resetInSeconds) },
        }
      );
    }

    const parsedBody = await readJsonBody(req, 8192);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error === "too_large" ? "Request body too large" : "Invalid JSON body" },
        { status: parsedBody.error === "too_large" ? 413 : 400 }
      );
    }
    const rawBody: unknown = parsedBody.value;

    const validation = validatePushSendPayload(rawBody);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }
    const { userIds, title, body, url, tag } = validation.value;

    const result = await sendWebPushNotification({
      userIds,
      payload: { title, body, url, tag },
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("Push dispatch error:", message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
