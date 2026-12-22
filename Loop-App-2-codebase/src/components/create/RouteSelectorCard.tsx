"use client";

import React, { useRef } from "react";
import { Flag, ArrowUpDown } from "lucide-react";
import { AutoRickshawIcon } from "@/components/ui/VehicleIcons";
import { formatLocation } from "@/lib/locationFormatter";
import { COMMON_PLACES, isCommonPlaceLabel, normalizePlaceText } from "@/lib/places";

const OTHER_PLACE = "__other__";

/**
 * Common-place picker + free-text field for one route endpoint.
 * Picking a place stores its canonical label; "Other" (or just
 * typing) keeps the endpoint as free text, exactly as rides created
 * before the fixed list. The text input stays visible either way so
 * a picked place can still be refined (e.g. a gate or landmark).
 *
 * Layout (mobile misclick fix): the picker and the free-text input
 * used to be two borderless lines stacked ~2px apart, so a tap meant
 * for one often hit the other. Each is now its own boxed 44px-tall
 * control with a clear gap between them, and the label sits beside
 * the picker so the pair stays compact enough for one screen.
 */
function PlaceField({
  label,
  inputLabel,
  value,
  onChange,
  placeholder,
  error,
  errorId,
  isDark,
  isPaper,
  isDestination = false,
}: {
  label: string;
  inputLabel: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  error?: string;
  errorId: string;
  isDark: boolean;
  isPaper: boolean;
  isDestination?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pickerValue = isCommonPlaceLabel(value)
    ? COMMON_PLACES.find(
        (place) => normalizePlaceText(place.label) === normalizePlaceText(value)
      )?.label ?? OTHER_PLACE
    : value.trim()
      ? OTHER_PLACE
      : "";

  const handlePick = (picked: string) => {
    if (picked === OTHER_PLACE) {
      // Other = type your own: clear a picked canonical place so the
      // free text starts empty, keep text the user already typed.
      if (isCommonPlaceLabel(value)) onChange("");
      inputRef.current?.focus();
      return;
    }
    if (picked) onChange(picked);
  };

  const labelClass = `w-[92px] shrink-0 text-[10px] sm:text-[11px] uppercase font-bold tracking-wide leading-tight ${
    isPaper ? "text-[#6B6660]" : isDark ? "text-zinc-400" : "text-stone-600"
  }`;
  const fieldSurface = isPaper
    ? "bg-[#FAF8F5] text-[#2A2420] placeholder:text-[#8E887F] border-[#2A2420]/30"
    : isDark
      ? "bg-white/5 text-white placeholder:text-zinc-400 border-white/10"
      : "bg-black/[0.04] text-zinc-900 placeholder:text-stone-500 border-black/10";
  const focusBorder = isPaper
    ? "focus:border-[#2A2420]"
    : isDark
      ? "focus:border-[#FFC554]"
      : "focus:border-[#881337]";

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className={labelClass}>
          <span className="flex items-center gap-1">
            {isDestination ? (
              <Flag size={11} strokeWidth={2.6} aria-hidden="true" className="shrink-0" />
            ) : (
              <AutoRickshawIcon size={14} strokeWidth={1.8} />
            )}
            <span>{label}</span>
          </span>
        </span>
        <select
          aria-label={`${label} common places`}
          value={pickerValue}
          onChange={(e) => handlePick(e.target.value)}
          className={`flex-1 min-w-0 h-11 min-h-[44px] rounded-xl border px-3 outline-none text-sm font-bold cursor-pointer ${fieldSurface} ${focusBorder} ${
            isDark && !isPaper ? "[&>option]:bg-zinc-900" : "[&>option]:bg-white"
          }`}
        >
          <option value="">Pick a common place…</option>
          {COMMON_PLACES.map((place) => (
            <option key={place.id} value={place.label}>
              {place.label}
            </option>
          ))}
          <option value={OTHER_PLACE}>Other — type your own below</option>
        </select>
      </div>
      <input
        ref={inputRef}
        aria-label={inputLabel}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onChange(formatLocation(value))}
        placeholder={placeholder}
        className={`w-full h-11 min-h-[44px] rounded-xl border px-3 outline-none text-base font-bold ${fieldSurface} ${focusBorder} ${
          error ? "border-red-500 ring-1 ring-red-500/60" : ""
        }`}
      />
      {error && (
        <p id={errorId} role="alert" className="text-[11px] font-bold text-red-500">
          {error}
        </p>
      )}
    </div>
  );
}

interface RouteSelectorCardProps {
  startPoint: string;
  setStartPoint: (val: string) => void;
  dest: string;
  setDest: (val: string) => void;
  onSwap: (e: React.MouseEvent) => void;
  cardBg: string;
  border: string;
  isDark: boolean;
  isPaper?: boolean;
  startError?: string;
  destError?: string;
}

export default function RouteSelectorCard({
  startPoint,
  setStartPoint,
  dest,
  setDest,
  onSwap,
  cardBg,
  border,
  isDark,
  isPaper = false,
  startError,
  destError,
}: RouteSelectorCardProps) {
  return (
    <div
      className={`relative ${cardBg} ${
        isPaper
          ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
          : `border ${border} shadow-sm`
      } rounded-[24px] p-3 sm:p-4 space-y-2 ${startError || destError ? "ring-2 ring-red-500/70" : ""}`}
    >
      {/* Starting Point: common-place picker, then free text below it */}
      <div data-create-field="start">
        <PlaceField
          label="Starting Point"
          inputLabel="Starting point"
          value={startPoint}
          onChange={setStartPoint}
          placeholder="Where from?"
          error={startError}
          errorId="create-start-error"
          isDark={isDark}
          isPaper={isPaper}
        />
      </div>

      {/* Divider with swap button. The button is a full 44px target
          sitting in its own row between the two endpoints — it no
          longer overlaps either field, so it can't steal taps meant
          for the picker or the input (and vice versa). */}
      <div className="relative h-9" aria-hidden={false}>
        <div
          aria-hidden="true"
          className={`absolute left-0 right-14 top-1/2 border-t ${
            isPaper
              ? "border-[#2A2420]/30"
              : isDark
                ? "border-white/[0.08]"
                : "border-black/15"
          }`}
        />
        <button
          type="button"
          onClick={onSwap}
          aria-label="Swap starting point and destination"
          className={`absolute right-0 top-1/2 -translate-y-1/2 z-10 w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center active:scale-90 transition-all shadow-sm cursor-pointer ${
            isPaper
              ? "bg-[#FAF8F5] border border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : isDark
                ? "bg-[#1c1c1e] border border-white/15 text-[#FFC554] hover:border-[#FFC554]/50"
                : "bg-white border border-black/10 text-[#881337] hover:border-[#881337]/50"
          }`}
        >
          <ArrowUpDown size={16} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>

      {/* Destination */}
      <div data-create-field="dest">
        <PlaceField
          label="Destination"
          inputLabel="Destination"
          value={dest}
          onChange={setDest}
          placeholder="Where to?"
          error={destError}
          errorId="create-dest-error"
          isDark={isDark}
          isPaper={isPaper}
          isDestination
        />
      </div>
    </div>
  );
}
