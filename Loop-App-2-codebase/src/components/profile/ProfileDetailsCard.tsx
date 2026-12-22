"use client";

import React, { useState } from "react";
import { Info, Lock } from "lucide-react";
import type { Profile } from "@/lib/types";
import { formatGroupedPhone } from "@/lib/nameInitials";

interface ProfileDetailsCardProps {
  profile: Profile;
  onAddPhone: () => void;
  /** Explicit phone removal (blank-field save never deletes). */
  onRemovePhone?: () => void;
  onSelectGender: (gender: "male" | "female") => void;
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
  // Legacy value: "prefer not to say" is no longer offered, but accounts
  // that already chose it keep it until they pick Male/Female themselves.
  // Nothing here forces a change or rewrites the stored value.
  const isLegacyUnspecified = profile.gender === "unspecified";
  const [genderInfoOpen, setGenderInfoOpen] = useState(false);

  const genderButtonClass = (selected: boolean) =>
    `min-h-[36px] px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer disabled:cursor-not-allowed ${
      selected
        ? isPaper
          ? "bg-[#FFC554] text-[#2A2420] font-black border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
          : isDark
          ? "bg-[#FFC554] text-black font-black shadow-xs"
          : "bg-[#FFC554] text-black font-black shadow-xs"
        : isPaper
        ? "text-[#6B6660] hover:text-[#2A2420]"
        : isDark
        ? "text-zinc-400 hover:text-white"
        : "text-zinc-600 hover:text-zinc-900"
    }`;

  return (
    <div
      className={`${cardBg} ${
        isPaper
          ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
          : `border ${border} shadow-sm`
      } rounded-[24px] px-4 divide-y ${
        isPaper
          ? "divide-[#2A2420]/15"
          : isDark
          ? "divide-white/[0.06]"
          : "divide-black/[0.06]"
      }`}
    >
      {/* Phone on one line, like Bio: "Phone" + number + small Remove
          (no phone icon — the word says it).
          The number is used for WhatsApp and voice calls when shared
          with co-riders; that stays in the title/sr text, not a second
          visible line. Truncates instead of wrapping at 390px. */}
      <div className="flex items-center gap-2 py-1.5 min-h-[48px] min-w-0">
        <span className={`shrink-0 text-[13px] font-semibold ${mutedText}`}>Phone</span>
        <span className="sr-only">number, used for WhatsApp and calls when shared:</span>
        {profile.phone_number ? (
          <>
            <span
              title={`+91 ${formatGroupedPhone(profile.phone_number)} — for WhatsApp & calls when shared`}
              className={`flex-1 min-w-0 truncate text-[13px] sm:text-sm font-mono font-bold tracking-tight ${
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
                className={`shrink-0 min-h-[44px] px-1.5 text-[11px] font-bold underline underline-offset-2 cursor-pointer ${mutedText}`}
              >
                Remove
              </button>
            )}
          </>
        ) : (
          <>
            <span className={`flex-1 min-w-0 truncate text-[13px] italic ${mutedText}`}>
              No phone added
            </span>
            <button
              type="button"
              onClick={onAddPhone}
              aria-label="Add phone number"
              className={`shrink-0 min-h-[44px] px-1.5 text-xs font-bold hover:underline cursor-pointer ${
                isPaper ? "text-[#2A2420] font-black" : isDark ? "text-[#FFC554]" : "text-[#8A5A00]"
              }`}
            >
              + Add
            </button>
          </>
        )}
      </div>

      {/* Bio */}
      <div className="flex items-center justify-between gap-3 py-2 min-h-[48px] min-w-0">
        <span className={`text-[13px] font-semibold ${mutedText} shrink-0`}>Bio</span>
        <span
          className={`text-[13px] sm:text-sm text-right min-w-0 truncate ${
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

      {/* Gender: Male/Female only (self-reported; locked during an
          active female-only ride, DB-enforced). A legacy
          "prefer not to say" shows neither selected and is left
          untouched unless the user picks one. */}
      <div className="py-2.5">
        <div className="flex items-center justify-between gap-3 min-w-0">
          <span className="flex items-center shrink-0">
            <span className={`text-[13px] font-semibold ${mutedText}`}>Gender</span>
            <button
              type="button"
              onClick={() => setGenderInfoOpen((v) => !v)}
              aria-expanded={genderInfoOpen}
              aria-label="About gender: self-reported, not verified"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] -my-2 flex items-center justify-center rounded-full cursor-pointer active:scale-90 transition-transform focus-visible:outline-2 focus-visible:outline-[#FFC554] ${
                genderInfoOpen
                  ? isDark && !isPaper
                    ? "text-[#FFC554]"
                    : "text-[#8A5A00]"
                  : mutedText
              }`}
            >
              <Info size={15} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </span>
          <div
            aria-disabled={genderLocked || undefined}
            className={`flex items-center p-0.5 rounded-full shrink-0 ${genderLocked ? "opacity-60" : ""} ${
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
              className={genderButtonClass(profile.gender === "male")}
            >
              Male
            </button>
            <button
              type="button"
              aria-pressed={profile.gender === "female"}
              disabled={genderLocked}
              title={genderLocked ? "Locked while you're in an active female-only ride" : undefined}
              onClick={() => onSelectGender("female")}
              className={genderButtonClass(profile.gender === "female")}
            >
              Female
            </button>
          </div>
        </div>
        {genderInfoOpen && (
          <p className={`mt-1.5 text-[11px] font-medium leading-relaxed ${mutedText}`}>
            Gender is self-reported by you and not verified by Loop.
            <span className="sr-only">
              {" "}Co-riders see it only in the last 2 days before a ride.
            </span>
          </p>
        )}
        {genderLocked ? (
          <p className={`mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${mutedText}`}>
            <Lock size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              Locked while you&apos;re in an active female-only ride. It unlocks
              when that ride ends or you leave it.
            </span>
          </p>
        ) : isLegacyUnspecified ? (
          <p className={`mt-1.5 text-[11px] font-medium ${mutedText}`}>
            Currently: prefer not to say. Pick Male or Female to change it,
            or leave it as is.
          </p>
        ) : null}
      </div>
    </div>
  );
}
