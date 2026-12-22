"use client";

import React from "react";
import { useLoop } from "@/lib/LoopContext";
import { MapPin, Plus, MessageSquare, User } from "lucide-react";
import { triggerHaptic } from "@/lib/haptics";
import { HandDrawnMapPin, HandDrawnPlus } from "@/components/ui/HandDrawnIcons";
import type { View } from "@/lib/types";
import { supabase } from "@/lib/supabase";
import { isProfileCompleteForRide } from "@/lib/profileCompleteness";
import { startVisibilityPolling } from "@/lib/polling";
import { toast } from "@/components/ui/NativeToast";

/**
 * Waitlist-offer badge re-check cadence (chat-only realtime). One
 * small query every 25s + 0–5s jitter while visible, so a held seat
 * badges within 30s worst case (push is the instant path; the offer
 * is held 15 minutes). Paused while hidden and on the chat /
 * ride-details screens where the badge is not rendered — returning
 * to a tabbed screen re-checks immediately (effect deps below).
 */
export const WAITLIST_BADGE_POLL_MS = 25_000;
export const WAITLIST_BADGE_POLL_JITTER_MS = 5_000;

/**
 * Which tab reads as active for each screen. Detail screens highlight
 * the tab they were reached from: trusted drivers / past loops
 * from Profile. Chat and ride-details hide the
 * nav entirely (see below).
 */
export function activeTabForView(view: View): View {
  switch (view) {
    case "trusted-vehicles":
    case "past-loops":
      return "profile";
    case "chat":
      return "chat-list";
    case "ride-details":
      return "home";
    default:
      return view;
  }
}

export default function BottomNav() {
  const { view, setView, theme, profile, session, profileLoadFailed, fetchProfile, setShowGenderSelect, setPendingAction, unreadLoopIds } = useLoop();
  const { isDark, isPaper } = theme;

  // Live waitlist-offer badge on Home: a 15-minute held seat must be
  // visible from every tab, not only in the Home banner (FRESH4 major 3).
  const [waitlistOfferCount, setWaitlistOfferCount] = React.useState(0);
  const userId = session?.user?.id;
  React.useEffect(() => {
    if (!userId) return;
    // Badge is not rendered on these screens; ride-details polls its
    // own waitlist status, and leaving chat re-runs this effect.
    if (view === "chat" || view === "ride-details") return;
    let cancelled = false;
    const check = async () => {
      try {
        const { data, error } = await supabase
          .from("ride_waitlist")
          .select("id")
          .eq("user_id", userId)
          .eq("status", "offered")
          .gt("offer_expires_at", new Date().toISOString());
        if (!cancelled && !error && data) setWaitlistOfferCount(data.length);
      } catch {
        // Badge is cosmetic; the banner/push remain the reliable paths.
      }
    };
    const stopPolling = startVisibilityPolling(() => check(), {
      intervalMs: WAITLIST_BADGE_POLL_MS,
      jitterMs: WAITLIST_BADGE_POLL_JITTER_MS,
      runImmediately: true,
    });
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [userId, view]);

  if (view === "chat" || view === "ride-details") return null;

  const handleNavClick = (v: View) => {
    if (v === view) return; // already here; don't stack history entries
    triggerHaptic(14);
    if (v === "create") {
      if (profileLoadFailed) {
        // Fetch failure is not an incomplete profile: retry the fetch
        // instead of looping the complete-profile modal.
        toast.error("Couldn't load your profile. Retrying — try Create again in a moment.");
        void fetchProfile?.();
        return;
      }
      if (!isProfileCompleteForRide(profile, session?.user?.email)) {
        setPendingAction({ type: "create" });
        setShowGenderSelect(true);
        return;
      }
    }
    setView(v);
  };

  const items: {
    v: View;
    icon: (isActive: boolean) => React.ReactNode;
    label: string;
  }[] = [
    {
      v: "home",
      label: "Home",
      icon: (isActive) =>
        isPaper ? (
          <HandDrawnMapPin
            size={22}
            color={isActive ? "#2A2420" : "#8E887F"}
          />
        ) : (
          <MapPin
            size={22}
            strokeWidth={isActive ? 2.6 : 1.9}
            className={`transition-colors duration-200 ${
              isActive
                ? isDark ? "text-[#FFC554]" : "text-[#8A5A00]"
                : isDark ? "text-zinc-400" : "text-zinc-600"
            }`}
          />
        ),
    },
    {
      v: "create",
      label: "Create",
      icon: (isActive) =>
        isPaper ? (
          <HandDrawnPlus
            size={23}
            color={isActive ? "#2A2420" : "#8E887F"}
          />
        ) : (
          <Plus
            size={23}
            strokeWidth={isActive ? 3 : 2.1}
            className={`transition-colors duration-200 ${
              isActive
                ? isDark ? "text-[#FFC554]" : "text-[#8A5A00]"
                : isDark ? "text-zinc-400" : "text-zinc-600"
            }`}
          />
        ),
    },
    {
      v: "chat-list",
      label: "Chat",
      icon: (isActive) => (
        <MessageSquare
          size={21}
          strokeWidth={isActive ? 2.6 : 1.9}
          className={`transition-colors duration-200 ${
            isActive
              ? isDark ? "text-[#FFC554]" : "text-[#8A5A00]"
              : isDark ? "text-zinc-400" : "text-zinc-600"
          }`}
        />
      ),
    },
    {
      v: "profile",
      label: "Profile",
      icon: (isActive) => (
        <User
          size={22}
          strokeWidth={isActive ? 2.6 : 1.9}
          className={`transition-colors duration-200 ${
            isActive
              ? isDark ? "text-[#FFC554]" : "text-[#8A5A00]"
              : isDark ? "text-zinc-400" : "text-zinc-600"
          }`}
        />
      ),
    },
  ];

  return (
    <nav
      aria-label="Main Navigation"
      className={`absolute bottom-0 left-0 right-0 z-30 pt-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] px-4 backdrop-blur-2xl transition-colors duration-300 ${
        isPaper
          ? "bg-[#FAF8F5]/95 border-t-2 border-[#2A2420] shadow-[0_-4px_16px_rgba(42,36,32,0.08)]"
          : isDark
          ? "bg-black/90 shadow-[0_-8px_30px_rgba(0,0,0,0.7)]"
          : "bg-white/90 shadow-[0_-8px_30px_rgba(0,0,0,0.06)]"
      }`}
    >
      <div className="flex items-center justify-around w-full mx-auto">
        {items.map(({ v, icon, label }) => {
          const isActive = activeTabForView(view) === v;

          return (
            <button
              key={v}
              onClick={() => handleNavClick(v)}
              aria-label={
                v === "chat-list" && unreadLoopIds && unreadLoopIds.length > 0
                  ? `${label} tab, unread messages in ${unreadLoopIds.length} ${unreadLoopIds.length === 1 ? "ride" : "rides"}`
                  : v === "home" && waitlistOfferCount > 0
                    ? `${label} tab, ${waitlistOfferCount} waitlist seat ${waitlistOfferCount === 1 ? "offer" : "offers"} waiting to claim`
                    : `${label} tab`
              }
              aria-current={isActive ? "page" : undefined}
              className="flex flex-col items-center justify-center flex-1 py-0.5 relative select-none cursor-pointer group active:scale-[0.91] transition-transform duration-100"
            >
              {/* Icon Container with refined micro-settle physics & active pill backdrop */}
              <div
                key={`${v}-${isActive}`}
                className={`relative px-3.5 py-1 rounded-2xl flex items-center justify-center transition-all duration-300 ${
                  isActive
                    ? isPaper
                      ? "bg-[#FFC554]/40 border border-[#2A2420] shadow-[1px_1px_0px_#2A2420] animate-tab-settle"
                      : isDark
                      ? "bg-[#FFC554]/15 shadow-[0_0_12px_rgba(255,197,84,0.15)] animate-tab-settle"
                      : "bg-[#FFC554]/10 shadow-[0_0_12px_rgba(255,197,84,0.1)] animate-tab-settle"
                    : isPaper
                    ? "hover:bg-black/5"
                    : "group-hover:bg-white/5"
                }`}
              >
                {icon(isActive)}

                {/* Unread Chat Radar Badge */}
                {v === "chat-list" && unreadLoopIds && unreadLoopIds.length > 0 && (
                  <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
                    <span
                      className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                        isPaper ? "bg-[#FFC554]" : isDark ? "bg-[#FFC554]" : "bg-[#FFC554]"
                      }`}
                    />
                    <span
                      className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                        isPaper
                          ? "bg-[#FFC554] border border-[#2A2420]"
                          : isDark
                          ? "bg-[#FFC554] border border-black shadow-[0_0_6px_#FFC554]"
                          : "bg-[#FFC554] border border-[#8A5A00]"
                      }`}
                    />
                  </span>
                )}

                {/* Waitlist seat-offer badge (held seat, 15-minute claim) */}
                {v === "home" && waitlistOfferCount > 0 && (
                  <span
                    aria-hidden="true"
                    data-testid="waitlist-offer-badge"
                    className={`absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center text-[10px] font-black ${
                      isPaper
                        ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420]"
                        : isDark
                          ? "bg-[#FFC554] text-black border border-black"
                          : "bg-[#FFC554] text-black border border-[#8A5A00]"
                    }`}
                  >
                    {waitlistOfferCount}
                  </span>
                )}
              </div>

              {/* Title Case Label */}
              <span
                className={`text-[11px] sm:text-xs leading-none tracking-tight mt-1 transition-colors duration-200 ${
                  isActive
                    ? isPaper
                      ? "text-[#2A2420] font-black"
                      : isDark
                      ? "text-white font-black"
                      : "text-zinc-950 font-black"
                    : isPaper
                    ? "text-[#6B6660] font-medium"
                    : isDark
                    ? "text-zinc-400 font-medium"
                    : "text-zinc-600 font-medium"
                }`}
              >
                {label}
              </span>

              {/* Active indicator pill, in its own reserved slot below
                  the label (never overlapping the label text). */}
              <span
                aria-hidden="true"
                data-active-indicator={isActive ? "true" : undefined}
                className={`h-1 w-4 rounded-full mt-1.5 transition-opacity duration-300 ${
                  isActive
                    ? isPaper
                      ? "bg-[#FFC554] opacity-100 shadow-[0_0_4px_#FFC554]"
                      : isDark
                      ? "bg-[#FFC554] opacity-100 shadow-[0_0_6px_#FFC554]"
                      : "bg-[#FFC554] opacity-100 shadow-[0_0_6px_rgba(255,197,84,0.5)]"
                    : "bg-transparent opacity-0"
                }`}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}
