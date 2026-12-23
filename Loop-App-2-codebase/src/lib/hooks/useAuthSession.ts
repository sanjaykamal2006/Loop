"use client";

import { logger } from "@/lib/logger";

import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/lib/supabase";
import type { Session } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import type { Profile, ThemeClasses, AppTheme } from "@/lib/types";
import { preloadAvatars } from "@/lib/imageOptimization";
import { parseStudentEmail } from "@/lib/studentParser";
import { toast } from "@/components/ui/NativeToast";
import { clearUserStorage } from "@/lib/storage";
import { clearAvatarImageCaches } from "@/lib/avatarUrl";
import { modalBackdropClass } from "@/lib/modalBackdrop";
import { unsubscribeFromPushNotifications } from "@/lib/notifications";
import { validateProfileNameBio } from "@/lib/profilePii";
import { indianMobileError, normalizeIndianMobile } from "@/lib/phoneNumber";


// Sensitive fields never persist in localStorage (CodeQL clear-text storage):
// phone/gender/reg-no live only in memory after fetch.
function cacheableProfile(profile: Profile): Profile {
  const { phone_number: _p, gender: _g, reg_no: _r, ...rest } = profile as Profile & Record<string, unknown>;
  return rest as Profile;
}

interface UseAuthSessionOptions {
  session: Session;
}

export function useAuthSession({ session }: UseAuthSessionOptions) {
  // Profile state
  const [profile, setProfile] = useState<Profile>(() => {
    if (typeof window !== "undefined") {
      try {
        const cached = localStorage.getItem(`loop_profile_${session.user.id}`);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed.avatar_url) preloadAvatars([parsed.avatar_url]);
          return cacheableProfile(parsed);
        }
      } catch (err) { logger.error("src/lib/hooks/useAuthSession.ts: swallowed non-fatal error", err); }
    }
    return { display_name: "", theme: "dark" };
  });

  const [isProfileLoaded, setIsProfileLoaded] = useState(false);
  // True when the profile fetch failed (after a retry) rather than the
  // profile being genuinely incomplete. The complete-profile gate must
  // not loop on this: gates check this flag and offer a retry instead
  // of demanding reg-no/gender for a profile that may already have them.
  const [profileLoadFailed, setProfileLoadFailed] = useState(false);
  const profileRef = useRef(profile);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // Theme calculations
  const isPaper = profile.theme === "paper";
  const isDark = profile.theme === "dark";
  const activeTheme: AppTheme = profile.theme || "dark";

  const theme: ThemeClasses = {
    isDark,
    isPaper,
    activeTheme,
    bg: isPaper ? "bg-[#F8F5EE]" : isDark ? "bg-[#000000]" : "bg-[#F2EFE9]",
    text: isPaper ? "text-[#2A2420]" : isDark ? "text-white" : "text-[#1C1917]",
    border: isPaper ? "border-[#8E887F]/40" : isDark ? "border-[#27272A]" : "border-[#DFD9CE]",
    cardBg: isPaper ? "bg-[#FBF6E9]" : isDark ? "bg-[#121212]" : "bg-[#FAF8F5]",
    mutedText: isPaper ? "text-[#6B6660]" : isDark ? "text-[#A1A1AA]" : "text-[#57534E]",
    // One accent everywhere (themeTokens.ts): yellow fill + black
    // text; accent-as-text is yellow on dark, dark amber #8A5A00
    // (>=5.1:1) on light/paper where yellow would vanish.
    accentText: isDark ? "text-[#FFC554]" : "text-[#8A5A00]",
    accentBg: "bg-[#FFC554]",
    accentBgSubtle: isPaper ? "bg-[#FFC554]/25" : "bg-[#FFC554]/15",
    accentBorder: isPaper ? "border-[#2A2420]" : isDark ? "border-[#FFC554]" : "border-[#8A5A00]",
    accentBorderSubtle: isPaper ? "border-[#8E887F]/50" : isDark ? "border-[#FFC554]/30" : "border-[#8A5A00]/30",
    primaryBtn: isPaper
      ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
      : isDark
      ? "bg-[#FFC554] text-black"
      : "bg-[#FFC554] text-black",
    accentColor: "#FFC554",
    modalBackdrop: modalBackdropClass(isDark, isPaper),
  };

  const [themeTransition, setThemeTransition] = useState<{ active: boolean; nextTheme: "dark" | "light" | "paper" } | null>(null);

  // Synchronize mobile notification/status bar theme-color & html/body class
  useEffect(() => {
    if (typeof document === "undefined") return;
    const targetColor = isPaper ? "#F8F5EE" : isDark ? "#000000" : "#ffffff";
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "theme-color");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", targetColor);

    document.documentElement.classList.remove("theme-dark", "theme-light", "theme-paper");
    document.body.classList.remove("theme-dark", "theme-light", "theme-paper");
    document.documentElement.classList.add(`theme-${activeTheme}`);
    document.body.classList.add(`theme-${activeTheme}`);
  }, [activeTheme, isDark, isPaper]);

  // Fetch profile (one automatic retry; failure is reported via
  // profileLoadFailed instead of masquerading as an incomplete profile)
  const fetchProfile = useCallback(async (): Promise<void> => {
    const attemptFetch = async (attempt: number): Promise<void> => {
    try {
    const [profRes, contactRes] = await Promise.all([
      supabase
        .from("profiles")
        .select("display_name, theme, gender, reg_no, avatar_url, bio, is_student_verified")
        .eq("id", session.user.id)
        .single(),
      supabase
        .from("profile_contacts")
        .select("phone_number")
        .eq("user_id", session.user.id)
        .maybeSingle(),
    ]);

    const { data, error } = profRes;
    const userPhone = contactRes.data?.phone_number || "";

    if (error && error.code === "PGRST116") {
      const parsed = parseStudentEmail(session.user.email || "");
      const defaultName = parsed.displayName || session.user.email?.split("@")[0] || "User";
      const defaultRegNo = parsed.regNo || "";
      const isStudent = parsed.isStudentDomain;

      await supabase.from("profiles").upsert({
        id: session.user.id,
        display_name: defaultName,
        reg_no: defaultRegNo,
        theme: "dark",
        updated_at: new Date().toISOString(),
      });
      const newProf: Profile = {
        display_name: defaultName,
        theme: "dark",
        gender: undefined,
        reg_no: defaultRegNo,
        avatar_url: undefined,
        bio: "",
        phone_number: "",
        is_student_verified: isStudent,
      };
      setProfile(newProf);
      try {
        localStorage.setItem(`loop_profile_${session.user.id}`, JSON.stringify(cacheableProfile(newProf)));
      } catch (err) { logger.error("src/lib/hooks/useAuthSession.ts: swallowed non-fatal error", err); }
      setProfileLoadFailed(false);
      setIsProfileLoaded(true);
      return;
    }

    if (error) {
      // A failed fetch is not an incomplete profile: retry once, then
      // flag it so gates offer a retry instead of looping the
      // complete-profile modal over a profile that may be complete.
      logger.warn("Profile fetch failed:", error);
      if (attempt < 1) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return attemptFetch(attempt + 1);
      }
      setProfileLoadFailed(true);
      setIsProfileLoaded(true);
      return;
    }

    if (!error && data) {
      let name = data.display_name;
      let regNo = data.reg_no || "";
      let isStudent = data.is_student_verified;

      // If user signed up with college email but reg_no or clean name isn't set yet, auto-populate it
      if ((!regNo || !name || name.includes("@")) && session.user.email) {
        const parsed = parseStudentEmail(session.user.email);
        if (!regNo && parsed.regNo) regNo = parsed.regNo;
        if ((!name || name.includes("@")) && parsed.displayName) name = parsed.displayName;
        if (isStudent === undefined || isStudent === null) isStudent = parsed.isStudentDomain;

        supabase
          .from("profiles")
          .update({
            display_name: name,
            reg_no: regNo,
            updated_at: new Date().toISOString(),
          })
          .eq("id", session.user.id)
          .then();
      }

      const newProf: Profile = {
        display_name: name || session.user.email?.split("@")[0] || "User",
        theme: (data.theme as "dark" | "light") || "dark",
        gender: data.gender,
        reg_no: regNo,
        avatar_url: data.avatar_url,
        bio: data.bio || "",
        phone_number: userPhone,
        is_student_verified: Boolean(isStudent),
      };
      setProfile(newProf);
      if (newProf.avatar_url) {
        preloadAvatars([newProf.avatar_url]);
      }
      try {
        localStorage.setItem(`loop_profile_${session.user.id}`, JSON.stringify(cacheableProfile(newProf)));
      } catch (err) { logger.error("src/lib/hooks/useAuthSession.ts: swallowed non-fatal error", err); }
      setProfileLoadFailed(false);
    }
    setIsProfileLoaded(true);
    } catch (err) {
      logger.warn("Profile fetch threw:", err);
      if (attempt < 1) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return attemptFetch(attempt + 1);
      }
      setProfileLoadFailed(true);
      setIsProfileLoaded(true);
    }
    };
    return attemptFetch(0);
  }, [session.user.id, session.user.email]);

  // Update profile
  const updateProfile = useCallback(
    async (updates: Partial<Profile>): Promise<boolean> => {
      const piiError = validateProfileNameBio({
        displayName: updates.display_name,
        bio: updates.bio,
      });
      if (piiError) {
        toast.error(piiError);
        return false;
      }
      if (typeof updates.phone_number === "string" && updates.phone_number.trim()) {
        const phoneError = indianMobileError(updates.phone_number);
        if (phoneError) {
          toast.error(phoneError);
          return false;
        }
      }
      // Optimistically update local state & cache instantly.
      // A blank phone string means "field left blank on save", never
      // "delete my number" (FRESH4 major 10): keep the stored number.
      // Explicit removal is phone_number: null.
      const prevProfile = profileRef.current;
      const nextProfile = { ...prevProfile, ...updates };
      if (typeof updates.phone_number === "string" && !updates.phone_number.trim()) {
        nextProfile.phone_number = prevProfile.phone_number;
      }
      setProfile(nextProfile);
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(`loop_profile_${session.user.id}`, JSON.stringify(cacheableProfile(nextProfile)));
        } catch (err) { logger.error("src/lib/hooks/useAuthSession.ts: swallowed non-fatal error", err); }
      }

      const phone_number = updates.phone_number;
      const profileUpdates: Partial<Database["public"]["Tables"]["profiles"]["Insert"]> = {};
      if (updates.display_name !== undefined) profileUpdates.display_name = updates.display_name;
      if (updates.theme !== undefined) profileUpdates.theme = updates.theme;
      if (updates.gender !== undefined) profileUpdates.gender = updates.gender;
      if (updates.reg_no !== undefined) profileUpdates.reg_no = updates.reg_no;
      if (updates.avatar_url !== undefined) profileUpdates.avatar_url = updates.avatar_url;
      if (updates.bio !== undefined) profileUpdates.bio = updates.bio;
      // is_student_verified is server-computed from the college email
      // domain (20261133); the client never sends it.

      const promises: PromiseLike<{ error?: unknown }>[] = [];

      if (Object.keys(profileUpdates).length > 0) {
        promises.push(
          supabase
            .from("profiles")
            .upsert({ id: session.user.id, ...profileUpdates, updated_at: new Date().toISOString() }, { onConflict: "id" })
        );
      }

      if (phone_number !== undefined) {
        const cleanPhone = normalizeIndianMobile(phone_number || "") ?? "";
        if (cleanPhone) {
          promises.push(
            supabase
              .from("profile_contacts")
              .upsert(
                { user_id: session.user.id, phone_number: cleanPhone, updated_at: new Date().toISOString() },
                { onConflict: "user_id" }
              )
          );
        } else if (phone_number === null) {
          // Only an explicit null removes the stored number; a blank
          // string on save leaves it untouched (see above).
          promises.push(
            supabase.from("profile_contacts").delete().eq("user_id", session.user.id)
          );
        }
      }

      const results = await Promise.all(promises);
      const dbError = (results as { error?: unknown }[]).find((r) => r?.error)?.error;

      if (dbError) {
        // Revert on error
        setProfile(prevProfile);
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem(`loop_profile_${session.user.id}`, JSON.stringify(cacheableProfile(prevProfile)));
          } catch (err) { logger.error("src/lib/hooks/useAuthSession.ts: swallowed non-fatal error", err); }
        }
        const dbMessage = (dbError as { message?: string })?.message || "";
        toast.error(
          /profiles_reg_no_lower_key/i.test(dbMessage)
            ? "That registration number is already claimed by another account."
            : /registration numbers cannot be modified/i.test(dbMessage)
              ? "Registration numbers can't be changed once set."
              : /check_profiles_name_bio_no_pii/i.test(dbMessage)
                ? "Display name and bio can't contain a phone number or email address."
                : /recently used by another Loop account|profile_contacts_phone_unique/i.test(dbMessage)
                  ? "That number was recently used by another Loop account, so it cannot be claimed here yet. Use your own number."
                  : /too many different phone numbers/i.test(dbMessage)
                    ? "Too many different phone numbers on this account in the last 30 days. Keep your current number or try again later."
                    : /valid 10-digit Indian mobile|check_profile_contacts/i.test(dbMessage)
                      ? "Enter a valid 10-digit Indian mobile number (starting with 6, 7, 8 or 9)."
                      : "Failed to update profile. Please try again."
        );
        return false;
      } else {
        if (
          updates.display_name !== undefined ||
          updates.reg_no !== undefined ||
          updates.bio !== undefined ||
          updates.phone_number !== undefined
        ) {
          toast.success("Profile updated!");
        }
        return true;
      }
    },
    [session.user.id]
  );

  const toggleTheme = useCallback(() => {
    const current = profileRef.current.theme;
    const nextTheme: AppTheme = current === "dark" ? "light" : current === "light" ? "paper" : "dark";
    updateProfile({ theme: nextTheme });
  }, [updateProfile]);

  const setTheme = useCallback((nextTheme: AppTheme) => {
    updateProfile({ theme: nextTheme });
  }, [updateProfile]);

  const handleSignOut = useCallback(async () => {
    // Unsubscribe this device from push for the signing-out account first
    // (needs the live session to delete the subscription row), so a shared
    // device does not keep receiving the previous user's notifications.
    try {
      await unsubscribeFromPushNotifications(session.user.id);
    } catch (err) {
      logger.error("Push unsubscribe on sign-out failed (continuing):", err);
    }
    // Remove every app-owned cache (profile, messages, members, emergency
    // contacts, legacy offline session, …) so a shared device cannot leak the
    // signed-out user's data to the next account that logs in.
    clearUserStorage();
    // Photos are privacy-scoped: drop SW image caches too (C2).
    await clearAvatarImageCaches();
    await supabase.auth.signOut({ scope: "global" });
    // Force reload as fallback — some desktop browsers don't fire the auth state change
    window.location.reload();
  }, [session.user.id]);

  return {
    profile,
    profileRef,
    isProfileLoaded,
    profileLoadFailed,
    fetchProfile,
    updateProfile,
    theme,
    themeTransition,
    setThemeTransition,
    toggleTheme,
    setTheme,
    handleSignOut,
  };
}
