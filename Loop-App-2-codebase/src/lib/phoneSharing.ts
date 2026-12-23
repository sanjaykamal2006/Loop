"use client";

/**
 * Per-ride phone-number consent (round 5 decision).
 *
 * Contract with the database worker's migration:
 *   - `loop_members.phone_shared` boolean, default false — consent is
 *     per ride, never global, and off until the member turns it on.
 *   - The DB enforces reveal: `get_loop_contacts` returns a member's
 *     number only when BOTH the viewer and that member have
 *     `phone_shared = true` for this ride, the viewer has a number of
 *     their own on file, it is within 2 hours before departure
 *     (through the ride window), and the cohort consent is pairwise —
 *     a viewer who joined inside/after the window only sees owners who
 *     (re)consented after they joined (20261138, A2).
 * The client therefore never decides who may see a number: it shows a
 * number only when the DB returned one, and shows an honest placeholder
 * otherwise. This module only reads/writes the caller's OWN
 * loop_members row and derives placeholder copy.
 */

import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";

/** Numbers become visible at most this long before departure. */
export const PHONE_REVEAL_WINDOW_MS = 2 * 60 * 60 * 1000;

/** Shown before the reveal window, and to members who have not shared. */
export const PHONE_PLACEHOLDER =
  "Numbers appear 2h before departure for members who share";

/** Shown inside the window to a sharer when a co-member has no number to show. */
export const PHONE_NOT_SHARED_PLACEHOLDER =
  "This member hasn't shared a number for this ride";

export function isWithinPhoneRevealWindow(
  departureTime: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!departureTime) return false;
  const departureMs = new Date(departureTime).getTime();
  if (!Number.isFinite(departureMs)) return false;
  return nowMs >= departureMs - PHONE_REVEAL_WINDOW_MS;
}

/**
 * Placeholder copy for a co-member whose number the DB did not return,
 * or null when a number is present (show the number, no placeholder).
 * Before the 2h window — or when the viewer has not shared — the reason
 * is the consent/window rule; inside the window for a sharing viewer,
 * the other member simply has not shared (or has no number on file).
 */
export function phonePlaceholderText(args: {
  phone: string | null | undefined;
  departureTime: string | null | undefined;
  viewerShared: boolean | null | undefined;
  nowMs?: number;
}): string | null {
  if (args.phone) return null;
  if (!args.viewerShared) return PHONE_PLACEHOLDER;
  if (!isWithinPhoneRevealWindow(args.departureTime, args.nowMs)) {
    return PHONE_PLACEHOLDER;
  }
  return PHONE_NOT_SHARED_PLACEHOLDER;
}

export interface PhoneSharingResult {
  /** The value the DB confirmed, or null when it could not be read/written. */
  shared: boolean | null;
  error: string | null;
}

/** Read the caller's own consent flag for one ride. Never throws. */
export async function fetchOwnPhoneShared(
  loopId: string,
  userId: string
): Promise<PhoneSharingResult> {
  try {
    const { data, error } = await supabase
      .from("loop_members")
      .select("phone_shared")
      .eq("loop_id", loopId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      logger.warn("fetchOwnPhoneShared failed:", error.message);
      return { shared: null, error: "Couldn't load your sharing setting." };
    }
    if (!data) {
      // No member row (e.g. host auto-enrolment missed): consent has
      // never been given, so off is the truth. Turning it on goes
      // through set_loop_phone_sharing, which repairs a missing host
      // row and rejects non-members.
      return { shared: false, error: null };
    }
    return { shared: data.phone_shared === true, error: null };
  } catch (err) {
    logger.warn("fetchOwnPhoneShared threw:", err);
    return { shared: null, error: "Couldn't load your sharing setting." };
  }
}

/**
 * Write the caller's own consent flag for one ride, via the
 * set_loop_phone_sharing RPC (direct own-row update only as a
 * pre-migration fallback). The DB-confirmed return value is the only
 * proof of success. Callers must not flip their UI until this resolves
 * with `error: null` — no optimistic lie.
 */
export async function setOwnPhoneShared(
  loopId: string,
  userId: string,
  shared: boolean
): Promise<PhoneSharingResult> {
  try {
    // App contract (20261121): set_loop_phone_sharing writes only the
    // caller's own row, repairs a missing host row, and raises for
    // non-members. Its boolean return is the confirmed value.
    const { data, error } = await supabase.rpc("set_loop_phone_sharing", {
      p_loop_id: loopId,
      p_shared: shared,
    });
    if (!error) {
      return { shared: data === true, error: null };
    }
    if (/add your phone number/i.test(error.message)) {
      return {
        shared: null,
        error: "Add your phone number in Profile first — sharing needs your own number too.",
      };
    }
    if (/not a member/i.test(error.message)) {
      return {
        shared: null,
        error: "Couldn't update your sharing setting — you're not listed as a member of this ride.",
      };
    }
    // Pre-migration database (RPC not deployed yet): fall through to the
    // direct own-row update, which the same migration's members_update
    // policy allows. Any other RPC error is surfaced, not masked.
    if (!/set_loop_phone_sharing|does not exist|not found|schema cache/i.test(error.message)) {
      logger.warn("set_loop_phone_sharing failed:", error.message);
      return { shared: null, error: "Couldn't update your sharing setting. Please try again." };
    }
    logger.warn("set_loop_phone_sharing unavailable, trying direct update:", error.message);
  } catch (err) {
    logger.warn("set_loop_phone_sharing threw, trying direct update:", err);
  }

  try {
    const { data, error } = await supabase
      .from("loop_members")
      .update({ phone_shared: shared })
      .eq("loop_id", loopId)
      .eq("user_id", userId)
      .select("phone_shared");
    if (error) {
      logger.warn("setOwnPhoneShared direct update failed:", error.message);
      return { shared: null, error: "Couldn't update your sharing setting. Please try again." };
    }
    if (!data || data.length === 0) {
      return {
        shared: null,
        error: "Couldn't update your sharing setting — you're not listed as a member of this ride.",
      };
    }
    return { shared: data[0].phone_shared === true, error: null };
  } catch (err) {
    logger.warn("setOwnPhoneShared direct update threw:", err);
    return { shared: null, error: "Couldn't update your sharing setting. Please try again." };
  }
}
