/**
 * Re-authentication gate for irreversible account deletion.
 *
 * A stolen session token alone must not be enough to delete an account.
 * Deletion requires BOTH:
 *   1. typed confirmation ("DELETE") in the request body, and
 *   2. proof of recent authentication: either the account password
 *      (verified server-side) or a sign-in within the last 10 minutes
 *      (`last_sign_in_at` is set by Supabase Auth at sign-in, not refreshed
 *      by token refresh, so a long-lived stolen session does not qualify).
 */

export const DELETE_CONFIRMATION_TEXT = "DELETE";
export const RECENT_AUTH_WINDOW_MS = 10 * 60 * 1000;

export interface DeleteRequestBody {
  confirmation: string | null;
  password: string | null;
}

export function parseDeleteBody(body: unknown): DeleteRequestBody {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { confirmation: null, password: null };
  }
  const record = body as Record<string, unknown>;
  return {
    confirmation: typeof record.confirmation === "string" ? record.confirmation : null,
    password:
      typeof record.password === "string" && record.password.length > 0
        ? record.password
        : null,
  };
}

export function hasTypedConfirmation(body: DeleteRequestBody): boolean {
  return body.confirmation === DELETE_CONFIRMATION_TEXT;
}

export function isRecentSignIn(
  lastSignInAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!lastSignInAt) return false;
  const signInMs = new Date(lastSignInAt).getTime();
  if (!Number.isFinite(signInMs)) return false;
  const age = nowMs - signInMs;
  return age >= -60_000 && age <= RECENT_AUTH_WINDOW_MS;
}
