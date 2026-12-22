import type { Profile } from "@/lib/types";

/**
 * Who must complete which profile fields before creating/joining a ride
 * (FRESH4 major 10). Students (@vitapstudent.ac.in) need a display name,
 * a registration number and a gender choice ("prefer not to say" counts).
 * Faculty (@vitap.ac.in) and owner-allowlisted external accounts have no
 * student registration number, so forcing reg-no + gender on them was a
 * first-run trap: they only need a display name, and may add the rest
 * voluntarily in Profile.
 */
export const STUDENT_EMAIL_DOMAIN = "vitapstudent.ac.in";

export function emailDomain(email: string | null | undefined): string {
  if (!email || typeof email !== "string") return "";
  return email.toLowerCase().trim().split("@")[1]?.trim() || "";
}

export function isStudentEmail(email: string | null | undefined): boolean {
  return emailDomain(email) === STUDENT_EMAIL_DOMAIN;
}

/**
 * True when reg-no + gender are required (student accounts only).
 * An unknown email fails closed to the student requirement: only a
 * known non-student domain (faculty/allowlisted) is exempt.
 */
export function requiresStudentProfileFields(
  email: string | null | undefined
): boolean {
  const domain = emailDomain(email);
  return domain === "" || domain === STUDENT_EMAIL_DOMAIN;
}

export type ProfileField = "display_name" | "reg_no" | "gender";

export function missingProfileFields(
  profile: Pick<Profile, "display_name" | "reg_no" | "gender">,
  email: string | null | undefined
): ProfileField[] {
  const missing: ProfileField[] = [];
  if (!profile.display_name?.trim()) missing.push("display_name");
  if (requiresStudentProfileFields(email)) {
    if (!profile.reg_no?.trim()) missing.push("reg_no");
    if (!profile.gender) missing.push("gender");
  }
  return missing;
}

export function isProfileCompleteForRide(
  profile: Pick<Profile, "display_name" | "reg_no" | "gender">,
  email: string | null | undefined
): boolean {
  return missingProfileFields(profile, email).length === 0;
}
