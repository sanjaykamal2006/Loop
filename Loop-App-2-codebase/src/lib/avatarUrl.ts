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
 * Signing is batched: every resolveAvatarUrl call made in the same tick
 * (a feed render mounts up to 30 FastAvatars at once) coalesces into ONE
 * createSignedUrls request instead of one createSignedUrl per creator.
 * Signed URLs are cached in memory until shortly before expiry, so
 * re-renders, polls and tab switches re-sign nothing.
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

// Short-lived: a signed URL is a bearer link to a privacy-scoped photo,
// so keep its life (and any HTTP cache of it) brief (C2).
export const AVATAR_SIGNED_URL_TTL_SECONDS = 900;
// Refresh a little before the signed URL actually expires.
const CACHE_TTL_MS = (AVATAR_SIGNED_URL_TTL_SECONDS - 120) * 1000;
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

// --- Batched signing ---------------------------------------------------
// Resolvers waiting for the next flush, keyed by object path. A feed
// render asks for up to 30 avatars in one commit; flushing on a
// microtask lets all of those calls share a single storage request.
const signQueue = new Map<string, Array<(url: string | null) => void>>();
let signFlushScheduled = false;
// Stay well under any storage API batch limit; a feed page is 30.
const SIGN_BATCH_SIZE = 100;

function settleSign(path: string, url: string | null, cacheTtlMs: number): void {
  signedCache.set(path, { url, expiresAt: Date.now() + cacheTtlMs });
  inFlight.delete(path);
  const resolvers = signQueue.get(path) ?? [];
  signQueue.delete(path);
  for (const resolve of resolvers) resolve(url);
}

async function flushSignQueue(): Promise<void> {
  signFlushScheduled = false;
  const paths = Array.from(signQueue.keys());
  for (let i = 0; i < paths.length; i += SIGN_BATCH_SIZE) {
    const chunk = paths.slice(i, i + SIGN_BATCH_SIZE);
    try {
      const { data, error } = await supabase.storage
        .from("avatars")
        .createSignedUrls(chunk, AVATAR_SIGNED_URL_TTL_SECONDS);
      if (error || !data) {
        // Bucket still public (pre-20261119) or signing unavailable: the
        // public URL works in the first case and 404s into the initials
        // fallback in the second; either way it beats a blank avatar
        // during the deploy window. Cached for the full TTL exactly as
        // the old per-path fallback was; an img error invalidates and
        // retries once (FastAvatar), so a bucket flip self-heals.
        if (error) logger.warn("Avatar signing failed, using public URL fallback:", error.message);
        for (const path of chunk) settleSign(path, publicUrlFallback(path), CACHE_TTL_MS);
        continue;
      }
      const byPath = new Map<string, string | null>();
      data.forEach((item, idx) => {
        // Items carry their path; fall back to request order if absent.
        const path = item.path ?? chunk[idx];
        if (path) byPath.set(path, item.error ? null : item.signedUrl);
      });
      for (const path of chunk) {
        const signed = byPath.get(path);
        if (signed) {
          settleSign(path, signed, CACHE_TTL_MS);
        } else {
          // Per-object failure (not displayable to the caller, deleted):
          // same public-URL fallback as a whole-batch failure.
          settleSign(path, publicUrlFallback(path), CACHE_TTL_MS);
        }
      }
    } catch (err) {
      logger.warn("Avatar URL resolution failed:", err);
      for (const path of chunk) settleSign(path, null, FAILURE_CACHE_TTL_MS);
    }
  }
}

function queueSign(path: string): Promise<string | null> {
  const request = new Promise<string | null>((resolve) => {
    const resolvers = signQueue.get(path) ?? [];
    resolvers.push(resolve);
    signQueue.set(path, resolvers);
  });
  inFlight.set(path, request);
  if (!signFlushScheduled) {
    signFlushScheduled = true;
    queueMicrotask(() => {
      void flushSignQueue();
    });
  }
  return request;
}

/**
 * Resolves a stored avatar value to a renderable URL. Returns the value
 * unchanged for blob:/data:/external URLs, a cached signed URL for stored
 * paths, and null for empty values. Concurrent calls for different paths
 * share one batched signing request.
 */
export async function resolveAvatarUrl(
  value: string | null | undefined
): Promise<string | null> {
  if (!value || !value.trim()) return null;
  const path = parseAvatarObjectPath(value);
  if (!path) return safeAvatarRenderUrl(value);

  const hit = signedCache.get(path);
  if (hit && hit.expiresAt > Date.now()) return hit.url;

  const pending = inFlight.get(path);
  if (pending) return pending;

  return queueSign(path);
}

/**
 * Resolves many stored avatar values at once, keyed by the input value.
 * All uncached paths go out in a single createSignedUrls request.
 */
export async function resolveAvatarUrls(
  values: (string | null | undefined)[]
): Promise<Map<string, string | null>> {
  const unique = Array.from(
    new Set(values.filter((v): v is string => Boolean(v && v.trim())))
  );
  const resolved = await Promise.all(unique.map((v) => resolveAvatarUrl(v)));
  return new Map(unique.map((v, i) => [v, resolved[i]]));
}

/** Drops the cached signed URL for a stored value (e.g. after img error). */
export function invalidateAvatarUrl(value: string | null | undefined): void {
  const path = parseAvatarObjectPath(value);
  if (path) signedCache.delete(path);
}

/**
 * Drop every service-worker image cache on this device. Called on
 * sign-out and after replacing/deleting your own avatar, so photos do
 * not linger in Cache Storage for the next account or past revocation
 * (C2). Best-effort: never throws.
 */
export async function clearAvatarImageCaches(): Promise<void> {
  try {
    if (typeof window === "undefined" || !("caches" in window)) return;
    const keys = await window.caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith("loop-images-"))
        .map((k) => window.caches.delete(k))
    );
  } catch {
    // Cache Storage unavailable (private mode etc.) — nothing to clear.
  }
}

/** Test hook: clears signed-URL cache and in-flight requests. */
export function clearAvatarUrlCache(): void {
  signedCache.clear();
  inFlight.clear();
}
