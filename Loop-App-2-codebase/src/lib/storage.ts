/**
 * Central helper for app-owned localStorage keys.
 *
 * Every cache the app writes is prefixed with "loop_" so a sign-out can wipe
 * all user data from a shared device in one pass. Device-level preferences
 * (notification opt-in) are intentionally preserved across sign-outs.
 */

export const DEVICE_PREFERENCE_KEYS: readonly string[] = [
  "loop_notifications_enabled",
  // Who turned notifications on on this device. Preserved with the flag so a
  // different account signing in on a shared device is never shown as
  // subscribed just because the previous user opted in.
  "loop_notifications_enabled_owner",
];

const APP_KEY_PREFIX = "loop_";

/**
 * Removes every app-owned cache entry (profile, messages, members, emergency
 * contacts, selected loop, legacy offline session, …).
 * Safe to call in any browser context; never throws.
 */
export function clearUserStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(APP_KEY_PREFIX)) continue;
      if (DEVICE_PREFERENCE_KEYS.includes(key)) continue;
      doomed.push(key);
    }
    doomed.forEach((key) => window.localStorage.removeItem(key));
  } catch {
    // Storage can be unavailable (private mode); sign-out must still proceed.
  }
}

/**
 * Per-user owned cache entries. Stored shape: { __owner: <user id>, v: value }.
 * Restoring is only allowed for the same owner, so two accounts sharing a
 * device can never read each other's cached state (ride cards, selected loop,
 * unread badges).
 */
export const CACHE_OWNER_FIELD = "__owner";

export function writeOwnedCache(key: string, value: unknown, ownerId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      key,
      JSON.stringify({ [CACHE_OWNER_FIELD]: ownerId, v: value, savedAt: Date.now() })
    );
  } catch {
    // Private mode / quota — cache is best-effort.
  }
}

export interface OwnedCacheEntry<T> {
  value: T;
  /** Epoch ms when the snapshot was written; null for legacy entries. */
  savedAt: number | null;
}

export function readOwnedCacheWithMeta<T>(key: string, ownerId: string): OwnedCacheEntry<T> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { __owner?: string; v?: T; savedAt?: unknown };
    if (!parsed || parsed.__owner !== ownerId) {
      // Owner mismatch (shared device) — clear the stale entry.
      window.localStorage.removeItem(key);
      return null;
    }
    if (parsed.v === undefined || parsed.v === null) return null;
    return {
      value: parsed.v,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : null,
    };
  } catch {
    return null;
  }
}

export function readOwnedCache<T>(key: string, ownerId: string): T | null {
  return readOwnedCacheWithMeta<T>(key, ownerId)?.value ?? null;
}
