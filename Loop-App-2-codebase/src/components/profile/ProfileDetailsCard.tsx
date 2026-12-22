"use client";

import React from "react";
import { Phone, Lock } from "lucide-react";
import type { Profile } from "@/lib/types";
import { formatGroupedPhone } from "@/lib/nameInitials";

interface ProfileDetailsCardProps {
  profile: Profile;
  onAddPhone: () => void;
  /** Explicit phone removal (blank-field save never deletes). */
  onRemovePhone?: () => void;
  onSelectGender: (gender: "male" | "female" | "unspecified") => void;
  /** True while in an active female-only ride: gender is locked (also
   *  enforced by the protect_profile_updates DB trigger). */
  genderLocked?: boolean;
  cardBg: string;
  border: string;
  mutedText: string;
  isDark: boolean;
  isPaper?: boolean;
}

export default function ProfileDetailsCard({
  profile,
  onAddPhone,
  onRemovePhone,
  onSelectGender,
  genderLocked = false,
  cardBg,
  border,
  mutedText,
  isDark,
  isPaper = false,
}: ProfileDetailsCardProps) {
  return (
    <div
      className={`${cardBg} ${
        isPaper
          ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
          : `border ${border} shadow-sm`
      } rounded-[24px] px-4.5 divide-y ${
        isPaper
          ? "divide-[#2A2420]/15"
          : isDark
          ? "divide-white/[0.06]"
          : "divide-black/[0.06]"
      }`}
    >
      {/* Phone: this number is used for both WhatsApp and voice calls
          when shared with co-riders, so label it as a phone number. */}
      <div className="flex items-center justify-between gap-3 py-4 min-h-[56px]">
        <span className={`flex items-center gap-2 text-[13px] font-semibold ${mutedText}`}>
          <Phone size={14} aria-hidden="true" className="shrink-0" />
          <span className="flex flex-col">
            <span>Phone</span>
            <span className="text-[11px] font-medium">For WhatsApp &amp; calls when shared</span>
          </span>
        </span>
        {profile.phone_number ? (
          <span className="flex items-center gap-2">
            <span
              className={`text-[13px] sm:text-sm font-mono font-bold tracking-tight ${
                isPaper ? "text-[#2C4F9E]" : isDark ? "text-emerald-400" : "text-emerald-700"
              }`}
            >
              +91 {formatGroupedPhone(profile.phone_number)}
            </span>
            {onRemovePhone && (
              <button
                type="button"
                onClick={onRemovePhone}
                aria-label="Remove phone number"
                className={`min-h-[44px] px-2 text-xs font-bold underline underline-offset-2 cursor-pointer ${mutedText}`}
              >
                Remove
              </button>
            )}
          </span>
        ) : (
          <button
            onClick={onAddPhone}
            className={`text-xs sm:text-[13px] font-bold hover:underline ${
              isPaper ? "text-[#2A2420] font-black" : isDark ? "text-[#FFC554]" : "text-[#881337]"
            }`}
          >
            + Add phone
          </button>
        )}
      </div>

      {/* Bio */}
      <div className="flex items-center justify-between gap-3 py-4 min-h-[56px]">
        <span className={`text-[13px] font-semibold ${mutedText} shrink-0`}>Bio</span>
        <span
          className={`text-[13px] sm:text-sm text-right max-w-[220px] truncate ${
            profile.bio?.trim()
              ? isPaper
                ? "text-[#2A2420]"
                : isDark
                ? "text-zinc-200"
                : "text-zinc-800"
              : `${mutedText} italic`
          }`}
        >
          {profile.bio?.trim() ? profile.bio : "No bio added yet"}
        </span>
      </div>

      {/* Gender Selection (self-reported; locked during an active
          female-only ride, DB-enforced) */}
      <div className="py-3.5 min-h-[56px]">
       <div className="flex items-center justify-between gap-3">
        <span className={`text-[13px] font-semibold ${mutedText}`}>Gender</span>

        <div
          aria-disabled={genderLocked || undefined}
          className={`flex items-center p-0.5 rounded-full ${genderLocked ? "opacity-60" : ""} ${
            isPaper
              ? "bg-[#EFE8D8] border border-[#2A2420]"
              : isDark
              ? "bg-white/5 border border-white/10"
              : "bg-black/5 border border-black/10"
          }`}
        >
          <button
            type="button"
            aria-pressed={profile.gender === "male"}
            disabled={genderLocked}
            title={genderLocked ? "Locked while you're in an active female-only ride" : undefined}
            onClick={() => onSelectGender("male")}
            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
              profile.gender === "male"
                ? isPaper
                  ? "bg-[#FFC554] text-[#2A2420] font-black border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                  : isDark
                  ? "bg-[#FFC554] text-black font-black shadow-xs"
                  : "bg-[#881337] text-white font-black shadow-xs"
                : isPaper
                ? "text-[#6B6660] hover:text-[#2A2420]"
                : isDark
                ? "text-zinc-400 hover:text-white"
                : "text-zinc-600 hover:text-zinc-900"
            }`}
          >
            Male
          </button>
          <button
            type="button"
            aria-pressed={profile.gender === "female"}
            disabled={genderLocked}
            title={genderLocked ? "Locked while you're in an active female-only ride" : undefined}
            onClick={() => onSelectGender("female")}
            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
              profile.gender === "female"
                ? isPaper
                  ? "bg-[#FFC554] text-[#2A2420] font-black border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                  : isDark
                  ? "bg-[#FFC554] text-black font-black shadow-xs"
                  : "bg-[#881337] text-white font-black shadow-xs"
                : isPaper
                ? "text-[#6B6660] hover:text-[#2A2420]"
                : isDark
                ? "text-zinc-400 hover:text-white"
                : "text-zinc-600 hover:text-zinc-900"
            }`}
          >
            Female
          </button>
          {/* "Prefer not to say" must be re-choosable here, not only in
              the first-run modal (FRESH4 major 10). */}
          <button
            type="button"
            aria-pressed={profile.gender === "unspecified"}
            disabled={genderLocked}
            title={genderLocked ? "Locked while you're in an active female-only ride" : undefined}
            onClick={() => onSelectGender("unspecified")}
            className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
              profile.gender === "unspecified"
                ? isPaper
                  ? "bg-[#FFC554] text-[#2A2420] font-black border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                  : isDark
                  ? "bg-[#FFC554] text-black font-black shadow-xs"
                  : "bg-[#881337] text-white font-black shadow-xs"
                : isPaper
                ? "text-[#6B6660] hover:text-[#2A2420]"
                : isDark
                ? "text-zinc-400 hover:text-white"
                : "text-zinc-600 hover:text-zinc-900"
            }`}
          >
            Prefer not to say
          </button>
        </div>
       </div>
        {genderLocked ? (
          <p className={`mt-2 flex items-start gap-1.5 text-[11px] font-semibold ${mutedText}`}>
            <Lock size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              Locked while you&apos;re in an active female-only ride. It unlocks
              when that ride ends or you leave it.
            </span>
          </p>
        ) : (
          <p className={`mt-2 text-[11px] font-medium ${mutedText}`}>
            Self-reported, shown to co-riders only in the last 2 days before a ride, not verified by Loop.
          </p>
        )}
      </div>
    </div>
  );
}
