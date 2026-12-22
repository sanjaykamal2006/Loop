"use client";

import React, { useMemo, useRef, useState } from "react";
import { Check, ChevronDown, PencilLine, Search, Star, X } from "lucide-react";
import { COMMON_PLACES, isCommonPlaceLabel, normalizePlaceText } from "@/lib/places";
import { modalBackdropClass } from "@/lib/modalBackdrop";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";

/**
 * App-styled common-place picker: a themed bottom sheet (not the
 * native Android <select> dropdown) listing the 10 common places
 * plus "Other — type your own". Search filters by label/alias.
 * Keyboard: Esc/backdrop/X close, Tab is trapped by useModalA11y,
 * ArrowUp/ArrowDown move between rows, Enter/Space picks (rows are
 * real buttons). Focus returns to the trigger on close.
 *
 * Two trigger shapes share the sheet:
 * - "pill": the yellow ★ Common pill on the create screen.
 * - "field": a full-width field button (edit ride, route alerts)
 *   showing the picked place or the placeholder.
 */
export default function CommonPlacePicker({
  label,
  value,
  onPick,
  onOther,
  isDark,
  isPaper = false,
  variant = "field",
  fieldClassName = "",
  placeholder = "Pick a common place…",
}: {
  /** e.g. "Starting Point" — trigger is "<label> common places". */
  label: string;
  value: string;
  onPick: (placeLabel: string) => void;
  onOther: () => void;
  isDark: boolean;
  isPaper?: boolean;
  variant?: "pill" | "field";
  fieldClassName?: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useModalA11y(open, () => setOpen(false));

  const selectedLabel = isCommonPlaceLabel(value)
    ? COMMON_PLACES.find(
        (place) => normalizePlaceText(place.label) === normalizePlaceText(value)
      )?.label ?? null
    : null;

  const filtered = useMemo(() => {
    const q = normalizePlaceText(query);
    if (!q) return COMMON_PLACES;
    return COMMON_PLACES.filter((place) =>
      [place.label, ...place.aliases].some((term) =>
        normalizePlaceText(term).includes(q)
      )
    );
  }, [query]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const pick = (placeLabel: string) => {
    close();
    onPick(placeLabel);
  };

  const pickOther = () => {
    close();
    onOther();
  };

  // Arrow keys move between option rows (and the Other row).
  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("[data-place-row]") ?? []
    );
    if (rows.length === 0) return;
    e.preventDefault();
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "ArrowDown"
        ? rows[(index + 1) % rows.length]
        : rows[(index - 1 + rows.length) % rows.length];
    next.focus();
  };

  const sheetBg = isPaper
    ? "bg-[#FBF6E9] text-[#2A2420] border-2 border-[#2A2420] shadow-[3px_3px_0px_#2A2420]"
    : isDark
      ? "bg-[#121214] text-white border border-white/10 shadow-2xl"
      : "bg-white text-zinc-900 border border-black/10 shadow-2xl";
  const rowHover = isPaper
    ? "hover:bg-[#F3EFE6]"
    : isDark
      ? "hover:bg-white/5"
      : "hover:bg-black/[0.04]";
  const muted = isPaper ? "text-[#6B6660]" : isDark ? "text-zinc-400" : "text-stone-500";

  return (
    <>
      {variant === "pill" ? (
        <button
          type="button"
          aria-label={`${label} common places`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
          className={`flex h-11 min-h-[44px] w-[104px] shrink-0 items-center justify-center gap-1 rounded-2xl text-[13px] font-black active:scale-95 transition-transform cursor-pointer ${
            isPaper
              ? "border border-[#2A2420] bg-[#FFC554] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : "bg-[#FFC554] text-black shadow-sm"
          }`}
        >
          <Star size={14} strokeWidth={2.6} fill="currentColor" aria-hidden="true" />
          Common
          <ChevronDown size={14} strokeWidth={2.8} aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          aria-label={`${label} common places`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
          className={`${fieldClassName} flex items-center justify-between gap-2 text-left cursor-pointer`}
        >
          <span className={`min-w-0 truncate ${selectedLabel ? "" : muted}`}>
            {selectedLabel ?? placeholder}
          </span>
          <ChevronDown size={16} strokeWidth={2.6} aria-hidden="true" className={`shrink-0 ${muted}`} />
        </button>
      )}

      {open && (
        <ModalPortal>
          <div
            className={`fixed inset-0 z-[110] ${modalBackdropClass(isDark, isPaper)} flex items-end sm:items-center justify-center animate-fade-in`}
            onClick={close}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={`${label} common places`}
              onClick={(e) => e.stopPropagation()}
              className={`w-full max-w-md rounded-t-[28px] sm:rounded-[28px] p-4 pb-5 animate-ios-sheet-up ${sheetBg}`}
            >
              <div className="flex items-center justify-between gap-3 px-1">
                <h2 className="text-base font-black tracking-tight flex items-center gap-2">
                  <Star
                    size={16}
                    strokeWidth={2.6}
                    fill="currentColor"
                    aria-hidden="true"
                    className={isDark && !isPaper ? "text-[#FFC554]" : "text-[#8A5A00]"}
                  />
                  Common places
                </h2>
                <button
                  type="button"
                  onClick={close}
                  aria-label="Close common places"
                  className={`w-11 h-11 min-w-[44px] min-h-[44px] -mr-1.5 rounded-full flex items-center justify-center active:scale-90 transition-transform cursor-pointer ${
                    isPaper ? "hover:bg-black/5" : isDark ? "hover:bg-white/10" : "hover:bg-black/5"
                  }`}
                >
                  <X size={17} aria-hidden="true" />
                </button>
              </div>

              <div
                className={`mt-2 flex items-center gap-2 rounded-2xl border px-3 ${
                  isPaper
                    ? "border-[#2A2420]/40 bg-[#FAF8F5]"
                    : isDark
                      ? "border-white/10 bg-white/5"
                      : "border-black/10 bg-black/[0.03]"
                }`}
              >
                <Search size={15} aria-hidden="true" className={`shrink-0 ${muted}`} />
                <input
                  aria-label="Search common places"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search places…"
                  className={`h-11 min-h-[44px] w-full min-w-0 bg-transparent text-sm font-bold outline-none ${
                    isPaper
                      ? "text-[#2A2420] placeholder:text-[#8E887F]"
                      : isDark
                        ? "text-white placeholder:text-zinc-400"
                        : "text-zinc-900 placeholder:text-stone-500"
                  }`}
                />
              </div>

              <div
                ref={listRef}
                role="listbox"
                aria-label="Common places"
                onKeyDown={onListKeyDown}
                className="mt-2 max-h-[62dvh] overflow-y-auto scrollbar-hide"
              >
                {filtered.map((place) => {
                  const selected = place.label === selectedLabel;
                  return (
                    <button
                      key={place.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-place-row
                      onClick={() => pick(place.label)}
                      className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-2 text-left text-sm font-bold cursor-pointer ${
                        selected
                          ? isPaper
                            ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420]"
                            : "bg-[#FFC554] text-black"
                          : rowHover
                      }`}
                    >
                      <span className="min-w-0 truncate">{place.label}</span>
                      {selected && <Check size={17} strokeWidth={3} aria-hidden="true" className="shrink-0" />}
                    </button>
                  );
                })}
                {filtered.length === 0 && (
                  <p className={`px-3.5 py-3 text-sm font-semibold ${muted}`}>
                    No common place matches “{query}”. Use Other and type it.
                  </p>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={!selectedLabel && value.trim().length > 0}
                  data-place-row
                  onClick={pickOther}
                  className={`flex min-h-[44px] w-full items-center gap-2.5 rounded-2xl px-3.5 py-2 text-left text-sm font-bold cursor-pointer ${rowHover}`}
                >
                  <PencilLine size={15} aria-hidden="true" className={`shrink-0 ${muted}`} />
                  Other — type your own
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
}
