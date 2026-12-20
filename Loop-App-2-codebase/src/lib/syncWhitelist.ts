import { createClient } from "@supabase/supabase-js";
import { EXTERNAL_EMAIL_WHITELIST } from "./authConfig";
import { logger } from "./logger";
import type { Database } from "@/lib/database.types";

export interface WhitelistSyncResult {
  success: boolean;
  syncedEmails: string[];
  revokedEmails?: string[];
  error?: string;
}

const SYNC_DESCRIPTION = "Synced from authConfig.ts";

/**
 * Syncs the EXTERNAL_EMAIL_WHITELIST env list into the
 * public.allowed_external_emails table in Supabase.
 * Uses service role to bypass RLS: idempotent upsert, then REVOCATION —
 * rows previously synced from env (description marker) that are no longer
 * in the list are deleted, so removing an address from the env actually
 * removes its access. Rows added any other way (e.g. the seeded founder
 * row, manual ops entries) are never touched. An empty env list is a
 * no-op (guards against revoking everyone on a misconfigured deploy).
 */
export async function syncWhitelistToDatabase(): Promise<WhitelistSyncResult> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    return {
      success: false,
      syncedEmails: [],
      error: "Missing SUPABASE_SERVICE_ROLE_KEY or NEXT_PUBLIC_SUPABASE_URL environment variables.",
    };
  }

  const validEmails = EXTERNAL_EMAIL_WHITELIST
    .map((e) => e.toLowerCase().trim())
    .filter((e) => e.length > 0 && e.includes("@"));

  if (validEmails.length === 0) {
    return {
      success: true,
      syncedEmails: [],
    };
  }

  try {
    const adminClient = createClient<Database>(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const rows = validEmails.map((email) => ({
      email,
      description: SYNC_DESCRIPTION,
    }));

    const { error } = await adminClient
      .from("allowed_external_emails")
      .upsert(rows, { onConflict: "email" });

    if (error) {
      logger.error("syncWhitelistToDatabase error:", error.message);
      return {
        success: false,
        syncedEmails: [],
        error: error.message,
      };
    }

    // Revoke previously-synced rows that fell out of the env list.
    const { data: revoked, error: revokeError } = await adminClient
      .from("allowed_external_emails")
      .delete()
      .eq("description", SYNC_DESCRIPTION)
      .not("email", "in", `(${validEmails.map((e) => `"${e}"`).join(",")})`)
      .select("email");

    if (revokeError) {
      logger.error("syncWhitelistToDatabase revocation error:", revokeError.message);
      return {
        success: false,
        syncedEmails: validEmails,
        error: revokeError.message,
      };
    }

    return {
      success: true,
      syncedEmails: validEmails,
      revokedEmails: (revoked ?? []).map((r) => r.email),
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
