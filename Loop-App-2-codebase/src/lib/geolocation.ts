/**
 * Shared geolocation-denied handling.
 *
 * When the user (or a previous tap) denied location, browsers remember
 * that choice for the site and getCurrentPosition fails immediately
 * with PERMISSION_DENIED — no prompt is shown again until the user
 * changes the site setting. Loop must say that plainly instead of
 * surfacing the raw "User denied Geolocation" error, and every retry
 * press must call getCurrentPosition again (fresh, maximumAge 0) so
 * that once the setting is fixed, the next press just works.
 */
export const GEOLOCATION_PERMISSION_DENIED = 1;

export function isGeolocationPermissionDenied(
  err: unknown
): err is GeolocationPositionError {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === GEOLOCATION_PERMISSION_DENIED
  );
}

/** Steps shown wherever location was blocked. Keep in sync everywhere. */
export const LOCATION_BLOCKED_STEPS: string[] = [
  "Tap the lock (or site-settings) icon in your browser's address bar.",
  "Open Permissions / Site settings, set Location to Allow.",
  "Come back here and tap Retry — Loop will ask again.",
];

export const LOCATION_BLOCKED_EXPLANATION =
  "Your browser blocked location for Loop, so it won't ask again until you allow it in site settings. Loop can't change that setting for you.";
