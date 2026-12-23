/**
 * Phone-number honesty (FRESH5 major 8): Loop cannot verify ownership
 * of a number without paid OTP, so a number on file must at least be a
 * plausible Indian mobile, claimed by one account at a time (DB:
 * 20261139). This mirrors loop_private.normalize_indian_mobile() for
 * instant UI feedback; the DB trigger is the authority.
 */
export const PHONE_UNVERIFIED_NOTE =
  "Shared numbers are self-reported and not verified by Loop.";

const OBVIOUS_FAKES = new Set([
  "1234567890",
  "9876543210",
  "6789012345",
  "7654321098",
  "8765432109",
]);

/** Clean 10-digit Indian mobile, or null when implausible/fake. */
export function normalizeIndianMobile(input: string): string | null {
  let digits = (input || "").replace(/\D/g, "");
  if (digits.length === 14 && digits.startsWith("0091")) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (!/^[6-9][0-9]{9}$/.test(digits)) return null;
  if (/^([0-9])\1{9}$/.test(digits)) return null;
  if (OBVIOUS_FAKES.has(digits)) return null;
  return digits;
}

export function indianMobileError(input: string): string | null {
  if (!input.trim()) return null;
  return normalizeIndianMobile(input)
    ? null
    : "Enter a valid 10-digit Indian mobile number (starting with 6, 7, 8 or 9). Loop cannot verify the number is yours, so it must at least be a real-looking mobile number.";
}
