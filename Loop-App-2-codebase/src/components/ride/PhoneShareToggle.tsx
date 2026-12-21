"use client";

import React, { useEffect, useRef, useState } from "react";
import { Phone } from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import {
  fetchOwnPhoneShared,
  setOwnPhoneShared,
} from "@/lib/phoneSharing";
import type { ThemeClasses } from "@/lib/types";

interface PhoneShareToggleProps {
  loopId: string;
  userId: string;
  /** Whether the member has a number on their profile to share at all. */
  hasOwnPhone: boolean;
  theme: ThemeClasses;
  /**
   * Reports the DB-confirmed value on load and after every successful
   * change, so the roster can re-fetch numbers / placeholder copy.
   * Never called with an unconfirmed (optimistic) value.
   */
  onSharingChange?: (shared: boolean) => void;
}

/**
 * Per-ride "Share my number" consent toggle (members and host alike).
 * Default is off in the DB; this component shows the DB value once
 * loaded, disables itself while loading/saving, and only flips after
 * the write to the member's own loop_members row is confirmed.
 */
export function PhoneShareToggle({
  loopId,
  userId,
  hasOwnPhone,
  theme,
  onSharingChange,
}: PhoneShareToggleProps) {
  const { border, cardBg, mutedText, isDark } = theme;
  // null = not yet confirmed by the DB; the switch stays disabled and
  // must not present a guessed on/off state as fact.
  const [shared, setShared] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSharingChangeRef = useRef(onSharingChange);
  useEffect(() => {
    onSharingChangeRef.current = onSharingChange;
  });

  // Parent keys this component by (loopId, userId), so state starts
  // fresh (shared = null = unconfirmed) for every ride/member.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await fetchOwnPhoneShared(loopId, userId);
      if (cancelled) return;
      if (result.error || result.shared === null) {
        setError(result.error ?? "Couldn't load your sharing setting.");
        return;
      }
      setShared(result.shared);
      onSharingChangeRef.current?.(result.shared);
    })();
    return () => {
      cancelled = true;
    };
  }, [loopId, userId]);

  const handleToggle = async () => {
    if (shared === null || busy) return;
    const next = !shared;
    setBusy(true);
    setError(null);
    const result = await setOwnPhoneShared(loopId, userId, next);
    setBusy(false);
    if (result.error || result.shared === null) {
      // Keep showing the last DB-confirmed state; surface the failure.
      const message = result.error ?? "Couldn't update your sharing setting. Please try again.";
      setError(message);
      toast.error(message);
      return;
    }
    setShared(result.shared);
    onSharingChangeRef.current?.(result.shared);
    toast.success(
      result.shared
        ? "Sharing on for this ride. Numbers appear 2h before departure, only between members who share."
        : "Sharing off for this ride. Your number is hidden from this ride's members."
    );
  };

  const isOn = shared === true;
  const disabled = shared === null || busy;

  return (
    <div className={`p-4 ${cardBg} border ${border} rounded-[28px] space-y-2`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Phone size={15} strokeWidth={2.5} className="shrink-0 text-[#FFC554]" />
          <p className="text-sm font-black">Share my number</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isOn}
          aria-label="Share my number with this ride's members"
          disabled={disabled}
          onClick={handleToggle}
          className={`relative w-14 h-11 min-w-[56px] min-h-[44px] rounded-full border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFC554] ${
            disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer active:scale-95"
          } ${
            isOn
              ? "bg-[#FFC554]/25 border-[#FFC554]/50"
              : "bg-white/5 border-white/15"
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute top-1/2 -translate-y-1/2 w-6 h-6 rounded-full transition-all ${
              isOn ? "left-[26px] bg-[#FFC554]" : "left-1.5 bg-zinc-400"
            }`}
          />
        </button>
      </div>
      <p className={`text-[11px] font-medium leading-relaxed ${mutedText}`}>
        {shared === null && !error
          ? "Loading your sharing setting…"
          : "Only members who also share can see your number, and only from 2 hours before departure. If you don't share, you won't see other members' numbers either. This applies to this ride only. If the host moves departure earlier or changes the route, sharing resets to off for everyone and you must opt in again."}
      </p>
      {!hasOwnPhone && (
        <p className={`text-[11px] font-medium leading-relaxed ${mutedText}`}>
          You haven&apos;t added a number in your profile yet, so there is no
          number to show even with sharing on. Add one in Profile first.
        </p>
      )}
      {error && (
        <p role="alert" className={`text-[11px] font-bold leading-relaxed ${isDark ? "text-red-400" : "text-red-700"}`}>
          {error}
        </p>
      )}
    </div>
  );
}
