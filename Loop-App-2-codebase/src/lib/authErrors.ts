/**
 * Distinct login failure messages (FRESH4 major 10). Supabase Auth
 * distinguishes unconfirmed email, banned user and wrong credentials;
 * collapsing all of them into "incorrect email or password" sent
 * unconfirmed/banned users in circles. Unknown failures must not claim
 * the password was wrong either.
 */
export interface AuthErrorLike {
  message?: string | null;
  code?: string | null;
  status?: number | null;
  name?: string | null;
}

export type LoginErrorKind =
  | "email_not_confirmed"
  | "user_banned"
  | "invalid_credentials"
  | "rate_limited"
  | "network"
  | "unknown";

export function classifyLoginError(error: AuthErrorLike | null | undefined): LoginErrorKind {
  const code = (error?.code || "").toLowerCase();
  const message = (error?.message || "").toLowerCase();

  if (code === "email_not_confirmed" || message.includes("email not confirmed")) {
    return "email_not_confirmed";
  }
  if (code === "user_banned" || message.includes("user is banned") || message.includes("banned")) {
    return "user_banned";
  }
  if (
    code === "over_request_rate_limit" ||
    code === "over_email_send_rate_limit" ||
    error?.status === 429 ||
    message.includes("rate limit")
  ) {
    return "rate_limited";
  }
  if (
    code === "invalid_credentials" ||
    message.includes("invalid login credentials") ||
    message.includes("invalid credentials")
  ) {
    return "invalid_credentials";
  }
  if (
    error?.name === "AuthRetryableFetchError" ||
    message.includes("failed to fetch") ||
    message.includes("network")
  ) {
    return "network";
  }
  return "unknown";
}

export function loginErrorMessage(error: AuthErrorLike | null | undefined): string {
  switch (classifyLoginError(error)) {
    case "email_not_confirmed":
      return "Your email isn't verified yet. Enter the verification code we sent you, or resend it below.";
    case "user_banned":
      return "This account is banned and can't sign in. If you think this is a mistake, contact the Loop owner.";
    case "rate_limited":
      return "Rate limit exceeded. Please wait a moment before trying again.";
    case "invalid_credentials":
      return "Incorrect email or password. Please try again or switch to Sign Up.";
    case "network":
      return "Couldn't reach Loop — check your connection and try again. Your password wasn't checked.";
    default:
      return "Couldn't sign you in just now. Please try again in a moment.";
  }
}
