"use client";

import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import type { Loop, LoopMember } from "@/lib/types";

/**
 * Display-field data layer for feed / roster / profile rendering.
 *
 * Direct profile reads are self-only (20261133). Other people are
 * visible only through SECURITY DEFINER RPCs:
 *   - get_display_profiles(ids)   name/avatar/college-email tick
 *   - get_loop_member_counts(ids) seat counts without roster access
 *   - get_loop_roster(loop_id)    sole reg_no/gender/bio source, only
 *                                 for creator/members from 48h before
 *                                 departure until expiry (own row always
 *                                 full); display-only rows otherwise
 * No table-query fallbacks: an embed fallback would reintroduce the
 * sensitive fields this design removed. RPC failure degrades to
 * cached/placeholder display data.
 *
 * Cold open enriches twice over largely the same rides (home feed, then
 * joined rides for Chats), and every poll/search/load-more enriches
 * again. Results are therefore cached per id for a few seconds and
 * in-flight requests are shared, so overlapping enrichments fetch only
 * the ids nobody has asked for yet instead of re-running both RPCs.
 * Display fields (name/avatar/tick) tolerate a minute of staleness;
 * member counts get only a few seconds so a join/leave is reflected
 * almost immediately. Failures and absent ids are never cached.
 */

export interface DisplayProfile {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
  is_student_verified: boolean | null;
}

/** RPC that never throws: display enrichment must degrade, not break feed/roster. */
async function safeRpc(
  name: "get_display_profiles" | "get_loop_member_counts" | "get_loop_roster",
  args: Record<string, unknown>
): Promise<{ data: unknown; error: { message: string } | null }> {
  try {
    const { data, error } = await supabase.rpc(name, args as never);
    return { data, error };
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
  }
}

function uniqueIds(ids: (string | null | undefined)[]): string[] {
  return Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
}

const DISPLAY_PROFILE_CACHE_TTL_MS = 60_000;
const MEMBER_COUNT_CACHE_TTL_MS = 5_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const displayProfileCache = new Map<string, CacheEntry<DisplayProfile>>();
const memberCountCache = new Map<string, CacheEntry<number>>();
const displayProfileInFlight = new Map<string, Promise<DisplayProfile | undefined>>();
const memberCountInFlight = new Map<string, Promise<number | undefined>>();

/** Test hook / account-switch hygiene: drops cached display data. */
export function clearLoopDisplayCache(): void {
  displayProfileCache.clear();
  memberCountCache.clear();
  displayProfileInFlight.clear();
  memberCountInFlight.clear();
}

/**
 * Per-id cached + in-flight-deduped fetch: ids already cached or being
 * fetched by a concurrent caller cost no RPC; the rest go out in one
 * batched RPC. Only successful rows are cached.
 */
async function fetchCachedById<T>(
  ids: (string | null | undefined)[],
  cache: Map<string, CacheEntry<T>>,
  inFlight: Map<string, Promise<T | undefined>>,
  ttlMs: number,
  fetchMissing: (missing: string[]) => Promise<Map<string, T>>
): Promise<Map<string, T>> {
  const wanted = uniqueIds(ids);
  const result = new Map<string, T>();
  if (wanted.length === 0) return result;

  const now = Date.now();
  const missing: string[] = [];
  const waiting: Array<Promise<void>> = [];
  for (const id of wanted) {
    const hit = cache.get(id);
    if (hit && hit.expiresAt > now) {
      result.set(id, hit.value);
      continue;
    }
    const pending = inFlight.get(id);
    if (pending) {
      waiting.push(
        pending.then((value) => {
          if (value !== undefined) result.set(id, value);
        })
      );
      continue;
    }
    missing.push(id);
  }

  if (missing.length > 0) {
    const batch = fetchMissing(missing);
    for (const id of missing) {
      const perId = batch.then((rows) => {
        const value = rows.get(id);
        if (value !== undefined) {
          cache.set(id, { value, expiresAt: Date.now() + ttlMs });
        }
        return value;
      });
      inFlight.set(id, perId);
      waiting.push(
        perId.then((value) => {
          if (value !== undefined) result.set(id, value);
        })
      );
      void perId.finally(() => {
        if (inFlight.get(id) === perId) inFlight.delete(id);
      });
    }
  }

  await Promise.all(waiting);
  return result;
}

export async function fetchDisplayProfiles(
  ids: (string | null | undefined)[]
): Promise<Map<string, DisplayProfile>> {
  return fetchCachedById(
    ids,
    displayProfileCache,
    displayProfileInFlight,
    DISPLAY_PROFILE_CACHE_TTL_MS,
    async (missing) => {
      const rows = new Map<string, DisplayProfile>();
      const { data, error } = await safeRpc("get_display_profiles", { p_ids: missing });
      if (!error && data) {
        for (const row of data as DisplayProfile[]) rows.set(row.id, row);
      } else if (error) {
        logger.warn("get_display_profiles failed:", error.message);
      }
      return rows;
    }
  );
}

export async function fetchLoopMemberCounts(
  loopIds: (string | null | undefined)[]
): Promise<Map<string, number>> {
  return fetchCachedById(
    loopIds,
    memberCountCache,
    memberCountInFlight,
    MEMBER_COUNT_CACHE_TTL_MS,
    async (missing) => {
      const rows = new Map<string, number>();
      const { data, error } = await safeRpc("get_loop_member_counts", { p_loop_ids: missing });
      if (!error && data) {
        for (const row of data as { loop_id: string; member_count: number }[]) {
          rows.set(row.loop_id, row.member_count);
        }
      } else if (error) {
        logger.warn("get_loop_member_counts failed:", error.message);
      }
      return rows;
    }
  );
}

/**
 * Merges creator display fields + member counts into loop rows fetched
 * without PostgREST embeds. Rows that already carry creator/member_count
 * (cache, realtime payloads) keep them when the RPCs return nothing.
 */
export async function enrichLoopsWithDisplay<T extends { id: string; creator_id?: string | null }>(
  rows: T[]
): Promise<(T & { creator: Loop["creator"]; member_count: number })[]> {
  if (rows.length === 0) return [];
  const [profiles, counts] = await Promise.all([
    fetchDisplayProfiles(rows.map((r) => r.creator_id)),
    fetchLoopMemberCounts(rows.map((r) => r.id)),
  ]);
  return rows.map((row) => {
    const creator = row.creator_id ? profiles.get(row.creator_id) : undefined;
    const existing = row as T & { creator?: Loop["creator"]; member_count?: number };
    return {
      ...row,
      creator: creator
        ? { display_name: creator.display_name, avatar_url: creator.avatar_url, is_student_verified: creator.is_student_verified }
        : existing.creator ?? null,
      member_count: counts.get(row.id) ?? existing.member_count ?? 0,
    };
  });
}

interface RosterRpcRow {
  user_id: string;
  display_name: string | null;
  avatar_url: string | null;
  is_student_verified: boolean | null;
  reg_no: string | null;
  gender: string | null;
  bio: string | null;
  joined_at: string | null;
  /** Present only if the roster RPC carries per-ride phone consent. */
  phone_shared?: boolean | null;
}

/**
 * Roster for one ride. Creator/members get reg_no/gender/bio only from
 * 48h before departure until expiry; pre-join viewers of a live ride
 * get display fields only (sensitive fields null). Returns null on
 * hard failure so callers can keep their cached roster.
 */
export async function fetchLoopRoster(loopId: string): Promise<LoopMember[] | null> {
  const { data, error } = await safeRpc("get_loop_roster", { p_loop_id: loopId });
  if (!error && data) {
    return (data as RosterRpcRow[]).map((row) => ({
      user_id: row.user_id,
      phone_shared: row.phone_shared ?? null,
      profiles: {
        display_name: row.display_name || "Member",
        avatar_url: row.avatar_url,
        gender: row.gender,
        reg_no: row.reg_no,
        bio: row.bio,
        is_student_verified: row.is_student_verified,
      },
    }));
  }
  if (error) logger.warn("get_loop_roster failed:", error.message);
  return null;
}
