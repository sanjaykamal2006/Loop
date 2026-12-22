import { supabase } from "@/lib/supabase";

/**
 * Waiting list for full rides (20261135). The DB is the authority:
 * full-only, at most 5 active waits per student, first eligible person
 * gets a reserved seat for 15 minutes when one opens.
 */
export interface WaitlistStatus {
  my_status: "waiting" | "offered" | null;
  my_position: number | null;
  offer_expires_at: string | null;
  queue_count: number | null;
  is_full: boolean;
}

export const WAITLIST_COPY =
  "This ride is full. Join the waiting list and if a seat opens, the first person waiting gets 15 minutes to claim it — the seat is held for them. You can wait on up to 5 rides.";

/** Whole seconds left on an offer; 0 once expired/unparseable. */
export function offerSecondsLeft(
  offerExpiresAt: string | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!offerExpiresAt) return 0;
  const expires = new Date(offerExpiresAt).getTime();
  if (!Number.isFinite(expires)) return 0;
  return Math.max(0, Math.ceil((expires - nowMs) / 1000));
}

/** "14:32" style countdown for a live offer; "expired" at zero. */
export function formatOfferCountdown(
  offerExpiresAt: string | null | undefined,
  nowMs: number = Date.now()
): string {
  const seconds = offerSecondsLeft(offerExpiresAt, nowMs);
  if (seconds <= 0) return "expired";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function mapWaitlistError(message: string | undefined): string {
  const m = (message || "").toLowerCase();
  if (m.includes("still has a free seat")) return "This ride still has a free seat — join it directly.";
  if (m.includes("already waiting on 5")) return "You're already waiting on 5 rides. Leave one waiting list first.";
  if (m.includes("waiting list is full")) return "This ride's waiting list is full (20 people).";
  if (m.includes("offer has expired")) return "Your 15-minute seat offer has expired.";
  if (m.includes("cannot join the waiting list")) return "You can't join the waiting list for this ride.";
  if (m.includes("suspended")) return "Your account is suspended by Loop moderation.";
  return "Something went wrong with the waiting list. Please try again.";
}

export async function fetchWaitlistStatus(loopId: string): Promise<WaitlistStatus | null> {
  try {
    const { data, error } = await supabase.rpc("get_waitlist_status", { p_loop_id: loopId });
    if (error || !data || data.length === 0) return null;
    return data[0] as WaitlistStatus;
  } catch {
    return null;
  }
}

export async function joinWaitlist(loopId: string): Promise<{ error: string | null }> {
  try {
    const { error } = await supabase.rpc("join_waitlist", { p_loop_id: loopId });
    return { error: error ? mapWaitlistError(error.message) : null };
  } catch {
    return { error: mapWaitlistError(undefined) };
  }
}

export async function leaveWaitlist(loopId: string): Promise<{ error: string | null }> {
  try {
    const { error } = await supabase.rpc("leave_waitlist", { p_loop_id: loopId });
    return { error: error ? mapWaitlistError(error.message) : null };
  } catch {
    return { error: mapWaitlistError(undefined) };
  }
}

export async function claimWaitlistSeat(loopId: string): Promise<{ error: string | null }> {
  try {
    const { error } = await supabase.rpc("claim_waitlist_seat", { p_loop_id: loopId });
    return { error: error ? mapWaitlistError(error.message) : null };
  } catch {
    return { error: mapWaitlistError(undefined) };
  }
}
