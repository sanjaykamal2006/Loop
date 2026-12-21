"use client";

import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import type { Loop, LoopMember } from "@/lib/types";

/**
 * Display-field data layer for feed / roster / profile rendering.
 *
 * Round 4 (20261119): direct PostgREST reads no longer expose live-ride
 * rosters or host profile rows to non-members. The app reads display
 * fields through SECURITY DEFINER RPCs instead:
 *   - get_display_profiles(ids)   host name/avatar for feed & deep links
 *   - get_loop_member_counts(ids) seat counts without roster access
 *   - get_loop_roster(loop_id)    full fields for creator/members,
 *                                 display-only rows for pre-join viewers
 *
 * Each helper falls back to the pre-20261119 table query when the RPC is
 * missing/erroring, so the app works both before the migration is applied
 * (old policies still serve the embeds) and after (RPC path; the fallback
 * then simply returns whatever RLS still allows — self/co-member rows).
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
  if (error) logger.warn("get_display_profiles failed, falling back to profiles read:", error.message);

  try {
    const { data: rows } = await supabase
      .from("profiles")
      .select("id, display_name, avatar_url, is_student_verified")
      .in("id", wanted);
    for (const row of rows || []) result.set(row.id, row as DisplayProfile);
  } catch (err) {
    logger.warn("display profiles fallback failed:", err);
  }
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
  if (error) logger.warn("get_loop_member_counts failed, falling back to roster read:", error.message);

  try {
    const { data: rows } = await supabase
      .from("loop_members")
      .select("loop_id")
      .in("loop_id", wanted);
    for (const row of rows || []) {
      result.set(row.loop_id, (result.get(row.loop_id) || 0) + 1);
    }
  } catch (err) {
    logger.warn("member counts fallback failed:", err);
  }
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
        ? { display_name: creator.display_name, avatar_url: creator.avatar_url }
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
 * Roster for one ride. Creator/members get reg_no/gender/bio; pre-join
 * viewers of a live ride get display fields only (sensitive fields null).
 * Returns null on hard failure so callers can keep their cached roster.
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
  if (error) logger.warn("get_loop_roster failed, falling back to roster embed:", error.message);

  try {
    const { data: rows, error: fallbackError } = await supabase
      .from("loop_members")
      .select("user_id, profiles:user_id (display_name, avatar_url, gender, reg_no, bio, is_student_verified)")
      .eq("loop_id", loopId);
    if (fallbackError || !rows) return null;
    return rows as unknown as LoopMember[];
  } catch (err) {
    logger.warn("roster fallback failed:", err);
    return null;
  }
}
