// Leaked-password check via HaveIBeenPwned Pwned Passwords (k-anonymity):
// only the first 5 chars of the SHA-1 hash leave the device, never the
// password. Supabase's built-in version is Pro-plan only; Loop is on the
// free plan, so the app checks at signup / password reset instead.
// Fail-open: if HIBP is unreachable, do not block signup.
export async function isLeakedPassword(
  password: string,
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  try {
    const digest = await crypto.subtle.digest(
      "SHA-1",
      new TextEncoder().encode(password)
    );
    const hash = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);
    const res = await fetchFn(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "Add-Padding": "true" },
    });
    if (!res.ok) return false;
    const body = await res.text();
    return body
      .split("\n")
      .some((line) => line.split(":")[0].trim().toUpperCase() === suffix);
  } catch {
    return false;
  }
}

export const LEAKED_PASSWORD_MESSAGE =
  "That password has appeared in a known data leak. Please choose a different one.";
