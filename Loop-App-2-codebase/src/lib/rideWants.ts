"use client";

import { logger } from "@/lib/logger";
import { supabase } from "@/lib/supabase";
import {
  ADVANCE_LIMIT_MESSAGE,
  RIDE_WANT_NOTE_MAX_LENGTH,
  isDateBeyondAdvanceLimit,
  validateRideWantDestination,
} from "@/lib/dbBounds";

export interface RideWantRow {
  destination_key: string;
  depart_date: string;
  intent_count: number;
  has_mine: boolean;
  first_depart_time: string | null;
  is_creator?: boolean;
  /** Board RPC note (earliest non-null note in the group), when present. */
  note?: string | null;
}

export interface PostRideWantParams {
  destination: string;
  departDate: string; // ISO date 'YYYY-MM-DD'
  note?: string | null;
  departTime?: string | null; // 'HH:MM' (optional)
}

export interface RideWantResult {
  data: RideWantRow[] | null;
  error: { message: string } | null;
}

export interface PostRideWantResult {
  count: number;
  error: { message: string } | null;
}

export interface QuickDayOption {
  label: string;
  dateStr: string;
}

/**
 * Friendly message used whenever the caller's auth session is dead or cannot
 * be recovered. The UI funnels this state into "log in again" instead of
 * surfacing the raw Postgres raise ("Authentication required").
 */
export const AUTH_REQUIRED_MESSAGE = "Your session expired — please log in again.";

const AUTH_ERROR_PATTERN =
  /authentication required|permission denied for function (get_ride_intent_board|post_ride_intent)|invalid jwt|jwt expired/i;

/** True when the server rejected the call because the JWT didn't identify a user. */
export function isAuthError(message: string | null | undefined): boolean {
  return Boolean(message && AUTH_ERROR_PATTERN.test(message));
}

type RpcLike<T> = () => PromiseLike<{ data: T | null; error: { message: string } | null }>;

/**
 * Guards every board call. The app UI can outlive the auth session (a PWA
 * restored from cache while Supabase dropped the token), which used to surface
 * as a raw "Authentication required" toast. Now: verify the live session
 * before spending a request; on an auth-flavoured reply force one token
 * refresh and retry once; if that fails, sign out locally so the user lands
 * on the login screen instead of an endless raw-error loop.
 */
async function withAuthRetry<T>(invoke: RpcLike<T>): Promise<{ data: T | null; error: { message: string } | null }> {
  let session: unknown = null;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    session = sessionData?.session ?? null;
  } catch {
    // Reading the cached session itself failed (storage trouble): treat the
    // caller as unauthenticated rather than crashing the UI.
  }
  if (!session) {
    try {
      await supabase.auth.signOut();
    } catch {
      // session is already gone; clearing state is best-effort
    }
    return { data: null, error: { message: AUTH_REQUIRED_MESSAGE } };
  }

  let result = await invoke();
  if (result.error && isAuthError(result.error.message)) {
    const refreshed = await supabase.auth.refreshSession().catch(() => null);
    if (refreshed?.data?.session) {
      result = await invoke();
    } else {
      try {
        await supabase.auth.signOut();
      } catch {
        // ignore — signOut is best-effort here
      }
      return { data: null, error: { message: AUTH_REQUIRED_MESSAGE } };
    }
  }
  return result;
}

/**
 * Generates quick calendar date chips: Today, Tomorrow, and This Sunday.
 */
export function getQuickDayOptions(referenceDate: Date = new Date()): QuickDayOption[] {
  const pad = (n: number) => String(n).padStart(2, "0");
  const formatDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  // Today
  const today = new Date(referenceDate);
  const todayStr = formatDate(today);

  // Tomorrow
  const tomorrow = new Date(referenceDate);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = formatDate(tomorrow);

  // This Sunday
  const dayOfWeek = referenceDate.getDay(); // 0 is Sunday, 1 is Monday ...
  const daysUntilSunday = dayOfWeek === 0 ? 7 : 7 - dayOfWeek;
  const sunday = new Date(referenceDate);
  sunday.setDate(sunday.getDate() + daysUntilSunday);
  const sundayStr = formatDate(sunday);

  return [
    { label: "Today", dateStr: todayStr },
    { label: "Tomorrow", dateStr: tomorrowStr },
    { label: "This Sunday", dateStr: sundayStr },
  ];
}

/**
 * Fetches the active "Ride Wanted" aggregation board.
 * Invariant: Returns aggregate counts only; no user identities.
 */
export async function fetchRideWants(): Promise<RideWantResult> {
  const { data, error } = await withAuthRetry(() => supabase.rpc("get_ride_intent_board"));

  if (error) {
    logger.error("fetchRideWants error:", error);
    return { data: null, error: { message: error.message } };
  }

  return {
    data: (data as RideWantRow[]) ?? [],
    error: null,
  };
}

/**
 * Removes the caller's own want for a destination and date (misclick undo).
 * Goes through the guarded `undo_ride_intent` RPC: the server refuses a
 * group creator's removal once others joined the same destination+date
 * group (20261120, matching the disabled Delete button in the UI), so a
 * matched plan cannot silently vanish; joiners can always undo their own
 * spot and a solo creator can always delete. That refusal comes back as
 * an honest error message for the UI to surface. Returns ok=true when
 * the delete went through (0 or 1 rows).
 */
export async function removeRideWant(
  params: PostRideWantParams
): Promise<{ ok: boolean; error: { message: string } | null }> {
  const dest = params.destination?.trim().toLowerCase() ?? "";
  if (!dest) {
    return { ok: false, error: { message: "Destination is required" } };
  }

  const date = params.departDate?.trim() ?? "";
  if (!date) {
    return { ok: false, error: { message: "Date is required" } };
  }

  const { data, error } = await withAuthRetry<number>(() =>
    supabase.rpc("undo_ride_intent", {
      p_destination_key: dest,
      p_depart_date: date,
    })
  );

  if (error) {
    logger.error("removeRideWant error:", error);
    return { ok: false, error: { message: error.message } };
  }

  // Deleted rows: 0 means there was nothing to remove — still a clean undo.
  return { ok: typeof data === "number" ? data >= 0 : true, error: null };
}

/**
 * Signals ride demand for a destination and date.
 * Resolves user server-side and deduplicates automatically.
 */
export async function postRideWant(params: PostRideWantParams): Promise<PostRideWantResult> {
  const dest = params.destination?.trim() ?? "";
  // Mirror the DB destination_key bounds (length / digits / "@") so the
  // user gets the specific reason instead of a constraint failure.
  const destError = validateRideWantDestination(dest);
  if (destError) {
    return { count: 0, error: { message: destError } };
  }

  const date = params.departDate?.trim() ?? "";
  if (!date) {
    return { count: 0, error: { message: "Date is required" } };
  }
  if (isDateBeyondAdvanceLimit(date)) {
    return { count: 0, error: { message: ADVANCE_LIMIT_MESSAGE } };
  }
  if (params.note && params.note.trim().length > RIDE_WANT_NOTE_MAX_LENGTH) {
    return {
      count: 0,
      error: { message: `Note is too long — keep it under ${RIDE_WANT_NOTE_MAX_LENGTH} characters.` },
    };
  }

  const { data, error } = await withAuthRetry(() =>
    supabase.rpc("post_ride_intent", {
      p_destination_key: dest,
      p_depart_date: date,
      p_note: params.note ? params.note.trim() : null,
      p_depart_time: params.departTime ? params.departTime.trim() : null,
    })
  );

  if (error) {
    logger.error("postRideWant error:", error);
    return { count: 0, error: { message: error.message } };
  }

  return {
    count: typeof data === "number" ? data : 0,
    error: null,
  };
}
