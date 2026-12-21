"use client";

import { logger } from "@/lib/logger";
import { supabase } from "@/lib/supabase";
import type { Database } from "@/lib/database.types";
import type { Message } from "@/lib/types";
import { fetchDisplayProfiles } from "@/lib/loopDisplay";

type InsertedMessageRow = Database["public"]["Tables"]["messages"]["Row"];

/**
 * The one client-side INSERT path into public.messages.
 *
 * User texts and location shares (useChatRoom) and system announcements
 * (EditLoopModal host updates, ReturnTripModal notices) all funnel through
 * here, so the DB-side fair-use caps and the messages RLS policies behave
 * identically for every writer. The server-side account-deletion notice in
 * src/app/api/account/delete/route.ts keeps its own service-role insert —
 * different trust context, deliberately not shared.
 */

/**
 * Shared select list for message reads. No profiles embed: direct
 * profile reads are self-only (20261133), so an embed returns null for
 * other senders. Names/avatars/tick come from get_display_profiles via
 * enrichMessageProfiles.
 */
export const MESSAGE_SELECT_COLUMNS =
  "id, loop_id, user_id, content, created_at, edited_at, reactions";

/** Attach display name/avatar/college-email tick to message rows. */
export async function enrichMessageProfiles(messages: Message[]): Promise<Message[]> {
  const missing = messages.filter((m) => m.user_id && !m.profiles?.display_name);
  if (missing.length === 0) return messages;
  const profiles = await fetchDisplayProfiles(missing.map((m) => m.user_id));
  return messages.map((m) => {
    if (!m.user_id || m.profiles?.display_name) return m;
    const p = profiles.get(m.user_id);
    return {
      ...m,
      profiles: {
        display_name: p?.display_name || "Member",
        avatar_url: p?.avatar_url ?? null,
        is_student_verified: p?.is_student_verified ?? null,
      },
    };
  });
}

/** PostgREST error shape kept minimal on purpose (only `.message` is consumed). */
export interface InsertMessageError {
  message: string;
}

export async function insertChatMessage(opts: {
  loopId: string;
  /** `user_id` is nullable only for server-side system rows; client callers always send a user. */
  userId: string | null;
  content: string;
}): Promise<{ data: InsertedMessageRow | null; error: InsertMessageError | null }> {
  const { data, error } = await supabase
    .from("messages")
    .insert({ loop_id: opts.loopId, user_id: opts.userId, content: opts.content })
    .select("id, loop_id, user_id, content, created_at, reactions")
    .single();

  if (error && data === null) {
    // Supabase returns `error` with `data: null`; normalize to the shared shape.
    return { data: null, error: { message: error.message } };
  }
  return { data: (data as unknown as InsertedMessageRow | null), error: null };
}

/**
 * Announcement writer for system messages posted outside the chat room
 * (host updates, return-trip announcements). Never throws and never fails
 * the surrounding ride action, but returns whether the announcement
 * actually landed so the caller can tell the user instead of silently
 * swallowing it. Callers follow a landed announcement with
 * notifyRideUpdatePush (clientPushNotify) so members are pushed, not
 * only told in chat; the server verifies this message before pushing.
 */
export async function postChatAnnouncement(
  loopId: string,
  userId: string,
  content: string
): Promise<boolean> {
  const { error } = await insertChatMessage({ loopId, userId, content });
  if (error) {
    logger.warn(`chat announcement could not be posted: ${error.message}`);
    return false;
  }
  return true;
}
