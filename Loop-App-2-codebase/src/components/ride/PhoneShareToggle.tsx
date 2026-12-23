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
  const { border, cardBg, mutedText, isDark, isPaper } = theme;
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
    if (next && !hasOwnPhone) {
      // Mutual means mutual: the DB rejects sharing with no number of
      // your own (20261138); say so plainly instead of a failed save.
      const message =
        "Add your phone number in Profile first — sharing needs your own number too.";
      setError(message);
      toast.error(message);
      return;
    }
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
          <Phone size={15} strokeWidth={2.5} className={`shrink-0 ${isDark && !isPaper ? "text-[#FFC554]" : "text-[#8A5A00]"}`} />
          <p className="text-sm font-black">Share my number</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isOn}
          aria-label="Share my number with this ride's members"
          disabled={disabled}
          onClick={handleToggle}
          className={`relative flex h-11 min-h-[44px] w-[52px] shrink-0 items-center rounded-full focus-visible:outline-2 focus-visible:outline-[#FFC554] ${
            disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer active:scale-95"
          }`}
        >
          {/* Normal switch shape: 52x32 track, 24px knob. Off = grey
              track + muted knob left; on = yellow track + dark knob
              right. The button around it keeps a 44px tap height. */}
          <span
            aria-hidden="true"
            data-testid="phone-share-track"
            className={`relative block h-8 w-[52px] rounded-full p-1 transition-colors ${
              isOn
                ? isPaper
                  ? "border border-[#2A2420] bg-[#FFC554]"
                  : "bg-[#FFC554]"
                : isPaper
                  ? "border border-[#2A2420]/40 bg-[#E3DAC6]"
                  : isDark
                    ? "bg-zinc-800"
                    : "bg-zinc-300"
            }`}
          >
            <span
              className={`block h-6 w-6 rounded-full shadow-md transition-transform ${
                isOn
                  ? "translate-x-5 bg-zinc-900"
                  : isPaper
                    ? "translate-x-0 bg-[#8E887F]"
                    : isDark
                      ? "translate-x-0 bg-zinc-500"
                      : "translate-x-0 bg-white"
              }`}
            />
          </span>
        </button>
      </div>
      <p className={`text-[11px] font-medium leading-relaxed ${mutedText}`}>
        {shared === null && !error
          ? "Loading your sharing setting…"
          : "Only members who also share see your number, from 2 hours before departure. Members who join late see it only if you share again after they join."}
      </p>
      {isOn && (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            // Explicit re-consent: re-affirming sharing re-stamps consent
            // in the DB, unlocking your number for late joiners too.
            setBusy(true);
            setError(null);
            const result = await setOwnPhoneShared(loopId, userId, true);
            setBusy(false);
            if (result.error || result.shared === null) {
              const message =
                result.error ?? "Couldn't update your sharing setting. Please try again.";
              setError(message);
              toast.error(message);
              return;
            }
            setShared(true);
            onSharingChangeRef.current?.(true);
            toast.success("Sharing refreshed — everyone in this ride who shares can now see your number in the window.");
          }}
          className={`min-h-[44px] px-3 rounded-full text-[11px] font-black uppercase tracking-wider active:scale-95 transition-all disabled:opacity-50 ${isDark && !isPaper ? "bg-white/10 text-white" : "bg-black/5 text-zinc-900"}`}
        >
          Share with late joiners too
        </button>
      )}
      {!hasOwnPhone && (
        <p className={`text-[11px] font-medium leading-relaxed ${mutedText}`}>
          Add a number in Profile first — there&apos;s none to show yet.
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
