import { supabase } from "@/lib/supabase";

/**
 * Report-a-rider and block-a-person client helpers (20261129,
 * widened by 20261130, co-rider reports + warning points 20261134;
 * 20261136: report opens at ride end or departure + 2h, and at most
 * 2 counted reports per ride, so a 5-reporter warning spans >= 3 rides).
 *
 * The DB is the authority: user_reports / user_blocks are own-only
 * under RLS, self-report/self-block are rejected by CHECK, caps are
 * enforced by guard triggers via consume_db_rate_limit, and a block
 * (either direction) separates the pair everywhere: neither can see
 * (feed/search/deep-link) or join a ride the other is in as host or
 * member, phone numbers are never revealed across the pair, the
 * other's roster/profile row is hidden, and if they are already
 * co-members both lose that ride's chat read-others/post/edit while both
 * remain in it (other members are unaffected; the ride itself stays
 * visible so either can leave). Blocks against a deleted account
 * and reports about it are carried by the hashed-email tombstone
 * and re-applied if the same email re-registers within 62 days of
 * deletion (report notes are not carried); a report also survives
 * its reporter's deletion, anonymised. These helpers only shape the
 * calls and mirror the bounds for honest, specific error messages.
 *
 * Honest copy contract: a report is queued for best-effort manual
 * review (admin queue, no SLA). Loop does not promise action, a
 * timeline, or feedback on a report, and
 * the reported person is not shown the report. Blocking is private:
 * the other person is not notified, but they may notice they can no
 * longer join rides you are in.
 */

export const REPORT_CATEGORIES = [
  { id: "harassment", label: "Harassment or abuse" },
  { id: "unsafe", label: "Unsafe behaviour" },
  { id: "no_show", label: "No-show / left us waiting" },
  { id: "spam_scam", label: "Spam or scam" },
  { id: "other", label: "Something else" },
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number]["id"];

/** Mirrors check_user_reports_note_len (20261129). */
export const REPORT_NOTE_MAX_LENGTH = 500;
/** Mirrors the guard trigger cap: reports per reporter per 24h. */
export const REPORTS_PER_DAY = 5;
/** Mirrors the guard trigger cap: new blocks per blocker per 24h. */
export const BLOCKS_PER_DAY = 20;
/** Mirrors the guard trigger cap: total people one user can block. */
export const MAX_BLOCKED_PEOPLE = 200;

export const REPORT_HONEST_COPY =
  "Reports are private — the other person won't see this. Only co-riders who actually took the ride together can report, once the ride has ended or 2 hours after departure, up to 30 days after departure, and you can undo your report. If 5 different co-riders report the same person across at least 3 different rides (at most 2 reports from any one ride count toward a warning), Loop issues them a warning and tells each reporter action was taken; the owner may then ban them. Loop also reviews reports manually — submitting one doesn't guarantee action or a reply. Deleting an account doesn't erase reports about it: if they re-register with the same email within 62 days, the report applies to the new account (without your note). If you're in immediate danger, contact local emergency services first.";

export const BLOCK_HONEST_COPY =
  "They won't be notified, and Loop gives them no way to confirm you blocked them. Neither of you will see or be able to join rides the other is in, your phone numbers won't be shared with each other, and you won't see each other's fare-board posts or get push notifications about each other. If you're already in a ride together, you both lose that ride's chat while you're both in it — leave the ride separately if you need to. If they delete their account and re-register with the same email within 62 days, this block applies to the new account too.";

export function isReportCategory(value: string): value is ReportCategory {
  return REPORT_CATEGORIES.some((c) => c.id === value);
}

/** Specific validation error, or null when the report is submittable. */
export function validateReportInput(input: {
  category: string;
  note?: string | null;
}): string | null {
  if (!isReportCategory(input.category)) return "Pick a reason for the report.";
  if ((input.note || "").trim().length > REPORT_NOTE_MAX_LENGTH) {
    return `Keep the note under ${REPORT_NOTE_MAX_LENGTH} characters.`;
  }
  return null;
}

interface TrustErrorLike {
  message?: string | null;
  code?: string | null;
}

/** Map a DB rejection to a specific message; null = use caller's fallback. */
export function mapTrustError(error: TrustErrorLike | null | undefined): string | null {
  const message = (error?.message || "").toLowerCase();
  if (!message) return null;
  if (message.includes("too many reports")) {
    return `You've sent ${REPORTS_PER_DAY} reports in the last 24 hours. Please try again later.`;
  }
  if (message.includes("already reported this person")) {
    return "You've already reported this person for this ride. You can undo that report instead.";
  }
  if (message.includes("only report a co-rider") || message.includes("actually rode with")) {
    return "You can only report a co-rider from a ride you both took.";
  }
  if (message.includes("reports close 30 days")) {
    return "Reports close 30 days after the ride departs.";
  }
  if (message.includes("after the ride departs")) {
    return "You can report a co-rider once the ride has ended, or 2 hours after departure.";
  }
  if (message.includes("too many people blocked")) {
    return `You've blocked ${BLOCKS_PER_DAY} people in the last 24 hours. Please try again later.`;
  }
  if (message.includes("block list is full")) {
    return `Your block list is full (${MAX_BLOCKED_PEOPLE} people). Unblock someone before blocking another person.`;
  }
  if (message.includes("cannot report yourself")) return "You can't report yourself.";
  if (message.includes("cannot block yourself")) return "You can't block yourself.";
  return null;
}


export async function submitUserReport(input: {
  reporterId: string;
  reportedId: string;
  category: ReportCategory;
  note?: string | null;
  loopId?: string | null;
}): Promise<{ error: string | null; reportId?: string }> {
  const invalid = validateReportInput(input);
  if (invalid) return { error: invalid };
  if (input.reporterId === input.reportedId) return { error: "You can't report yourself." };
  if (!input.loopId) {
    return { error: "You can only report a co-rider from a ride you both took." };
  }
  try {
    const { data, error } = await supabase.rpc("submit_report", {
      p_reported_id: input.reportedId,
      p_category: input.category,
      p_note: (input.note || "").trim() || null,
      p_loop_id: input.loopId,
    });
    if (error) {
      return {
        error: mapTrustError(error) || "Couldn't send the report. Please try again.",
      };
    }
    return { error: null, reportId: typeof data === "string" ? data : undefined };
  } catch {
    return { error: "Couldn't send the report. Please try again." };
  }
}

export async function undoUserReport(reportId: string): Promise<{ error: string | null }> {
  try {
    const { data, error } = await supabase.rpc("undo_report", { p_report_id: reportId });
    if (error || data !== true) {
      return { error: "Couldn't undo this report — it may already be reviewed." };
    }
    return { error: null };
  } catch {
    return { error: "Couldn't undo this report. Please try again." };
  }
}

export async function fetchMyActiveReport(
  reportedId: string,
  loopId: string | null | undefined
): Promise<string | null> {
  if (!loopId) return null;
  try {
    const { data, error } = await supabase.rpc("my_active_report", {
      p_reported_id: reportedId,
      p_loop_id: loopId,
    });
    if (error) return null;
    return typeof data === "string" ? data : null;
  } catch {
    return null;
  }
}

export interface BlockedPerson {
  user_id: string;
  display_name: string | null;
  avatar_url: string | null;
  blocked_at: string;
}

/** Own block list with names, for the unblock screen (20261133 RPC). */
export async function fetchMyBlockedPeople(): Promise<BlockedPerson[]> {
  try {
    const { data, error } = await supabase.rpc("get_my_blocked_people");
    if (error || !data) return [];
    return data as BlockedPerson[];
  } catch {
    return [];
  }
}

export interface TrustStatus {
  active_points: number;
  unacknowledged_warnings: number;
  sanctioned: boolean;
  unread_notifications: number;
}

export async function fetchMyTrustStatus(): Promise<TrustStatus | null> {
  try {
    const { data, error } = await supabase.rpc("my_trust_status");
    if (error || !data || data.length === 0) return null;
    return data[0] as TrustStatus;
  } catch {
    return null;
  }
}

export interface UserNotification {
  id: string;
  kind: string;
  loop_id: string | null;
  payload: Record<string, unknown> | null;
  read_at: string | null;
  created_at: string;
}

export async function fetchMyNotifications(limit = 20): Promise<UserNotification[]> {
  try {
    const { data, error } = await supabase
      .from("user_notifications")
      .select("id, kind, loop_id, payload, read_at, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return data as unknown as UserNotification[];
  } catch {
    return [];
  }
}

export async function markNotificationsRead(ids?: string[]): Promise<void> {
  try {
    await supabase.rpc("mark_notifications_read", { p_ids: ids ?? null });
  } catch {
    // Best-effort: unread state is cosmetic, never block the UI on it.
  }
}

export interface TrustWarning {
  id: string;
  points_at_warning: number;
  source_kinds: string[];
  created_at: string;
  acknowledged_at: string | null;
}

export async function fetchMyWarnings(): Promise<TrustWarning[]> {
  try {
    const { data, error } = await supabase
      .from("trust_warnings")
      .select("id, points_at_warning, source_kinds, created_at, acknowledged_at")
      .order("created_at", { ascending: false })
      .limit(10);
    if (error || !data) return [];
    return data as TrustWarning[];
  } catch {
    return [];
  }
}

export async function acknowledgeWarning(warningId: string): Promise<void> {
  try {
    await supabase.rpc("acknowledge_warning", { p_warning_id: warningId });
  } catch {
    // Best-effort.
  }
}

/** Ask the server to dispatch pending notification pushes (outbox). */
export async function dispatchNotificationPushes(accessToken?: string | null): Promise<void> {
  try {
    const token =
      accessToken ??
      (await supabase.auth.getSession()).data.session?.access_token;
    if (!token) return;
    accessToken = token;
    await fetch("/api/notifications/dispatch", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    // Push is best-effort; the in-app notification already exists.
  }
}

export async function blockUser(input: {
  blockerId: string;
  blockedId: string;
}): Promise<{ error: string | null }> {
  if (input.blockerId === input.blockedId) return { error: "You can't block yourself." };
  try {
    const { error } = await supabase.from("user_blocks").insert({
      blocker_id: input.blockerId,
      blocked_id: input.blockedId,
    });
    // Already blocked (PK conflict) is the desired end state.
    if (error && error.code !== "23505") {
      return { error: mapTrustError(error) || "Couldn't block this person. Please try again." };
    }
    return { error: null };
  } catch {
    return { error: "Couldn't block this person. Please try again." };
  }
}

export async function unblockUser(input: {
  blockerId: string;
  blockedId: string;
}): Promise<{ error: string | null }> {
  try {
    const { error } = await supabase
      .from("user_blocks")
      .delete()
      .match({ blocker_id: input.blockerId, blocked_id: input.blockedId });
    if (error) return { error: "Couldn't unblock this person. Please try again." };
    return { error: null };
  } catch {
    return { error: "Couldn't unblock this person. Please try again." };
  }
}

/**
 * Ids the caller has blocked (own rows only under RLS). Best-effort:
 * on any failure returns [] — the DB policy still hides rides
 * containing a blocked person from feed/search, this list only
 * drives UI state and filtering of already-cached rides.
 */
export async function fetchMyBlockedIds(blockerId: string): Promise<string[]> {
  try {
    const { data, error } = await supabase
      .from("user_blocks")
      .select("blocked_id")
      .eq("blocker_id", blockerId);
    if (error || !data) return [];
    return data
      .map((row) => row.blocked_id)
      .filter((id) => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}
