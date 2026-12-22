import { createClient } from "@supabase/supabase-js";
import {
  ALLOWED_INSTITUTIONAL_DOMAINS,
  EXTERNAL_EMAIL_WHITELIST,
} from "./authConfig";
import { logger } from "./logger";
import type { Database } from "@/lib/database.types";

export interface WhitelistSyncResult {
  success: boolean;
  syncedEmails: string[];
  revokedEmails?: string[];
  /** Auth users banned this run because their external email is no longer allowed. */
  bannedEmails?: string[];
  /** Auth users unbanned this run because their email is allowed again. */
  unbannedEmails?: string[];
  error?: string;
}

export interface WhitelistSyncOptions {
  /**
   * Explicitly allow an empty env list to revoke every previously
   * env-synced row. Without this (or the
   * EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE=true env flag), an empty
   * list with synced rows still present fails the sync instead of
   * silently revoking everyone on a misconfigured deploy — and instead
   * of the old silent no-op that revoked nobody.
   */
  allowEmptyRevoke?: boolean;
}

const SYNC_DESCRIPTION = "Synced from authConfig.ts";
const BAN_DURATION = "876000h"; // ~100 years; lifted by unban on re-allow.

function isInstitutionalEmail(email: string): boolean {
  const domain = email.split("@")[1] ?? "";
  return (ALLOWED_INSTITUTIONAL_DOMAINS as readonly string[]).includes(domain);
}

/**
 * Syncs the EXTERNAL_EMAIL_WHITELIST env list into the
 * public.allowed_external_emails table and makes revocation actually
 * cut existing accounts (REPORT_FRESH2 M11):
 *
 * 1. Upsert env rows, then delete previously env-synced rows that fell
 *    out of the list. Manual/seeded rows (any other description, e.g.
 *    the founder row) are never touched by this step.
 * 2. Empty env list: if synced rows exist and neither the option nor
 *    EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE=true is set, the sync
 *    FAILS (surfacing in the cleanup run) and revokes/bans nobody.
 *    With the flag, empty means revoke all synced rows.
 * 3. Ban reconciliation over auth.users: every existing account whose
 *    email is external (not a VIT-AP domain) and not in
 *    allowed_external_emails after step 1 is banned via the Auth admin
 *    API, so it can no longer sign in or refresh — this covers env
 *    removals AND manual-row deletions (on the next sync/cleanup), and
 *    retries automatically if an earlier ban call failed. Accounts
 *    whose email is allowed again and currently banned are unbanned.
 *    Institutional-domain accounts are never banned/unbanned here
 *    for whitelist reasons.
 * 4. Moderation sanctions (20261134) outrank the whitelist: a user
 *    with an active user_sanctions ban is Auth-banned here even when
 *    their email is allowed or institutional, and is NEVER unbanned
 *    by this sync while the sanction is active. The Auth ban duration
 *    matches the sanction expiry (never a blanket ~100 years for a
 *    timed sanction), an over-long Auth ban from an earlier sync is
 *    shortened to the expiry, and once the sanction is lifted or
 *    expired this sync unbans the account — institutional included,
 *    since the sanction was the only reason it was ever banned here.
 *    An institutional account with no sanction history is never
 *    touched (a manual dashboard ban stays manual).
 *
 * Limits, stated plainly: a ban does not invalidate an already-issued
 * access token (it stays usable until expiry, ~1h); the app session
 * check signs a revoked external account out on load, but a direct API
 * caller holding a live token keeps RLS access until it expires. For
 * sanctioned users the DB freeze trigger blocks participation writes
 * immediately, token or not.
 */
export async function syncWhitelistToDatabase(
  options: WhitelistSyncOptions = {}
): Promise<WhitelistSyncResult> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    return {
      success: false,
      syncedEmails: [],
      error: "Missing SUPABASE_SERVICE_ROLE_KEY or NEXT_PUBLIC_SUPABASE_URL environment variables.",
    };
  }

  const validEmails = [
    ...new Set(
      EXTERNAL_EMAIL_WHITELIST.map((e) => e.toLowerCase().trim()).filter(
        (e) => e.length > 0 && e.includes("@")
      )
    ),
  ];
  const allowEmptyRevoke =
    options.allowEmptyRevoke === true ||
    process.env.EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE === "true";

  try {
    const adminClient = createClient<Database>(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    if (validEmails.length === 0 && !allowEmptyRevoke) {
      // Guard against an accidental env wipe — but fail loudly when
      // there is something to revoke, never silently keep access.
      const { data: syncedRows, error: syncedError } = await adminClient
        .from("allowed_external_emails")
        .select("email")
        .eq("description", SYNC_DESCRIPTION);
      if (syncedError) {
        logger.error("syncWhitelistToDatabase synced-row check error:", syncedError.message);
        return { success: false, syncedEmails: [], error: syncedError.message };
      }
      if ((syncedRows ?? []).length > 0) {
        const error =
          "EXTERNAL_EMAIL_WHITELIST is empty but env-synced whitelist rows exist; refusing to revoke or keep them silently. Set EXTERNAL_EMAIL_WHITELIST_ALLOW_EMPTY_REVOKE=true to revoke all synced rows, or restore the list.";
        logger.error("syncWhitelistToDatabase:", error);
        return { success: false, syncedEmails: [], error };
      }
      // Nothing synced and nothing to sync: fall through so manual-row
      // removals still get ban reconciliation below.
    }

    if (validEmails.length > 0) {
      const rows = validEmails.map((email) => ({
        email,
        description: SYNC_DESCRIPTION,
      }));
      const { error } = await adminClient
        .from("allowed_external_emails")
        .upsert(rows, { onConflict: "email" });
      if (error) {
        logger.error("syncWhitelistToDatabase error:", error.message);
        return { success: false, syncedEmails: [], error: error.message };
      }
    }

    // Revoke previously-synced rows that fell out of the env list
    // (all of them when the list is empty and empty-revoke is allowed).
    let revokeQuery = adminClient
      .from("allowed_external_emails")
      .delete()
      .eq("description", SYNC_DESCRIPTION);
    if (validEmails.length > 0) {
      revokeQuery = revokeQuery.not(
        "email",
        "in",
        `(${validEmails.map((e) => `"${e}"`).join(",")})`
      );
    }
    const { data: revoked, error: revokeError } = await revokeQuery.select("email");
    if (revokeError) {
      logger.error("syncWhitelistToDatabase revocation error:", revokeError.message);
      return {
        success: false,
        syncedEmails: validEmails,
        error: revokeError.message,
      };
    }
    const revokedEmails = (revoked ?? []).map((r) => r.email);

    // Ban reconciliation. Read the full allowed set first; if that
    // read fails, ban nobody and fail the run.
    const { data: allowedRows, error: allowedError } = await adminClient
      .from("allowed_external_emails")
      .select("email");
    if (allowedError) {
      logger.error("syncWhitelistToDatabase allowed-list read error:", allowedError.message);
      return {
        success: false,
        syncedEmails: validEmails,
        revokedEmails,
        error: allowedError.message,
      };
    }
    const allowed = new Set(
      (allowedRows ?? []).map((r) => r.email.toLowerCase().trim())
    );
    // Env-listed addresses are allowed even if the upsert raced a
    // manual delete; the next sync re-adds the row.
    for (const email of validEmails) allowed.add(email);

    // Moderation sanctions: never unban actively-sanctioned users, and
    // ban them in Auth even if allowed/institutional. Lifted/expired
    // sanctions are read too, so their Auth ban can be lifted here —
    // institutional accounts have no other unban path (FRESH4 major 8:
    // a timed sanction used to become a permanent Auth ban). If this
    // read fails, ban/unban nobody and fail the run (unbanning a
    // sanctioned user by mistake is the failure mode that matters).
    const { data: sanctionRows, error: sanctionError } = await adminClient
      .from("user_sanctions")
      .select("user_id, expires_at, lifted_at")
      .eq("kind", "ban");
    if (sanctionError) {
      logger.error("syncWhitelistToDatabase sanction read error:", sanctionError.message);
      return {
        success: false,
        syncedEmails: validEmails,
        revokedEmails,
        error: sanctionError.message,
      };
    }
    const nowMs = Date.now();
    // user_id -> sanction expiry epoch ms, or null for a permanent ban.
    const activeSanctions = new Map<string, number | null>();
    const formerlySanctionedIds = new Set<string>();
    for (const row of sanctionRows ?? []) {
      const expiresMs = row.expires_at
        ? new Date(row.expires_at).getTime()
        : null;
      const active = !row.lifted_at && (expiresMs === null || expiresMs > nowMs);
      if (!active) {
        formerlySanctionedIds.add(row.user_id);
        continue;
      }
      const existing = activeSanctions.get(row.user_id);
      if (existing === undefined) {
        activeSanctions.set(row.user_id, expiresMs);
      } else if (existing !== null && expiresMs === null) {
        activeSanctions.set(row.user_id, null); // permanent wins
      } else if (existing !== null && expiresMs !== null) {
        activeSanctions.set(row.user_id, Math.max(existing, expiresMs));
      }
    }
    for (const userId of activeSanctions.keys()) {
      formerlySanctionedIds.delete(userId);
    }

    const bannedEmails: string[] = [];
    const unbannedEmails: string[] = [];
    const banErrors: string[] = [];
    const perPage = 1000;
    for (let page = 1; page <= 50; page++) {
      const { data, error: listError } =
        await adminClient.auth.admin.listUsers({ page, perPage });
      if (listError) {
        banErrors.push(listError.message);
        break;
      }
      const users = data?.users ?? [];
      for (const user of users) {
        const email = (user.email ?? "").toLowerCase().trim();
        if (!email.includes("@")) continue;
        const bannedUntilMs = user.banned_until
          ? new Date(user.banned_until as string).getTime()
          : null;
        const isBanned = bannedUntilMs !== null && bannedUntilMs > Date.now();
        if (activeSanctions.has(user.id)) {
          const expiresMs = activeSanctions.get(user.id) ?? null;
          // Timed sanction: ban only until its expiry. Also shorten an
          // over-long Auth ban left by an earlier blanket-duration sync
          // (1h slack so a matching ban is not rewritten every run).
          const needsBan =
            !isBanned ||
            (expiresMs !== null &&
              bannedUntilMs !== null &&
              bannedUntilMs > expiresMs + 3600000);
          if (needsBan) {
            const banDuration =
              expiresMs === null
                ? BAN_DURATION
                : `${Math.max(1, Math.ceil((expiresMs - Date.now()) / 3600000))}h`;
            const { error } = await adminClient.auth.admin.updateUserById(user.id, {
              ban_duration: banDuration,
            });
            if (error) banErrors.push(`${email}: ${error.message}`);
            else bannedEmails.push(email);
          }
          continue;
        }
        if (isInstitutionalEmail(email)) {
          // Institutional accounts are never whitelist-banned, so an
          // Auth ban on one with only lifted/expired sanctions is the
          // sanction's leftover: lift it. No sanction history = leave
          // any manual ban alone.
          if (isBanned && formerlySanctionedIds.has(user.id)) {
            const { error } = await adminClient.auth.admin.updateUserById(user.id, {
              ban_duration: "none",
            });
            if (error) banErrors.push(`${email}: ${error.message}`);
            else unbannedEmails.push(email);
          }
          continue;
        }
        if (!allowed.has(email) && !isBanned) {
          const { error } = await adminClient.auth.admin.updateUserById(user.id, {
            ban_duration: BAN_DURATION,
          });
          if (error) banErrors.push(`${email}: ${error.message}`);
          else bannedEmails.push(email);
        } else if (allowed.has(email) && isBanned) {
          const { error } = await adminClient.auth.admin.updateUserById(user.id, {
            ban_duration: "none",
          });
          if (error) banErrors.push(`${email}: ${error.message}`);
          else unbannedEmails.push(email);
        }
      }
      if (users.length < perPage) break;
      if (page === 50) {
        banErrors.push("auth user list exceeded 50000; ban reconciliation incomplete");
      }
    }

    if (banErrors.length > 0) {
      const error = `Whitelist rows synced but ban reconciliation failed: ${banErrors.join("; ")}`;
      logger.error("syncWhitelistToDatabase:", error);
      return {
        success: false,
        syncedEmails: validEmails,
        revokedEmails,
        bannedEmails,
        unbannedEmails,
        error,
      };
    }

    return {
      success: true,
      syncedEmails: validEmails,
      revokedEmails,
      bannedEmails,
      unbannedEmails,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("syncWhitelistToDatabase exception:", message);
    return {
      success: false,
      syncedEmails: [],
      error: message || "Unknown error during whitelist sync",
    };
  }
}
