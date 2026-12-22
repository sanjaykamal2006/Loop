"use client";

import React from "react";
import { MapPinOff, RotateCw, X } from "lucide-react";
import {
  LOCATION_BLOCKED_EXPLANATION,
  LOCATION_BLOCKED_STEPS,
} from "@/lib/geolocation";

interface LocationDeniedBannerProps {
  isDark: boolean;
  isPaper?: boolean;
  border: string;
  cardBg: string;
  mutedText: string;
  text?: string;
  isRetrying?: boolean;
  /** Must call getCurrentPosition again — never a cached denial. */
  onRetry: () => void;
  onDismiss: () => void;
}

/**
 * Shown in chat when sharing location hit PERMISSION_DENIED. The
 * browser will not prompt again until the site setting changes, so
 * this explains that honestly, gives the exact steps, and offers a
 * Retry that re-asks immediately (works the moment the user allows).
 */
export function LocationDeniedBanner({
  isDark,
  isPaper = false,
  border,
  cardBg,
  mutedText,
  text,
  isRetrying = false,
  onRetry,
  onDismiss,
}: LocationDeniedBannerProps) {
  const bodyText = text ?? (isDark && !isPaper ? "text-white" : "text-[#1C1917]");
  const roseText = isDark && !isPaper ? "text-rose-400" : "text-rose-700";

  return (
    <div
      role="alert"
      className={`mx-3 sm:mx-4 mt-2 ${cardBg} border ${border} rounded-[20px] p-3.5 shadow-sm shrink-0 animate-fade-in`}
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className={`w-8 h-8 rounded-lg bg-rose-500/15 ${roseText} flex items-center justify-center shrink-0`}
        >
          <MapPinOff size={16} strokeWidth={2.5} />
        </span>
        <div className="flex-1 min-w-0">
          <p className={`text-[13px] font-black leading-snug ${bodyText}`}>
            Location is blocked for Loop
          </p>
          <p className={`mt-0.5 text-xs font-medium leading-relaxed ${mutedText}`}>
            {LOCATION_BLOCKED_EXPLANATION}
          </p>
          <ol className={`mt-2 space-y-1 text-xs font-medium leading-relaxed ${mutedText}`}>
            {LOCATION_BLOCKED_STEPS.map((step, i) => (
              <li key={step} className="flex gap-2">
                <span aria-hidden="true" className={`shrink-0 font-black ${roseText}`}>
                  {i + 1}.
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={onRetry}
              disabled={isRetrying}
              className="min-h-[44px] px-4 rounded-full bg-[#FFC554] text-black text-xs font-black flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFC554]"
            >
              <RotateCw
                size={14}
                strokeWidth={2.6}
                aria-hidden="true"
                className={isRetrying ? "animate-spin" : ""}
              />
              {isRetrying ? "Asking again…" : "Retry"}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              className={`min-h-[44px] px-3 rounded-full text-xs font-bold ${mutedText} active:scale-[0.98] transition-transform cursor-pointer focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
            >
              Not now
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss location help"
          className={`w-11 h-11 min-w-[44px] min-h-[44px] -mt-1.5 -mr-1.5 rounded-full flex items-center justify-center shrink-0 ${mutedText} active:scale-90 transition-transform cursor-pointer focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
