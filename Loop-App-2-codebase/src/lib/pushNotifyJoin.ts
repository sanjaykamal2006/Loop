/**
 * Pure helpers for the member-joined push notification.
 *
 * The client may only say "I joined loop X". Recipient and copy are always
 * derived server-side from the database, so this module deliberately has no
 * way to express a client-supplied title/body/recipient.
 */

export const LIVE_LOOP_STATUSES = ["open", "started", "active", "in_progress"] as const;

/** A join older than this is not "just joined" and must not notify. */
export const JOIN_NOTIFY_WINDOW_MS = 10 * 60 * 1000;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type NotifyJoinBodyResult =
  | { ok: true; loopId: string }
  | { ok: false; error: string };

export function parseLoopIdBody(body: unknown): NotifyJoinBodyResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid request body" };
  }
  const record = body as Record<string, unknown>;
  // Reject smuggled dispatch fields outright instead of ignoring them, so a
  // client can never believe it controlled recipients or copy.
  for (const forbidden of ["userIds", "userId", "title", "body", "url", "tag", "content", "message", "text", "senderId", "senderName"]) {
    if (forbidden in record) {
      return { ok: false, error: `Field not allowed: ${forbidden}` };
    }
  }
  const loopId = record.loopId;
  if (typeof loopId !== "string" || !UUID_RE.test(loopId)) {
    return { ok: false, error: "loopId must be a UUID" };
  }
  return { ok: true, loopId };
}

/** Back-compat alias: the join route's original name for the shared parser. */
export const parseNotifyJoinBody = parseLoopIdBody;

/**
 * True when the ride's window (departure + 5h) has already passed. Status
 * can still read live until the expiry cron runs, so push routes must check
 * expiry themselves instead of trusting status alone. A missing/unparseable
 * expiry is treated as not expired — the status/recency checks still gate.
 */
export function isRideExpired(
  expiresAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!expiresAt) return false;
  const expiresMs = new Date(expiresAt).getTime();
  return Number.isFinite(expiresMs) && expiresMs <= nowMs;
}

export function isRecentJoin(
  joinedAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!joinedAt) return false;
  const joinedMs = new Date(joinedAt).getTime();
  if (!Number.isFinite(joinedMs)) return false;
  const age = nowMs - joinedMs;
  // Small clock-skew allowance for a joined_at marginally in the future.
  return age >= -60_000 && age <= JOIN_NOTIFY_WINDOW_MS;
}

/** Strip control characters / collapse whitespace and cap length for push copy. */
export function sanitizePushText(value: string | null | undefined, maxLen: number): string {
  const cleaned = (value ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

export interface JoinPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export function buildJoinPushPayload(args: {
  loopId: string;
  joinerName: string | null | undefined;
  destination: string | null | undefined;
}): JoinPushPayload {
  const name = sanitizePushText(args.joinerName, 40) || "A student";
  const destination = sanitizePushText(args.destination, 60);
  return {
    title: "New passenger on your ride",
    body: destination
      ? `${name} joined your ride to ${destination}.`
      : `${name} joined your ride.`,
    // Relative deep link only; never client-controlled.
    url: `/?loop=${args.loopId}`,
    // One notification slot per ride: repeat joins replace, not stack.
    tag: `loop-join-${args.loopId}`,
  };
}
