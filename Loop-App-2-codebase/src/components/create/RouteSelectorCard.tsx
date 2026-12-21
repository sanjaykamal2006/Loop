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

  const labelClass = `text-[10px] sm:text-[11px] uppercase font-bold tracking-wider block leading-tight ${
    isPaper ? "text-[#6B6660]" : isDark ? "text-zinc-400" : "text-stone-600"
  }`;
  const fieldClass = isPaper
    ? "text-[#2A2420] placeholder:text-[#8E887F]"
    : isDark
      ? "text-white placeholder:text-zinc-400"
      : "text-zinc-900 placeholder:text-stone-500";

  return (
    <div className="flex-1 min-w-0">
      <label className={labelClass}>{label}</label>
      <select
        aria-label={`${label} common places`}
        value={pickerValue}
        onChange={(e) => handlePick(e.target.value)}
        className={`w-full bg-transparent border-0 outline-none p-0 mt-0.5 text-[13px] sm:text-sm font-bold cursor-pointer ${fieldClass} ${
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
      <input
        ref={inputRef}
        aria-label={inputLabel}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onChange(formatLocation(value))}
        placeholder={placeholder}
        className={`w-full bg-transparent border-0 outline-none p-0 mt-0.5 text-[15px] sm:text-base font-bold ${fieldClass}`}
      />
      {error && (
        <p id={errorId} role="alert" className="text-[11px] font-bold text-red-500 mt-0.5">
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
      } rounded-[24px] overflow-hidden ${startError || destError ? "ring-2 ring-red-500/70" : ""}`}
    >
      {/* Row 1: Starting Point */}
      <div data-create-field="start" className={`relative px-4 sm:px-5 py-3.5 pr-14 flex items-center gap-3.5 ${startError ? "bg-red-500/[0.07]" : ""}`}>
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            isPaper
              ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
              : isDark
              ? "bg-white/5 text-zinc-300"
              : "bg-black/5 text-zinc-700"
          }`}
        >
          <AutoRickshawIcon size={22} strokeWidth={1.8} />
        </div>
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

      {/* Divider with Circular Swap Button */}
      <div className={`relative w-full border-b ${
        isPaper
          ? "border-[#2A2420]"
          : isDark
          ? "border-white/[0.08]"
          : "border-black/15"
      }`}>
        <button
          type="button"
          onClick={onSwap}
          aria-label="Swap starting point and destination"
          className={`absolute right-4 top-1/2 -translate-y-1/2 z-20 w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center active:scale-90 transition-all shadow-sm cursor-pointer ${
            isPaper
              ? "bg-[#FAF8F5] border border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : isDark
              ? "bg-[#1c1c1e] border border-white/15 text-[#FFC554] hover:border-[#FFC554]/50"
              : "bg-white border border-black/10 text-[#881337] hover:border-[#881337]/50"
          }`}
        >
          <ArrowUpDown size={14} strokeWidth={2.4} />
        </button>
      </div>

      {/* Row 2: Destination */}
      <div data-create-field="dest" className={`relative px-4 sm:px-5 py-3.5 pr-14 flex items-center gap-3.5 ${destError ? "bg-red-500/[0.07]" : ""}`}>
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 relative ${
            isPaper
              ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
              : isDark
              ? "bg-white/5 text-zinc-300"
              : "bg-black/5 text-zinc-700"
          }`}
        >
          <AutoRickshawIcon size={22} strokeWidth={1.8} />
          <Flag
            size={10}
            strokeWidth={2.6}
            className={`absolute bottom-1 right-1 ${
              isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"
            }`}
          />
        </div>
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
        />
      </div>
    </div>
  );
}
