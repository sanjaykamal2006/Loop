"use client";

import React, { useRef } from "react";
import { ArrowUpDown, ChevronDown, Star } from "lucide-react";
import { formatLocation } from "@/lib/locationFormatter";
import { COMMON_PLACES, isCommonPlaceLabel, normalizePlaceText } from "@/lib/places";

const OTHER_PLACE = "__other__";

/**
 * One route endpoint in the reference layout: coloured dot, small
 * label, borderless free-text input ("Where from?" / "Where to?"),
 * and a yellow "★ Common" pill on the right. The pill is the
 * common-place picker: a native <select> stretched invisibly over
 * the pill, so tapping it opens the platform dropdown with the
 * common places plus "Other — type your own". Picking a place stores
 * its canonical label in the same text field, which stays editable
 * either way (e.g. to add a gate or landmark). Typing free text
 * works exactly as before.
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

  return (
    <div className="flex items-center gap-3">
      {/* Green start dot / red destination dot, with a soft halo. */}
      <span
        aria-hidden="true"
        className={`relative z-10 flex w-5 shrink-0 items-center justify-center self-start pt-[30px]`}
      >
        <span
          className={`block h-3 w-3 rounded-full ring-4 ${
            isDestination
              ? "bg-red-500 ring-red-500/20"
              : "bg-emerald-400 ring-emerald-400/20"
          }`}
        />
      </span>

      <div className="min-w-0 flex-1">
        <span
          className={`block text-[10px] font-black uppercase tracking-[0.14em] ${
            isPaper ? "text-[#6B6660]" : isDark ? "text-zinc-400" : "text-stone-500"
          }`}
        >
          {label}
        </span>
        <input
          ref={inputRef}
          aria-label={inputLabel}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => onChange(formatLocation(value))}
          placeholder={placeholder}
          className={`h-11 min-h-[44px] w-full min-w-0 bg-transparent text-base font-bold outline-none ${
            isPaper
              ? "text-[#2A2420] placeholder:text-[#8E887F]"
              : isDark
                ? "text-white placeholder:text-zinc-400"
                : "text-zinc-900 placeholder:text-stone-500"
          } ${error ? "text-red-500 placeholder:text-red-400" : ""}`}
        />
        {error && (
          <p id={errorId} role="alert" className="pb-1 text-[11px] font-bold text-red-500">
            {error}
          </p>
        )}
      </div>

      {/* Yellow Common pill = common-place dropdown. The select is
          the real control (44px tall, labelled); the pill face under
          it is decoration. Right margin leaves room for the swap
          button sitting on the divider between the two rows. */}
      <div
        className={`relative mr-9 h-11 min-h-[44px] w-[104px] shrink-0 rounded-2xl ${
          isPaper
            ? "border border-[#2A2420] bg-[#FFC554] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
            : "bg-[#FFC554] text-black shadow-sm"
        }`}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center gap-1 text-[13px] font-black"
        >
          <Star size={14} strokeWidth={2.6} fill="currentColor" />
          Common
          <ChevronDown size={14} strokeWidth={2.8} />
        </span>
        <select
          aria-label={`${label} common places`}
          value={pickerValue}
          onChange={(e) => handlePick(e.target.value)}
          className={`absolute inset-0 h-11 min-h-[44px] w-full cursor-pointer rounded-2xl opacity-0 outline-none ${
            isDark && !isPaper ? "[&>option]:bg-zinc-900" : "[&>option]:bg-white"
          }`}
        >
          <option value="">Pick a common place…</option>
          {COMMON_PLACES.map((place) => (
            <option key={place.id} value={place.label}>
              {place.label}
            </option>
          ))}
          <option value={OTHER_PLACE}>Other — type your own</option>
        </select>
      </div>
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
      } rounded-[26px] px-4 py-3.5 ${startError || destError ? "ring-2 ring-red-500/70" : ""}`}
    >
      {/* Dotted connector between the green and red dots. */}
      <span
        aria-hidden="true"
        className={`absolute bottom-[43px] left-[25px] top-[56px] border-l-2 border-dotted ${
          isPaper ? "border-[#2A2420]/40" : isDark ? "border-zinc-600" : "border-stone-400"
        }`}
      />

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

      {/* Divider; the swap button sits on it at the right, clear of
          both Common pills and both inputs. */}
      <div className="relative my-1 h-6">
        <div
          aria-hidden="true"
          className={`absolute left-8 right-12 top-1/2 border-t ${
            isPaper
              ? "border-[#2A2420]/25"
              : isDark
                ? "border-white/[0.08]"
                : "border-black/10"
          }`}
        />
        <button
          type="button"
          onClick={onSwap}
          aria-label="Swap starting point and destination"
          className={`absolute right-0 top-1/2 z-10 flex h-11 min-h-[44px] w-11 min-w-[44px] -translate-y-1/2 items-center justify-center rounded-full shadow-sm transition-all active:scale-90 ${
            isPaper
              ? "border border-[#2A2420] bg-[#FAF8F5] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : isDark
                ? "border border-white/15 bg-[#1c1c1e] text-[#FFC554] hover:border-[#FFC554]/50"
                : "border border-black/10 bg-white text-amber-600 hover:border-amber-500/60"
          } cursor-pointer`}
        >
          <ArrowUpDown size={16} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>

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
