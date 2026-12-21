/**
 * Display name / bio must not broadcast a phone number or email
 * (tomorrow round, decision 4). Mirrors the DB detector
 * broadcast_text_has_pii + check_profiles_name_bio_no_pii (20261133):
 * a run of 10+ digits (separators allowed) or an email address.
 * Client validation gives a specific message; the DB CHECK is the
 * authority for direct-API writes.
 */
const PHONE_LIKE_RE = /(\+?\d[\s\-().]*){10,}/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

export function textHasPhoneOrEmail(text: string | null | undefined): boolean {
  if (!text) return false;
  return PHONE_LIKE_RE.test(text) || EMAIL_RE.test(text);
}

export const PROFILE_PII_MESSAGE =
  "Display name and bio can't contain a phone number or email address — co-riders get your number only through phone sharing.";

export function validateProfileNameBio(input: {
  displayName?: string | null;
  bio?: string | null;
}): string | null {
  if (textHasPhoneOrEmail(input.displayName) || textHasPhoneOrEmail(input.bio)) {
    return PROFILE_PII_MESSAGE;
  }
  return null;
}
