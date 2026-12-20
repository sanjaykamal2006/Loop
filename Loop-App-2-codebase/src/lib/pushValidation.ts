/**
 * Shared Web Push validation (client + server).
 *
 * Push endpoints are URLs the server will POST to, so they are an SSRF
 * surface: only real browser push services are allowed, mirroring the
 * `check_push_endpoint_allowlist` DB constraint (20261114 migration).
 */

const ALLOWED_PUSH_HOSTS = new Set([
  "fcm.googleapis.com", // Chrome / Android (FCM)
  "updates.push.services.mozilla.com", // Firefox (autopush)
  "web.push.apple.com", // Safari / iOS
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  ".notify.windows.com", // Edge / Windows (WNS)
  ".wns.windows.com",
];

export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;
export const MAX_PUSH_RECIPIENTS = 50;
export const MAX_PUSH_TITLE_LENGTH = 100;
export const MAX_PUSH_BODY_LENGTH = 500;
export const MAX_PUSH_TAG_LENGTH = 64;
export const MAX_PUSH_URL_LENGTH = 512;

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 2048) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (ALLOWED_PUSH_HOSTS.has(host)) return true;
  return ALLOWED_PUSH_HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length
  );
}

/**
 * Click-through URLs must stay inside the app: a relative path only.
 * Absolute/protocol-relative/backslash URLs are phishing vectors when they
 * arrive as a push notification, so they are rejected outright.
 */
export function isSafePushUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0 || url.length > MAX_PUSH_URL_LENGTH) {
    return false;
  }
  if (!url.startsWith("/") || url.startsWith("//") || url.includes("\\")) {
    return false;
  }
  // No control characters / whitespace smuggling.
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
  try {
    const parsed = new URL(url, "https://loop.invalid");
    return parsed.origin === "https://loop.invalid";
  } catch {
    return false;
  }
}

export interface ValidatedPushPayload {
  userIds: string[];
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export type PushPayloadValidation =
  | { ok: true; value: ValidatedPushPayload }
  | { ok: false; error: string };

export function validatePushSendPayload(input: unknown): PushPayloadValidation {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Invalid payload: JSON object required." };
  }
  const { userIds, title, body, url, tag } = input as Record<string, unknown>;

  if (!Array.isArray(userIds) || userIds.length === 0) {
    return { ok: false, error: "Invalid payload: userIds (non-empty array) is required." };
  }
  if (userIds.length > MAX_PUSH_RECIPIENTS) {
    return {
      ok: false,
      error: `Invalid payload: at most ${MAX_PUSH_RECIPIENTS} recipients per request.`,
    };
  }
  if (
    !userIds.every(
      (id) => typeof id === "string" && id.trim().length > 0 && id.length <= 128
    )
  ) {
    return { ok: false, error: "Invalid payload: every userId must be a non-empty string." };
  }
  if (typeof title !== "string" || title.trim().length === 0 || title.length > MAX_PUSH_TITLE_LENGTH) {
    return {
      ok: false,
      error: `Invalid payload: title is required (max ${MAX_PUSH_TITLE_LENGTH} characters).`,
    };
  }
  if (typeof body !== "string" || body.trim().length === 0 || body.length > MAX_PUSH_BODY_LENGTH) {
    return {
      ok: false,
      error: `Invalid payload: body is required (max ${MAX_PUSH_BODY_LENGTH} characters).`,
    };
  }
  if (url !== undefined && !isSafePushUrl(url)) {
    return {
      ok: false,
      error: "Invalid payload: url must be a relative in-app path (e.g. \"/\").",
    };
  }
  if (tag !== undefined && (typeof tag !== "string" || tag.length > MAX_PUSH_TAG_LENGTH)) {
    return {
      ok: false,
      error: `Invalid payload: tag must be a string (max ${MAX_PUSH_TAG_LENGTH} characters).`,
    };
  }

  return {
    ok: true,
    value: {
      userIds: [...new Set(userIds as string[])],
      title,
      body,
      url: typeof url === "string" ? url : "/",
      tag: typeof tag === "string" ? tag : undefined,
    },
  };
}
