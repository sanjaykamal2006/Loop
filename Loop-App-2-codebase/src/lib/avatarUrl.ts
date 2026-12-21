"use client";

import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";

/**
 * Avatar values stored in profiles.avatar_url.
 *
 * Round 4 (20261119): the avatars bucket is private and avatar_url stores
 * the bare object path ("<uid>-<ts>.<ext>"). Legacy rows still hold the old
 * public URL; both shapes resolve here to a short-lived signed URL.
 * Optimistic previews (blob:/data:) and any other absolute URL pass through
 * unchanged so rendering never regresses on an unrecognised value.
 *
 * Signing requires the storage SELECT policy (displayable avatars only).
 * While the bucket is still public (app deployed, migration not yet
 * applied) signing other users' avatars fails under the old own-only
 * policy, so resolution falls back to the public URL; once the bucket
 * flips private the signed path succeeds and the fallback is unreachable
 * in practice. Failures are negative-cached briefly so a feed full of
 * avatars does not hammer the storage API.
 */

const PUBLIC_AVATAR_MARKER = "/storage/v1/object/public/avatars/";
const BARE_PATH_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:-[0-9]+)?(?:\/[A-Za-z0-9._-]+)?\.(?:jpg|jpeg|png|webp|gif|heic|heif|avif|jfif)$/i;

export const AVATAR_SIGNED_URL_TTL_SECONDS = 3600;
// Refresh a little before the signed URL actually expires.
const CACHE_TTL_MS = (AVATAR_SIGNED_URL_TTL_SECONDS - 300) * 1000;
const FAILURE_CACHE_TTL_MS = 30_000;

interface CacheEntry {
  url: string | null;
  expiresAt: number;
}

const signedCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string | null>>();

/**
 * Extracts the avatars-bucket object path from a stored avatar value:
 * a bare path, or a legacy public URL. Returns null for anything else
 * (blob previews, external URLs, empty).
 */
export function parseAvatarObjectPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const markerIdx = trimmed.indexOf(PUBLIC_AVATAR_MARKER);
  if (markerIdx >= 0) {
    let path = trimmed.slice(markerIdx + PUBLIC_AVATAR_MARKER.length).split(/[?#]/)[0];
    try {
      path = decodeURIComponent(path);
    } catch {
      return null;
    }
    return path || null;
  }

  if (BARE_PATH_RE.test(trimmed)) return trimmed;
  return null;
}

/**
 * Allowlist for values rendered directly as an <img> src: https URLs,
 * blob: previews, and data:image previews only. Anything else
 * (javascript:, data:text/html, plain http, malformed) returns null so
 * a stored/DOM-derived string can never be reinterpreted as HTML.
 */
export function safeAvatarRenderUrl(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:" || parsed.protocol === "blob:") {
    // Re-encode from the parsed URL so no HTML meta-character from the
    // original string reaches the DOM.
    return encodeURI(parsed.href);
  }
  if (
    parsed.protocol === "data:" &&
    /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)
  ) {
    return trimmed;
  }
  return null;
}

/** True when the value needs signing (bare path or legacy public URL). */
export function isStoredAvatarValue(value: string | null | undefined): boolean {
  return parseAvatarObjectPath(value) !== null;
}

function publicUrlFallback(path: string): string {
  return supabase.storage.from("avatars").getPublicUrl(path).data.publicUrl;
}

async function signAvatarPath(path: string): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from("avatars")
    .createSignedUrl(path, AVATAR_SIGNED_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    // Bucket still public (pre-20261119) or object not displayable to the
    // caller. The public URL works in the first case and 404s into the
    // initials fallback in the second; either way it beats a blank avatar
    // during the deploy window.
    if (error) logger.warn("Avatar signing failed, using public URL fallback:", error.message);
    return publicUrlFallback(path);
  }
  return data.signedUrl;
}

/**
 * Resolves a stored avatar value to a renderable URL. Returns the value
 * unchanged for blob:/data:/external URLs, a cached signed URL for stored
 * paths, and null for empty values.
 */
export async function resolveAvatarUrl(
  value: string | null | undefined
): Promise<string | null> {
  if (!value || !value.trim()) return null;
  const path = parseAvatarObjectPath(value);
  if (!path) return safeAvatarRenderUrl(value);

  const now = Date.now();
  const hit = signedCache.get(path);
  if (hit && hit.expiresAt > now) return hit.url;

  const pending = inFlight.get(path);
  if (pending) return pending;

  const request = signAvatarPath(path)
    .then((url) => {
      signedCache.set(path, {
        url,
        expiresAt: Date.now() + (url ? CACHE_TTL_MS : FAILURE_CACHE_TTL_MS),
      });
      return url;
    })
    .catch((err) => {
      logger.warn("Avatar URL resolution failed:", err);
      signedCache.set(path, { url: null, expiresAt: Date.now() + FAILURE_CACHE_TTL_MS });
      return null;
    })
    .finally(() => {
      inFlight.delete(path);
    });
  inFlight.set(path, request);
  return request;
}

/** Drops the cached signed URL for a stored value (e.g. after img error). */
export function invalidateAvatarUrl(value: string | null | undefined): void {
  const path = parseAvatarObjectPath(value);
  if (path) signedCache.delete(path);
}

/** Test hook: clears signed-URL cache and in-flight requests. */
export function clearAvatarUrlCache(): void {
  signedCache.clear();
  inFlight.clear();
}
