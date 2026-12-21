"use client";

import React from "react";
import { useLoop } from "@/lib/LoopContext";
import { MapPin, Plus, MessageSquare, User } from "lucide-react";
import { triggerHaptic } from "@/lib/haptics";
import { HandDrawnMapPin, HandDrawnPlus } from "@/components/ui/HandDrawnIcons";
import type { View } from "@/lib/types";

/**
 * Which tab reads as active for each screen. Detail screens highlight
 * the tab they were reached from: ride-wants from Home, trusted
 * drivers / past loops from Profile. Chat and ride-details hide the
 * nav entirely (see below).
 */
export function activeTabForView(view: View): View {
  switch (view) {
    case "wants":
      return "home";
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
  const { view, setView, theme, profile, setShowGenderSelect, setPendingAction, unreadLoopIds } = useLoop();
  const { isDark, isPaper } = theme;

  if (view === "chat" || view === "ride-details") return null;

  const handleNavClick = (v: View) => {
    if (v === view) return; // already here; don't stack history entries
    triggerHaptic(14);
    if (v === "create") {
      const isProfileComplete = Boolean(
        profile.gender && 
        profile.display_name?.trim() && 
        profile.reg_no?.trim()
      );
      if (!isProfileComplete) {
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
                ? isDark ? "text-[#FFC554]" : "text-[#881337]"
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
                ? isDark ? "text-[#FFC554]" : "text-[#881337]"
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
              ? isDark ? "text-[#FFC554]" : "text-[#881337]"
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
              ? isDark ? "text-[#FFC554]" : "text-[#881337]"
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
                      ? "bg-[#F8DC4C]/40 border border-[#2A2420] shadow-[1px_1px_0px_#2A2420] animate-tab-settle"
                      : isDark
                      ? "bg-[#FFC554]/15 shadow-[0_0_12px_rgba(255,197,84,0.15)] animate-tab-settle"
                      : "bg-[#881337]/10 shadow-[0_0_12px_rgba(136,19,55,0.1)] animate-tab-settle"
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
                        isPaper ? "bg-[#FFC554]" : isDark ? "bg-[#FFC554]" : "bg-[#881337]"
                      }`}
                    />
                    <span
                      className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                        isPaper
                          ? "bg-[#FFC554] border border-[#2A2420]"
                          : isDark
                          ? "bg-[#FFC554] border border-black shadow-[0_0_6px_#FFC554]"
                          : "bg-[#881337] border border-white"
                      }`}
                    />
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
                      : "bg-[#881337] opacity-100 shadow-[0_0_6px_rgba(136,19,55,0.5)]"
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
