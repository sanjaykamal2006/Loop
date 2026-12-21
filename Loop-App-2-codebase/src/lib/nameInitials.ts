/**
 * Avatar initials that match the displayed name: first letter of the
 * first word plus first letter of the last word ("Sanjay Kamal" -> "SK").
 * A single-word name yields one letter ("Sanjay" -> "S"), never the
 * first two letters of one word ("SA"), which reads as a different name.
 */
export function getNameInitials(name: string | null | undefined): string {
  const words = (name ?? "")
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+/u, ""))
    .filter(Boolean);
  if (words.length === 0) return "U";
  const first = Array.from(words[0])[0]?.toUpperCase() ?? "U";
  if (words.length === 1) return first;
  const last = Array.from(words[words.length - 1])[0]?.toUpperCase() ?? "";
  return `${first}${last}`;
}

/** Group a 10-digit Indian mobile as "98765 43210" for display. */
export function formatGroupedPhone(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  const ten =
    digits.length === 12 && digits.startsWith("91")
      ? digits.slice(2)
      : digits.length === 11 && digits.startsWith("0")
        ? digits.slice(1)
        : digits;
  if (ten.length === 10) return `${ten.slice(0, 5)} ${ten.slice(5)}`;
  return ten;
}
