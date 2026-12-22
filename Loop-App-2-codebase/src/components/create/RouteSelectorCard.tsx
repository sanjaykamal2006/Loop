"use client";

import React, { useRef } from "react";
import { ArrowUpDown } from "lucide-react";
import { formatLocation } from "@/lib/locationFormatter";
import { isCommonPlaceLabel } from "@/lib/places";
import CommonPlacePicker from "@/components/ui/CommonPlacePicker";

/**
 * One route endpoint in the reference layout: coloured dot, small
 * label, borderless free-text input ("Where from?" / "Where to?"),
 * and a yellow "★ Common" pill on the right. The pill opens the
 * app-styled common-place sheet (CommonPlacePicker); picking a place
 * stores its canonical label in the same text field, which stays
 * editable either way. Typing free text works exactly as before.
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

  return (
    <div className="flex items-center gap-2.5">
      {/* Green start dot / red destination dot, with a soft halo. */}
      <span
        aria-hidden="true"
        className="relative z-10 flex w-5 shrink-0 items-center justify-center self-start pt-[30px]"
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

      <CommonPlacePicker
        label={label}
        value={value}
        onPick={onChange}
        onOther={() => {
          // Other = type your own: clear a picked canonical place so
          // the free text starts empty, keep text already typed.
          if (isCommonPlaceLabel(value)) onChange("");
          inputRef.current?.focus();
        }}
        isDark={isDark}
        isPaper={isPaper}
        variant="pill"
      />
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
  // Owner reference layout: two separate rounded boxes with a clear
  // gap between them. The circular swap button sits in the gap on
  // the right, overlapping both boxes; a semicircular notch is
  // carved into each box corner facing it, with a thin outline ring
  // around the cutout. Geometry (px): gap 36, swap disc 54 across
  // (overlaps each box by 9), disc centre 33 from the right edge,
  // notch radius 31 (4px of page showing between disc and box).
  // The notch is a radial-gradient mask, so it is truly transparent
  // and shows the page background (incl. its dot pattern) in every
  // theme instead of a painted page-coloured circle. Right padding
  // 66 keeps both Common pills ending before the disc's left edge.
  const boxClass = (error?: string) =>
    `relative ${cardBg} ${
      isPaper
        ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
        : `border ${border} shadow-sm`
    } rounded-[26px] py-3.5 pl-4 pr-[66px] ${error ? "ring-2 ring-red-500/70" : ""}`;
  const notchMask = (centreY: string): React.CSSProperties => {
    const mask = `radial-gradient(circle 31px at calc(100% - 33px) ${centreY}, transparent 30px, #000 31px)`;
    return { maskImage: mask, WebkitMaskImage: mask };
  };
  const ringColor = isPaper
    ? "#2A2420"
    : isDark
      ? "rgba(255,255,255,0.20)"
      : "rgba(0,0,0,0.16)";

  return (
    <div className="relative">
      <div
        data-create-field="start"
        className={boxClass(startError)}
        style={notchMask("calc(100% + 18px)")}
      >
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

      {/* Gap between the boxes; the swap disc is centred in it, so
          it stays aligned with both notches even when an error
          message makes one box taller. */}
      <div className="relative h-9" aria-hidden="false">
        {/* Thin outline ring around the notch cutouts. */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-[2px] top-1/2 z-10 h-[62px] w-[62px] -translate-y-1/2 rounded-full"
          style={{ border: `${isPaper ? 2 : 1}px solid ${ringColor}` }}
        />
        <button
          type="button"
          onClick={onSwap}
          aria-label="Swap starting point and destination"
          className={`absolute right-[6px] top-1/2 z-20 flex h-[54px] min-h-[44px] w-[54px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-full transition-transform active:scale-90 ${
            isPaper
              ? "border-2 border-[#2A2420] bg-[#FBF6E9] text-[#8A5A00] shadow-[2px_2px_0px_#2A2420]"
              : isDark
                ? "border border-white/10 bg-[#121212] text-[#FFC554] shadow-sm"
                : "border border-black/10 bg-[#FAF8F5] text-[#8A5A00] shadow-sm"
          } cursor-pointer`}
        >
          <ArrowUpDown size={21} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </div>

      <div
        data-create-field="dest"
        className={boxClass(destError)}
        style={notchMask("-18px")}
      >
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
