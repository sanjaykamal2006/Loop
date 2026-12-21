import type { Loop } from "@/lib/types";
import { isRideLive } from "@/lib/rideState";

/**
 * Ride invite links: `/?loop=<uuid>` on the single-page app.
 *
 * The only return target this module ever builds is that exact shape from a
 * validated UUID. Arbitrary `next`/`returnTo` parameters are never read, so
 * a crafted link cannot bounce a freshly logged-in student to another site
 * (open redirect) — the worst it can do is name a ride that does not exist.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRideId(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Invite URL for one ride. Caller supplies the origin (window.location.origin). */
export function buildRideInviteUrl(origin: string, rideId: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/?loop=${encodeURIComponent(rideId)}`;
}

/**
 * The raw `loop` param, unvalidated — callers distinguish "no link" (null)
 * from "link with a garbage id" (string that fails isRideId) so the latter
 * gets an honest invalid-link message instead of a silent home screen.
 */
export function rideLinkParam(search: string): string | null {
  try {
    return new URLSearchParams(search).get("loop");
  } catch {
    return null;
  }
}

/**
 * Where an auth email (password reset) should land the student: back on the
 * ride they were invited to, if the current URL names a valid one, else the
 * app root. Built only from the origin + validated UUID.
 */
export function authReturnUrl(origin: string, search: string): string {
  const rideId = rideLinkParam(search);
  return isRideId(rideId) ? buildRideInviteUrl(origin, rideId) : origin;
}

/**
 * Pending-ride handoff across login. The `?loop=` param already survives an
 * in-place email/password login (the URL never changes), but an auth flow
 * that redirects through the bare origin would drop it; sessionStorage
 * (same tab) is the backup. Only a validated UUID is ever stored.
 */
export const PENDING_RIDE_STORAGE_KEY = "loop_pending_ride_id";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** Remember the invited ride from the current URL, if it names a valid one. */
export function rememberPendingRide(
  search: string,
  storage: StorageLike | null = defaultStorage()
): void {
  const rideId = rideLinkParam(search);
  if (!storage || !isRideId(rideId)) return;
  try {
    storage.setItem(PENDING_RIDE_STORAGE_KEY, rideId);
  } catch {
    /* storage unavailable — the URL param is still the primary path */
  }
}

/**
 * Resolve which ride to open after login: the URL param wins; otherwise a
 * remembered pending ride. Returns `{ rideId }` for a valid target,
 * `{ invalid: true }` when the URL named a ride but the id is malformed,
 * or `{}` when there is no invite at all. Any remembered ride is consumed
 * (cleared) either way so it cannot hijack a later, unrelated login.
 */
export function resolveRideLinkTarget(
  search: string,
  storage: StorageLike | null = defaultStorage()
): { rideId?: string; invalid?: boolean } {
  let pending: string | null = null;
  if (storage) {
    try {
      pending = storage.getItem(PENDING_RIDE_STORAGE_KEY);
      storage.removeItem(PENDING_RIDE_STORAGE_KEY);
    } catch {
      pending = null;
    }
  }
  const param = rideLinkParam(search);
  if (param !== null) {
    return isRideId(param) ? { rideId: param } : { invalid: true };
  }
  return isRideId(pending) ? { rideId: pending } : {};
}

/**
 * Honest dead-ride message for an invite link, or null when the ride is
 * still live. Uses the same live definition as the DB (rideState): a ride
 * that departed an hour ago but has not expired is still openable.
 */
export function deadRideLinkMessage(
  loop: {
    status?: string | null;
    departure_time?: string | null;
    expires_at?: string | null;
  },
  nowMs: number = Date.now()
): string | null {
  if (
    isRideLive(
      {
        status: loop.status as Loop["status"],
        departure_time: loop.departure_time ?? "",
        expires_at: loop.expires_at ?? "",
      },
      nowMs
    )
  )
    return null;
  if (loop.status === "cancelled") {
    return "This ride was cancelled by the host, so the invite link no longer works.";
  }
  if (loop.status === "ended" || loop.status === "completed") {
    return "This ride has already ended, so the invite link no longer works.";
  }
  return "This ride has expired, so the invite link no longer works.";
}

export const RIDE_LINK_NOT_FOUND_MESSAGE =
  "We couldn't find that ride. It may have been deleted, or the link may be wrong.";

export const RIDE_LINK_INVALID_MESSAGE =
  "That ride link isn't valid. Ask the sender to share the ride again from Loop.";

export const RIDE_LINK_LOAD_FAILED_MESSAGE =
  "Couldn't load that ride link. Check your connection and open the link again.";

export type ShareRideInviteResult = "shared" | "copied" | "cancelled" | "failed";

/**
 * Share one ride's invite link: native share sheet when available, else
 * copy the link to the clipboard. The link (not just ride text) is always
 * what gets shared/copied, so the recipient lands on this exact ride.
 */
export async function shareRideInvite(opts: {
  rideId: string;
  text: string;
  origin?: string;
}): Promise<ShareRideInviteResult> {
  const origin =
    opts.origin ??
    (typeof window !== "undefined" ? window.location.origin : "");
  const url = buildRideInviteUrl(origin, opts.rideId);
  const text = opts.text.includes(url) ? opts.text : `${opts.text}\n${url}`;

  if (typeof navigator !== "undefined" && navigator.share) {
    try {
      await navigator.share({ title: "LOOP Ride", text, url });
      return "shared";
    } catch (e: unknown) {
      if (e instanceof Error && e.name === "AbortError") return "cancelled";
      // Share sheet failed for another reason: fall through to copying.
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}
