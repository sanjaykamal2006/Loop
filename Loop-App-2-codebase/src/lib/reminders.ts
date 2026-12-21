/**
 * Pure helpers for departure reminders, private route alerts and the
 * one-time notification opt-in prompt.
 *
 * No I/O here: matching/dedupe-window/copy decisions are unit-tested
 * directly, and the server routes (cron reminders, notify-route-alert)
 * derive every recipient and all copy from the database — a client can
 * only name a ride it created, never a recipient or a message.
 */

import { sanitizePushText } from "./pushNotifyJoin";
import { matchCommonPlace, type CommonPlace } from "./places";

// ---------------------------------------------------------------------------
// Departure reminders
// ---------------------------------------------------------------------------

export type ReminderKind = "60m" | "15m";

export const REMINDER_KINDS: readonly ReminderKind[] = ["60m", "15m"];

/**
 * Which reminder (if any) is due for a departure at `nowMs`.
 *
 * Windows are deliberately "catch-up" shaped rather than exact-minute:
 * the cron caller runs every few minutes, so a reminder is due from its
 * threshold until the next threshold takes over:
 *   - more than 60m away        -> nothing
 *   - (15m, 60m] away           -> "60m"
 *   - (0, 15m] away             -> "15m"
 *   - departed / unparseable    -> nothing
 * If the cron was down through the whole 60m window, only the 15m
 * reminder fires — members never get two pings back to back for a
 * missed window. Dedupe (one row per ride/member/kind in
 * departure_reminder_log) is the caller's job; this only picks the kind.
 */
export function dueReminderKind(
  departureTime: string | null | undefined,
  nowMs: number = Date.now()
): ReminderKind | null {
  if (!departureTime) return null;
  const departureMs = new Date(departureTime).getTime();
  if (!Number.isFinite(departureMs)) return null;
  const msUntil = departureMs - nowMs;
  if (msUntil <= 0) return null;
  if (msUntil <= 15 * 60 * 1000) return "15m";
  if (msUntil <= 60 * 60 * 1000) return "60m";
  return null;
}

export interface ReminderPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/**
 * Honest copy: the minutes stated are the real minutes remaining
 * (rounded), not the nominal 60/15 — a ride created 30 minutes before
 * departure gets its first reminder at ~30 minutes and must not claim
 * "in 1 hour". Only the destination is named (already shown to every
 * member in-app); no names, phone numbers or pickup details.
 */
export function buildReminderPushPayload(args: {
  loopId: string;
  destination: string | null | undefined;
  departureTime: string;
  nowMs?: number;
}): ReminderPushPayload {
  const nowMs = args.nowMs ?? Date.now();
  const departureMs = new Date(args.departureTime).getTime();
  const minutes = Number.isFinite(departureMs)
    ? Math.max(1, Math.round((departureMs - nowMs) / 60000))
    : null;
  const destination = sanitizePushText(args.destination, 60);
  const when =
    minutes === null
      ? "soon"
      : minutes === 1
        ? "in about 1 minute"
        : `in about ${minutes} minutes`;
  return {
    title: "Your ride leaves soon",
    body: destination
      ? `Your ride to ${destination} leaves ${when}.`
      : `Your ride leaves ${when}.`,
    url: `/?loop=${args.loopId}`,
    // One slot per ride: the 15m reminder replaces the 60m one on the
    // lock screen instead of stacking.
    tag: `loop-reminder-${args.loopId}`,
  };
}

// ---------------------------------------------------------------------------
// Private route alerts ("notify me")
// ---------------------------------------------------------------------------

export const MAX_ACTIVE_ROUTE_ALERTS = 5;
/** How far ahead an alert date may be (mirrors the DB guard). */
export const ROUTE_ALERT_MAX_ADVANCE_DAYS = 60;

/**
 * Normalise a place name for matching: case, accents, punctuation and
 * spacing differences must not matter ("VIT-AP Campus" == "vit ap
 * campus" == "VITAP  Campus!"). Digits are kept ("Gate 2").
 */
export function normalizeRouteText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function routeTokens(value: string | null | undefined): string[] {
  const normalized = normalizeRouteText(value);
  return normalized ? normalized.split(" ") : [];
}

/**
 * Words that describe a kind of place, not which place. A leg made only
 * of these ("station", "bus stand", "main gate") is too vague to match
 * a specific place: "station" must not push for both Vijayawada and
 * Guntur stations, and "airport" (the Gannavaram common place) must not
 * match RGIA Hyderabad Airport. Generic-only text still matches the
 * exact same generic text on the other side.
 */
const GENERIC_ROUTE_TOKENS = new Set([
  "station", "railway", "bus", "stand", "airport", "gate", "campus",
  "main", "road", "junction", "stop", "terminal", "platform", "near",
  "opposite", "block", "building", "centre", "center", "city", "town",
  "area", "point", "pickup", "drop", "the", "and", "at", "in", "hostel",
]);

function hasSpecificToken(tokens: string[]): boolean {
  return tokens.some((t) => !GENERIC_ROUTE_TOKENS.has(t));
}

/**
 * Campus-family places: an alert for the campus generally should hear
 * about rides from its gates, but the two gates are different pickup
 * points and do not match each other.
 */
function commonPlacesMatch(a: CommonPlace, b: CommonPlace): boolean {
  if (a.id === b.id) return true;
  const campusGates = new Set(["vit-ap-main-gate", "campus-gate-2"]);
  return (
    (a.id === "vit-ap-campus" && campusGates.has(b.id)) ||
    (b.id === "vit-ap-campus" && campusGates.has(a.id))
  );
}

/**
 * One side names a common place (label or alias, exact) and the other
 * is free text. The free text matches when it contains the place's
 * label/alias tokens and every extra token is generic/descriptive
 * ("Vijayawada Railway Station Platform 1", "near VIT-AP Campus"), or
 * when a single-token alias is joined into one word ("vitapcampus").
 * Extra specific tokens mean a different place ("Vijayawada Town" is
 * not Vijayawada Railway Station).
 */
function commonPlaceMatchesFreeText(
  place: CommonPlace,
  freeTokens: string[]
): boolean {
  const freeSet = new Set(freeTokens);
  const terms = [place.label, ...place.aliases];
  for (const term of terms) {
    const termTokens = routeTokens(term);
    if (termTokens.length === 0) continue;
    if (termTokens.every((t) => freeSet.has(t))) {
      const termSet = new Set(termTokens);
      const extras = freeTokens.filter((t) => !termSet.has(t));
      if (extras.every((t) => GENERIC_ROUTE_TOKENS.has(t) || /^[0-9]+$/.test(t))) {
        return true;
      }
    }
    // Joined spelling of a single-token alias: "vitap" in "vitapcampus".
    if (
      termTokens.length === 1 &&
      termTokens[0].length >= 3 &&
      hasSpecificToken(termTokens) &&
      freeTokens.join("").includes(termTokens[0]) &&
      freeTokens.join("").replace(termTokens[0], "").length <= 8
    ) {
      return true;
    }
  }
  return false;
}

/**
 * One leg (from or to) matches when:
 *   - both sides name the same common place via label/alias
 *     ("BZA" == "Vijayawada Railway Station", "PNBS" == "Vijayawada
 *     Bus Stand"), with the campus/gates family rule above — and
 *     different common places never match ("Airport" != "RGIA
 *     Hyderabad Airport", "Vijayawada" != its station/bus stand);
 *   - one side is a common place and the other free text names it
 *     with only generic extras (see commonPlaceMatchesFreeText);
 *   - both sides are free text and one's tokens are a subset of the
 *     other's, with at least one specific (non-generic) token in the
 *     subset ("Hostel D" in "Hostel D Block"; "station" alone never
 *     matches a named station);
 *   - the normalised text is identical, including joined spellings
 *     ("VITAP Campus" == "vit-ap campus").
 * An empty side never matches — a blank alert must not match everything.
 */
export function routeLegMatches(
  alertPlace: string | null | undefined,
  ridePlace: string | null | undefined
): boolean {
  const alertTokens = routeTokens(alertPlace);
  const rideTokens = routeTokens(ridePlace);
  if (alertTokens.length === 0 || rideTokens.length === 0) return false;
  if (alertTokens.join(" ") === rideTokens.join(" ")) return true;
  // Same place, different word breaks: "VITAP Campus" == "vit-ap campus".
  if (alertTokens.join("") === rideTokens.join("")) return true;

  const alertCommon = matchCommonPlace(alertPlace);
  const rideCommon = matchCommonPlace(ridePlace);
  if (alertCommon && rideCommon) {
    return commonPlacesMatch(alertCommon, rideCommon);
  }
  if (alertCommon) return commonPlaceMatchesFreeText(alertCommon, rideTokens);
  if (rideCommon) return commonPlaceMatchesFreeText(rideCommon, alertTokens);

  const alertSet = new Set(alertTokens);
  const rideSet = new Set(rideTokens);
  if (
    hasSpecificToken(alertTokens) &&
    alertTokens.every((t) => rideSet.has(t))
  ) {
    return true;
  }
  if (
    hasSpecificToken(rideTokens) &&
    rideTokens.every((t) => alertSet.has(t))
  ) {
    return true;
  }
  // Single specific token joined into one word on the other side.
  if (
    alertTokens.length === 1 &&
    alertTokens[0].length >= 4 &&
    hasSpecificToken(alertTokens) &&
    rideTokens.join("").includes(alertTokens[0])
  ) {
    return true;
  }
  if (
    rideTokens.length === 1 &&
    rideTokens[0].length >= 4 &&
    hasSpecificToken(rideTokens) &&
    alertTokens.join("").includes(rideTokens[0])
  ) {
    return true;
  }
  return false;
}

/**
 * Re-push bound for route alerts: at most one push per (host, alert
 * owner, travel date) per this window, enforced with the shared
 * rate-limit store in notify-route-alert. Keying on host+owner+date —
 * not on the alert or ride row — means cancelling/recreating the ride
 * or deleting/recreating the alert does not reset it, while a
 * different host or a different travel date still pushes.
 */
export const ROUTE_ALERT_REPUSH_WINDOW_MS = 24 * 60 * 60 * 1000;

export function routeAlertRepushKey(
  hostId: string,
  recipientId: string,
  travelDate: string
): string {
  return `push-route-alert:${hostId}:${recipientId}:${travelDate}`;
}

export interface RouteAlertLike {
  from_location: string;
  to_location: string;
  travel_date: string; // YYYY-MM-DD
}

export interface RideRouteLike {
  start_point: string | null | undefined;
  destination: string | null | undefined;
  departure_time: string | null | undefined;
}

/**
 * Calendar date (YYYY-MM-DD) of an instant in Asia/Kolkata — the
 * timezone VIT-AP students pick alert dates in. A ride departing
 * 00:30 IST on the 26th belongs to the 26th even though it is still
 * the 25th in UTC.
 */
export function kolkataDateString(instant: Date | string): string | null {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (!Number.isFinite(date.getTime())) return null;
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Full alert match: both legs match AND the ride departs on the
 * alert's date (Asia/Kolkata). Date equality is also the expiry rule:
 * once the date passes, no future ride can match, and the purge job
 * deletes the row.
 */
export function routeAlertMatchesRide(
  alert: RouteAlertLike,
  ride: RideRouteLike
): boolean {
  if (!ride.departure_time) return false;
  if (kolkataDateString(ride.departure_time) !== alert.travel_date) return false;
  return (
    routeLegMatches(alert.from_location, ride.start_point) &&
    routeLegMatches(alert.to_location, ride.destination)
  );
}

export interface RouteAlertPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/**
 * Copy names only the ride's own route (public to anyone who can see
 * the ride in the feed) — never the host's name or contact details.
 * The alert itself stays private: the host is not told who, or how
 * many, were alerted. Wording says "is open", not "was just created":
 * a ride edited into the alert's route/date triggers this too.
 */
export function buildRouteAlertPushPayload(args: {
  loopId: string;
  startPoint: string | null | undefined;
  destination: string | null | undefined;
}): RouteAlertPushPayload {
  const from = sanitizePushText(args.startPoint, 50);
  const to = sanitizePushText(args.destination, 50);
  return {
    title: "A ride matches your route alert",
    body:
      from && to
        ? `A ride from ${from} to ${to} matching your alert is open. Open Loop to see it.`
        : to
          ? `A ride to ${to} matching your alert is open. Open Loop to see it.`
          : "A ride matching your route alert is open. Open Loop to see it.",
    url: `/?loop=${args.loopId}`,
    tag: `loop-route-alert-${args.loopId}`,
  };
}

// ---------------------------------------------------------------------------
// One-time notification opt-in prompt
// ---------------------------------------------------------------------------

/**
 * localStorage keys are per-account: on a shared device one student's
 * dismissal must not suppress another student's prompt, and vice versa.
 * "Dismissed" is forever (spec): once the student answers either way,
 * the prompt never shows again for that account on this device. The
 * Profile toggle remains the way to change the choice later.
 */
export const NOTIF_PROMPT_PENDING_PREFIX = "loop_notif_prompt_pending_";
export const NOTIF_PROMPT_DISMISSED_PREFIX = "loop_notif_prompt_dismissed_";
export const NOTIF_PROMPT_EVENT = "loop:notif-prompt-pending";

export function notifPromptPendingKey(userId: string): string {
  return `${NOTIF_PROMPT_PENDING_PREFIX}${userId}`;
}

export function notifPromptDismissedKey(userId: string): string {
  return `${NOTIF_PROMPT_DISMISSED_PREFIX}${userId}`;
}

/**
 * Record that the student just joined or created their first ride, so
 * the prompt may show. No-op once dismissed, and no-op when the
 * browser permission is already decided (granted = already opted in
 * somewhere; denied = the browser will not let us ask again, so
 * prompting would be a dead end).
 */
export function markNotificationPromptPending(userId: string): void {
  if (typeof window === "undefined" || !userId) return;
  try {
    if (localStorage.getItem(notifPromptDismissedKey(userId)) === "true") return;
    if (
      typeof Notification !== "undefined" &&
      Notification.permission !== "default"
    ) {
      return;
    }
    localStorage.setItem(notifPromptPendingKey(userId), "true");
    window.dispatchEvent(new CustomEvent(NOTIF_PROMPT_EVENT));
  } catch {
    // Storage unavailable (private mode): the prompt simply never
    // shows; the Profile toggle still works.
  }
}

export function dismissNotificationPrompt(userId: string): void {
  if (typeof window === "undefined" || !userId) return;
  try {
    localStorage.setItem(notifPromptDismissedKey(userId), "true");
    localStorage.removeItem(notifPromptPendingKey(userId));
  } catch {
    // See above.
  }
}

export interface NotificationPromptState {
  pending: boolean;
  dismissed: boolean;
  /** Browser permission: "default" is the only state we may ask in. */
  permission: NotificationPermission | "unsupported";
}

/**
 * The prompt shows exactly when: a join/create marked it pending, it
 * was never dismissed, and the browser permission is still undecided.
 * (iOS-not-installed still shows, with honest Add-to-Home-Screen copy —
 * the component owns that branch.)
 */
export function shouldShowNotificationPrompt(
  state: NotificationPromptState
): boolean {
  return state.pending && !state.dismissed && state.permission === "default";
}

export function readNotificationPromptState(
  userId: string
): NotificationPromptState {
  const permission: NotificationPromptState["permission"] =
    typeof window === "undefined" || typeof Notification === "undefined"
      ? "unsupported"
      : Notification.permission;
  if (typeof window === "undefined" || !userId) {
    return { pending: false, dismissed: true, permission };
  }
  try {
    return {
      pending: localStorage.getItem(notifPromptPendingKey(userId)) === "true",
      dismissed:
        localStorage.getItem(notifPromptDismissedKey(userId)) === "true",
      permission,
    };
  } catch {
    return { pending: false, dismissed: true, permission };
  }
}
