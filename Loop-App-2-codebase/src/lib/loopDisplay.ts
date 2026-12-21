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

export async function fetchDisplayProfiles(
  ids: (string | null | undefined)[]
): Promise<Map<string, DisplayProfile>> {
  const wanted = uniqueIds(ids);
  const result = new Map<string, DisplayProfile>();
  if (wanted.length === 0) return result;

  const { data, error } = await safeRpc("get_display_profiles", { p_ids: wanted });
  if (!error && data) {
    for (const row of data as DisplayProfile[]) result.set(row.id, row);
    return result;
  }
  if (error) logger.warn("get_display_profiles failed:", error.message);
  return result;
}

export async function fetchLoopMemberCounts(
  loopIds: (string | null | undefined)[]
): Promise<Map<string, number>> {
  const wanted = uniqueIds(loopIds);
  const result = new Map<string, number>();
  if (wanted.length === 0) return result;

  const { data, error } = await safeRpc("get_loop_member_counts", { p_loop_ids: wanted });
  if (!error && data) {
    for (const row of data as { loop_id: string; member_count: number }[]) {
      result.set(row.loop_id, row.member_count);
    }
    return result;
  }
  if (error) logger.warn("get_loop_member_counts failed:", error.message);
  return result;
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
