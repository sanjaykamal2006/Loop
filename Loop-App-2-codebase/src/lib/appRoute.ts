import type { View } from "@/lib/types";
import { isRideId, PENDING_RIDE_STORAGE_KEY } from "@/lib/rideLink";

/**
 * Per-screen URLs for the single-page app.
 *
 * Canonical paths:
 *   home             /
 *   create           /create
 *   chat-list        /chats
 *   profile          /profile
 *   trusted-vehicles /profile/drivers
 *   past-loops       /profile/past-loops
 *   wants            /wants
 *   ride-details     /ride/<uuid>
 *   chat             /ride/<uuid>/chat
 *
 * The legacy share-link shape `/?loop=<uuid>` keeps working and resolves
 * to ride-details (buildRideInviteUrl still emits it, so links already
 * shared in chats/WhatsApp are untouched). A ride id is only ever taken
 * from a validated UUID segment/param — arbitrary path text never becomes
 * a ride id, and unknown paths are reported as `known: false` so the
 * catch-all route can 404 instead of silently rendering Home.
 */

export interface AppRoute {
  view: View;
  /** Validated ride UUID for ride-details / chat routes. */
  rideId?: string;
  /** The URL named a ride, but the id was not a UUID. */
  invalidRideId?: boolean;
  /** False for paths that are not app screens (real 404s). */
  known: boolean;
}

const STATIC_ROUTES: Record<string, View> = {
  "/": "home",
  "/home": "home",
  "/create": "create",
  "/chats": "chat-list",
  "/chat": "chat-list",
  "/profile": "profile",
  "/profile/drivers": "trusted-vehicles",
  "/drivers": "trusted-vehicles",
  "/profile/past-loops": "past-loops",
  "/past-loops": "past-loops",
  "/wants": "wants",
};

const VIEW_PATHS: Record<Exclude<View, "ride-details" | "chat">, string> = {
  home: "/",
  create: "/create",
  "chat-list": "/chats",
  profile: "/profile",
  "trusted-vehicles": "/profile/drivers",
  "past-loops": "/profile/past-loops",
  wants: "/wants",
};

/** Canonical URL for a screen. Ride screens need the ride id; without one they fall back home. */
export function buildAppRoute(view: View, rideId?: string | null): string {
  if (view === "ride-details" || view === "chat") {
    if (!isRideId(rideId)) return "/";
    return view === "chat" ? `/ride/${rideId}/chat` : `/ride/${rideId}`;
  }
  return VIEW_PATHS[view];
}

export function parseAppRoute(pathname: string, search = ""): AppRoute {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

  const rideMatch = path.match(/^\/ride\/([^/]+)(\/chat)?$/);
  if (rideMatch) {
    const [, rawId, chatSuffix] = rideMatch;
    let rideId = rawId;
    try {
      rideId = decodeURIComponent(rawId);
    } catch {
      /* keep raw; UUID check below rejects it */
    }
    if (!isRideId(rideId)) {
      return { view: "home", invalidRideId: true, known: true };
    }
    return { view: chatSuffix ? "chat" : "ride-details", rideId, known: true };
  }

  const staticView = STATIC_ROUTES[path];
  if (staticView) {
    // Legacy invite link: /?loop=<uuid> opens that ride. Only honoured on
    // the home path so a stray ?loop= on another screen cannot hijack it.
    if (path === "/" || path === "/home") {
      const param = new URLSearchParams(search).get("loop");
      if (param !== null) {
        return isRideId(param)
          ? { view: "ride-details", rideId: param, known: true }
          : { view: "home", invalidRideId: true, known: true };
      }
    }
    return { view: staticView, known: true };
  }

  return { view: "home", known: false };
}

/**
 * Remember an invited ride from a /ride/<uuid> link opened while logged
 * out, mirroring rememberPendingRide for the legacy ?loop= shape: if an
 * auth flow redirects through the bare origin and drops the path, login
 * still lands on the ride. Only a validated UUID is stored.
 */
export function rememberPendingRideRoute(pathname: string): void {
  const route = parseAppRoute(pathname);
  if (!route.rideId || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(PENDING_RIDE_STORAGE_KEY, route.rideId);
  } catch {
    /* storage unavailable — the URL itself is still the primary path */
  }
}
