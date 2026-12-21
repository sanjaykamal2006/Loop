"use client";

import React, { useState, useMemo, useRef, useEffect } from "react";
import { useLoop } from "@/lib/LoopContext";
import { useRideWants } from "@/components/sections/useRideWants";
import { formatLocation } from "@/lib/locationFormatter";
import { getQuickDayOptions, RideWantRow } from "@/lib/rideWants";
import { triggerHaptic } from "@/lib/haptics";
import { getMaxTravelDateStr } from "@/lib/dbBounds";
import {
  ArrowLeft,
  RefreshCw,
  Users,
  MapPin,
  Navigation,
  Plus,
  Check,
  Undo2,
  Trash2,
  Calendar,
  Clock,
  ChevronDown,
} from "lucide-react";

const POPULAR_DESTINATIONS = [
  "Vijayawada Railway Station",
  "Airport",
  "Vijayawada Bus Stand",
];

/**
 * Renders one line of text that shrinks-to-fit instead of truncating or
 * wrapping: starts at baseSize and steps down until the content fits the
 * available width, so long destinations stay fully readable on one line.
 */
function FitSingleLine({
  children,
  baseSize,
  minSize = 11,
  className = "",
}: {
  children: React.ReactNode;
  baseSize: number;
  minSize?: number;
  className?: string;
}) {
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [size, setSize] = useState(baseSize);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let s = baseSize;
    el.style.fontSize = `${baseSize}px`;
    while (s > minSize && el.scrollWidth > el.clientWidth + 1) {
      s -= 1;
      el.style.fontSize = `${s}px`;
    }
    setSize(s);
  }, [baseSize, minSize, children]);

  return (
    <p
      ref={ref}
      style={{ fontSize: `${size}px` }}
      className={`whitespace-nowrap overflow-hidden leading-[1.3] ${className}`}
    >
      {children}
    </p>
  );
}

export function formatDepartDateLabel(dateStr: string): string {
  if (!dateStr) return "";
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const [y, m, d] = parts;
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (target.getTime() === today.getTime()) return "Today";
  if (target.getTime() === tomorrow.getTime()) return "Tomorrow";

  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${days[target.getDay()]}, ${months[target.getMonth()]} ${target.getDate()}`;
}

/** '2026-12-22' -> '22/12/2026' (dd/mm/yyyy, Indian convention). */
export function formatDateDdMmYyyy(dateStr: string): string {
  if (!dateStr) return "";
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const [y, m, d] = parts;
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
}

/** '18:05' | '18:05:00' -> '6:05 PM' */
export function formatTimeLabel(timeStr: string | null | undefined): string {
  if (!timeStr) return "";
  const parts = timeStr.split(":").map(Number);
  if (parts.length < 2 || parts.some(isNaN)) return "";
  const [h24, m] = [parts[0], parts[1]];
  if (h24 < 0 || h24 > 23 || m < 0 || m > 59) return "";
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h = h24 % 12 || 12;
  return `${h}:${String(m).padStart(2, "0")} ${ampm}`;
}

export default function RideWantsView() {
  const { setView, theme, profile, setCreatePrefill, setPendingAction, setShowGenderSelect, handleSignOut } = useLoop();
  const { isDark, isPaper, cardBg, border, mutedText } = theme;

  const { wants, loading, submitting, loadBoard, handlePost, handleMeToo, handleUndo } = useRideWants({
    // Dead auth session: sign out cleanly so the user lands on the login
    // screen instead of a board whose every action fails server-side.
    onAuthDead: handleSignOut,
  });

  const quickDayOptions = useMemo(() => getQuickDayOptions(), []);

  const [destination, setDestination] = useState<string>("");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [selectedTime, setSelectedTime] = useState<string>("");
  const [note, setNote] = useState<string>("");

  const dateRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);

  // Opens the default native Android / OS date and time picker dialogs.
  // Works reliably across mobile devices, PWAs, and desktops.
  const openNativePicker = (el: HTMLInputElement | null) => {
    if (!el) return;
    triggerHaptic(8);
    try {
      if ("showPicker" in HTMLInputElement.prototype) {
        el.showPicker();
      } else {
        el.focus();
      }
    } catch {
      el.focus();
    }
  };

  const handleDestinationChip = (dest: string) => {
    triggerHaptic(8);
    setDestination(dest);
  };

  const onSubmitWant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destination.trim() || !selectedDate) return;
    const formatted = formatLocation(destination);
    const ok = await handlePost({
      destination: formatted,
      departDate: selectedDate,
      note: note.trim() || null,
      departTime: selectedTime || null,
    });
    if (ok) {
      setDestination("");
      setSelectedDate("");
      setSelectedTime("");
      setNote("");
    }
  };

  const handleCreateThisRide = (row: RideWantRow) => {
    triggerHaptic(14);
    const isProfileComplete = Boolean(
      profile.gender && profile.display_name?.trim() && profile.reg_no?.trim()
    );
    if (!isProfileComplete) {
      setPendingAction({
        type: "create",
        prefill: {
          destination: formatLocation(row.destination_key),
          depart_date: row.depart_date,
          ...(row.first_depart_time ? { depart_time: row.first_depart_time } : {}),
        },
      });
      setShowGenderSelect(true);
      return;
    }

    setCreatePrefill({
      destination: formatLocation(row.destination_key),
      travelDate: row.depart_date,
      ...(row.first_depart_time ? { departTime: row.first_depart_time } : {}),
    });
    setView("create");
  };

  return (
    <div className="space-y-4 pb-20 pt-1">
      {/* Top Header Bar */}
      <div className="flex items-center justify-between pb-1">
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              triggerHaptic(10);
              setView("home");
            }}
            aria-label="Back to home"
            className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border ${border} ${cardBg} flex items-center justify-center active:scale-90 transition-transform shrink-0 cursor-pointer`}
          >
            <ArrowLeft size={18} />
          </button>
          <div>
            <h1 className="text-lg font-black tracking-tight leading-none">Find Co-Travellers</h1>
            <p className={`text-[11px] font-medium ${mutedText} mt-1`}>Match with students going the same way</p>
          </div>
        </div>

        <button
          onClick={() => {
            triggerHaptic(10);
            loadBoard();
          }}
          disabled={loading}
          aria-label="Refresh board"
          className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${
            isPaper
              ? "border border-[#2A2420] bg-[#FAF8F5] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : `border ${border} ${cardBg}`
          } flex items-center justify-center active:scale-90 transition-transform shrink-0 cursor-pointer`}
        >
          <RefreshCw size={15} className={loading ? (isPaper ? "animate-spin text-[#2A2420]" : isDark ? "animate-spin text-[#FFC554]" : "animate-spin text-[#881337]") : "opacity-70"} />
        </button>
      </div>

      {/* Signal Demand Form Card */}
      <div className={`p-4 ${cardBg} ${
        isPaper ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]" : `border ${border} shadow-sm`
      } rounded-[28px] space-y-3.5`}>
        <div className="flex items-center justify-between">
          <span className={`text-[11px] font-black uppercase tracking-wider ${
            isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"
          } flex items-center gap-1.5`}>
            <Navigation size={13} />
            Your Trip
          </span>
          <span className={`text-[10px] ${mutedText}`}>Name hidden; destination, date, time &amp; note visible to signed-in users</span>
        </div>

        <form onSubmit={onSubmitWant} className="space-y-3">
          {/* Quick Destination Chips */}
          <div className="flex flex-wrap gap-1.5">
            {POPULAR_DESTINATIONS.map((preset) => {
              const isSelected = destination.toLowerCase() === preset.toLowerCase();
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleDestinationChip(preset)}
                  className={`text-[11px] font-bold px-3 min-h-[44px] min-w-[44px] rounded-full transition-all cursor-pointer ${
                    isSelected
                      ? isPaper
                        ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                        : isDark
                        ? "bg-[#FFC554] text-black"
                        : "bg-[#881337] text-white"
                      : isPaper
                      ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                      : isDark
                      ? "bg-white/5 border border-white/10 hover:border-white/20 text-zinc-300"
                      : "bg-black/5 border border-black/10 hover:border-black/20 text-zinc-700"
                  }`}
                >
                  {preset.replace("Railway Station", "Stn").replace("Bus Stand", "Bus")}
                </button>
              );
            })}
          </div>

          {/* Destination Free Text Input */}
          <div className={`w-full h-11 ${cardBg} ${
            isPaper ? "border-2 border-[#2A2420] text-[#2A2420]" : `border ${border}`
          } rounded-2xl flex items-center px-3.5 gap-2.5 ${
            isPaper ? "focus-within:ring-1 focus-within:ring-[#FFC554]" : isDark ? "focus-within:border-[#FFC554]/80" : "focus-within:border-[#881337]/80"
          } transition-all`}>
            <MapPin size={16} className={isPaper ? "text-[#2A2420] shrink-0" : isDark ? "text-[#FFC554] shrink-0" : "text-[#881337] shrink-0"} />
            <input
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="Where to? (e.g. Vijayawada Station)"
              aria-label="Destination"
              className={`flex-1 bg-transparent text-sm font-semibold outline-none placeholder:font-medium ${
                isPaper ? "placeholder:text-[#5C554B]" : isDark ? "placeholder:text-zinc-400" : "placeholder:text-zinc-600"
              }`}
            />
          </div>

          {/* Travel Date — Android default date picker via native input */}
          <div className="space-y-1.5">
            <label className={`text-[10px] font-bold uppercase tracking-wider ${mutedText}`}>Travel Date (required)</label>
            <div
              onClick={() => openNativePicker(dateRef.current)}
              className={`relative w-full h-14 ${cardBg} ${
                isPaper ? "border-2 border-[#2A2420] text-[#2A2420]" : `border ${border}`
              } rounded-2xl flex items-center px-4 gap-3 ${
                isPaper ? "focus-within:ring-1 focus-within:ring-[#FFC554]" : isDark ? "focus-within:border-[#FFC554]/80" : "focus-within:border-[#881337]/80"
              } transition-all cursor-pointer select-none`}
            >
              <Calendar size={18} className={isPaper ? "text-[#2A2420] shrink-0" : isDark ? "text-[#FFC554] shrink-0" : "text-[#881337] shrink-0"} />
              <span className="flex-1 text-sm font-bold pointer-events-none" aria-hidden="true">
                {selectedDate
                  ? `${formatDepartDateLabel(selectedDate)} · ${formatDateDdMmYyyy(selectedDate)}`
                  : "Pick a date (dd/mm/yyyy)"}
              </span>
              <ChevronDown size={16} className="opacity-60 shrink-0 pointer-events-none" aria-hidden="true" />
              <input
                ref={dateRef}
                type="date"
                value={selectedDate}
                min={quickDayOptions[0]?.dateStr}
                max={getMaxTravelDateStr()}
                onClick={(e) => {
                  e.stopPropagation();
                  openNativePicker(e.currentTarget);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Tab" && e.key !== "Escape" && e.key !== "Enter") e.preventDefault();
                }}
                onChange={(e) => setSelectedDate(e.target.value)}
                aria-label="Travel date (required, dd/mm/yyyy)"
                aria-required="true"
                style={{ colorScheme: isDark ? "dark" : "light" }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-calendar-picker-indicator]:cursor-pointer"
              />
            </div>
          </div>

          {/* Travel Time — Android default time picker via native input */}
          <div className="space-y-1.5">
            <label className={`text-[10px] font-bold uppercase tracking-wider ${mutedText}`}>Travel Time (optional)</label>
            <div
              onClick={() => openNativePicker(timeRef.current)}
              className={`relative w-full h-14 ${cardBg} ${
                isPaper ? "border-2 border-[#2A2420] text-[#2A2420]" : `border ${border}`
              } rounded-2xl flex items-center px-4 gap-3 ${
                isPaper ? "focus-within:ring-1 focus-within:ring-[#FFC554]" : isDark ? "focus-within:border-[#FFC554]/80" : "focus-within:border-[#881337]/80"
              } transition-all cursor-pointer select-none`}
            >
              <Clock size={18} className={isPaper ? "text-[#2A2420] shrink-0" : isDark ? "text-[#FFC554] shrink-0" : "text-[#881337] shrink-0"} />
              <span className="flex-1 text-sm font-bold pointer-events-none" aria-hidden="true">
                {selectedTime ? formatTimeLabel(selectedTime) || selectedTime : "Pick a time"}
              </span>
              <ChevronDown size={16} className="opacity-60 shrink-0 pointer-events-none" aria-hidden="true" />
              <input
                ref={timeRef}
                type="time"
                value={selectedTime}
                onClick={(e) => {
                  e.stopPropagation();
                  openNativePicker(e.currentTarget);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Tab" && e.key !== "Escape" && e.key !== "Enter") e.preventDefault();
                }}
                onChange={(e) => setSelectedTime(e.target.value)}
                aria-label="Travel time"
                style={{ colorScheme: isDark ? "dark" : "light" }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-calendar-picker-indicator]:cursor-pointer"
              />
            </div>
          </div>

          {/* Optional Note */}
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note — anything useful"
            maxLength={120}
            aria-label="Optional note"
            className={`w-full h-11 ${cardBg} ${
              isPaper ? "border-2 border-[#2A2420] text-[#2A2420]" : `border ${border}`
            } rounded-2xl px-3.5 text-xs font-medium outline-none ${
              isPaper ? "placeholder:text-[#5C554B]" : isDark ? "placeholder:text-zinc-400" : "placeholder:text-zinc-600"
            } ${
              isPaper ? "focus:ring-1 focus:ring-[#FFC554]" : isDark ? "focus:border-[#FFC554]/80" : "focus:border-[#881337]/80"
            } transition-all`}
          />

          {/* Say what is missing before the disabled button, instead of
              leaving a greyed-out button unexplained. */}
          {!submitting && (!destination.trim() || !selectedDate) && (
            <p id="post-want-hint" role="status" className={`text-[11px] font-bold ${mutedText}`}>
              {!destination.trim() && !selectedDate
                ? "Add a destination and pick a travel date to post."
                : !destination.trim()
                ? "Add a destination to post."
                : "Pick a travel date to post — the date is required."}
            </p>
          )}

          {/* Submit Signal Button */}
          <button
            type="submit"
            disabled={submitting || !destination.trim() || !selectedDate}
            aria-describedby={!destination.trim() || !selectedDate ? "post-want-hint" : undefined}
            data-testid="post-want-btn"
            className={`w-full h-12 rounded-2xl font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer ${
              submitting || !destination.trim() || !selectedDate
                ? "opacity-40 cursor-not-allowed bg-zinc-800 text-zinc-500"
                : isPaper
                ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] hover:brightness-105 active:scale-[0.99]"
                : isDark
                ? "bg-[#FFC554] text-black hover:bg-[#FFC554]/90 active:scale-[0.99]"
                : "bg-[#881337] text-white hover:bg-[#881337]/90 active:scale-[0.99]"
            }`}
          >
            {submitting ? (
              <RefreshCw size={16} className="animate-spin" />
            ) : (
              <>
                <Plus size={16} strokeWidth={3} />
                <span>Find Co-Travellers</span>
              </>
            )}
          </button>
        </form>
      </div>

      {/* Aggregate Demand List */}
      <div className="space-y-3 pt-2">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-black uppercase tracking-wider text-zinc-400">
            Active Routes
          </span>
          <span className={`text-[11px] ${mutedText}`}>Auto-updates</span>
        </div>
        <p className={`text-[11px] px-1 ${mutedText}`}>
          Showing the 20 most-wanted routes; your own posts always show.
        </p>

        {/* Loading: labelled, not blank skeletons */}
        {loading && wants.length === 0 && (
          <div className="space-y-2.5" aria-busy="true">
            <p role="status" className={`text-center text-sm font-bold ${mutedText} py-2`}>
              Loading the co-traveller board...
            </p>
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                aria-hidden="true"
                className={`p-4 ${cardBg} border ${border} rounded-[24px] animate-pulse space-y-2`}
              >
                <div className={`h-4 w-32 rounded-md ${isPaper ? "bg-[#2A2420]/15" : isDark ? "bg-white/10" : "bg-black/10"}`} />
                <div className={`h-3 w-48 rounded-md ${isPaper ? "bg-[#2A2420]/10" : isDark ? "bg-white/5" : "bg-black/5"}`} />
              </div>
            ))}
          </div>
        )}

        {/* Empty State */}
        {!loading && wants.length === 0 && (
          <div className={`p-6 ${cardBg} border ${border} rounded-[28px] text-center space-y-3`}>
            <div className={`w-12 h-12 mx-auto rounded-full bg-white/5 border border-white/10 flex items-center justify-center ${isDark ? "text-[#FFC554]" : "text-[#881337]"}`}>
              <Users size={22} strokeWidth={1.75} />
            </div>
            <div>
              <p className="text-sm font-black tracking-tight">No co-travellers yet</p>
              <p className={`text-xs ${mutedText} mt-1 max-w-[240px] mx-auto`}>
                Post your plan — it appears on the board right away. Others join you with one tap.
              </p>
            </div>
          </div>
        )}

        {/* Active Board Rows (aggregates only; the caller's own row also
            appears while it is still solo) */}
        {wants.map((row) => {
          const displayDest = formatLocation(row.destination_key);
          const dateLabel = formatDepartDateLabel(row.depart_date);
          const timeLabel = formatTimeLabel(row.first_depart_time);
          const isHot = row.intent_count >= 4;
          // Solo groups show to everyone now; ownership changes the phrasing.
          const isSolo = row.intent_count === 1;
          const boardNote = (row.note ?? "").trim();
          // The undo guard refuses a creator delete once others have joined
          // (count > 1): disable Delete up front instead of letting the tap
          // fail server-side. Joiners can always Undo their own spot.
          const creatorDeleteBlocked =
            Boolean(row.has_mine && row.is_creator) && row.intent_count > 1;
          // Premium + minimal surface: glass gradient, hairline inner highlight,
          // deep soft shadow. Content reduced to the essentials:
          // destination · when · how many · Me too.
          const rowCardClass = isPaper
            ? `relative p-3.5 px-4 space-y-2.5 rounded-[24px] bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] transition-all`
            : isDark
            ? `relative p-3.5 px-4 space-y-2.5 rounded-[24px] bg-gradient-to-b from-white/[0.055] to-white/[0.02] ring-1 ring-inset ring-white/[0.06] transition-all border ${
                isHot
                  ? "border-[#FFC554]/35 shadow-[0_12px_36px_-14px_rgba(255,197,84,0.3),0_1px_0_0_rgba(255,255,255,0.06)_inset] hover:border-[#FFC554]/50"
                  : "border-white/10 hover:border-white/15 shadow-[0_10px_28px_-14px_rgba(0,0,0,0.55),0_1px_0_0_rgba(255,255,255,0.05)_inset]"
              }`
            : `relative p-3.5 px-4 space-y-2.5 rounded-[24px] bg-white ring-1 ring-inset ring-black/[0.03] transition-all border ${
                isHot
                  ? "border-[#881337]/30 shadow-[0_10px_28px_-12px_rgba(136,19,55,0.24)]"
                  : "border-zinc-200/80 shadow-[0_8px_24px_-12px_rgba(120,53,15,0.16)]"
              }`;

          return (
            <div
              key={`${row.destination_key}-${row.depart_date}`}
              data-testid="ride-want-card"
              className={rowCardClass}
            >
              <div className="flex items-center gap-3">
                {/* Destination marker */}
                <div className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                  isPaper
                    ? "bg-[#FFC554] border border-[#2A2420] text-[#2A2420]"
                    : isDark
                    ? "bg-white/[0.05] border border-white/10 text-[#FFC554]"
                    : "bg-black/[0.04] border border-black/10 text-[#881337]"
                }`}>
                  <MapPin size={18} strokeWidth={2.25} />
                </div>

                {/* Destination · when · how many */}
                <div className="flex-1 min-w-0">
                  {/* Destination is plain text, not a link: inherit the
                      card text colour, no underline/accent, not tappable. */}
                  <FitSingleLine
                    baseSize={17}
                    className="font-black no-underline cursor-default"
                  >
                    {displayDest}
                  </FitSingleLine>
                  <p className={`text-[13px] font-semibold mt-1 whitespace-nowrap overflow-hidden ${mutedText}`}>
                    {dateLabel}
                    {timeLabel && `${dateLabel ? " · " : ""}${timeLabel}`}
                  </p>
                  <FitSingleLine
                    baseSize={13}
                    minSize={10}
                    className={`font-bold mt-0.5 ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}`}
                  >
                    {isSolo ? (
                      row.has_mine ? (
                        <>Just you so far — others can still join</>
                      ) : (
                        <>1 student wants this — be the 2nd!</>
                      )
                    ) : (
                      <>
                        <span className="!text-[15px]">{row.intent_count}</span> students going this way
                      </>
                    )}
                  </FitSingleLine>
                </div>

                {/* Me Too / Undo / Delete Button:
                    - Creator: "Delete" button (removes their spot / plan)
                    - Joined co-passenger: "Undo" button (leaves the group)
                    - Non-joined student: "Me too!" button (joins demand)
                */}
                <button
                  onClick={() => (row.has_mine ? handleUndo(row) : handleMeToo(row))}
                  disabled={creatorDeleteBlocked}
                  data-testid="me-too-btn"
                  title={
                    creatorDeleteBlocked
                      ? "Others have joined this plan, so it can't be deleted"
                      : undefined
                  }
                  aria-label={
                    creatorDeleteBlocked
                      ? "Delete unavailable — others have joined your ride plan"
                      : row.has_mine
                      ? row.is_creator
                        ? "Delete your ride plan"
                        : "Undo your join"
                      : "Join demand"
                  }
                  className={`min-h-[44px] min-w-[44px] px-3.5 rounded-full text-xs font-bold transition-all flex items-center gap-1.5 shrink-0 ${
                    row.has_mine
                      ? row.is_creator
                        ? isPaper
                          ? "bg-red-50 border border-red-300 text-red-700 active:scale-95 cursor-pointer"
                          : isDark
                          ? "bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 active:scale-95 cursor-pointer"
                          : "bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 active:scale-95 cursor-pointer"
                        : isPaper
                        ? "bg-[#FAF8F5] border border-[#2A2420] text-[#2A2420] active:scale-95 cursor-pointer"
                        : isDark
                        ? "bg-amber-500/10 border border-amber-500/30 text-amber-300 hover:bg-amber-500/20 active:scale-95 cursor-pointer"
                        : "bg-amber-100 border border-amber-200 text-amber-800 hover:bg-amber-200 active:scale-95 cursor-pointer"
                      : isPaper
                      ? "bg-[#FFC554] border border-[#2A2420] text-[#2A2420] font-black shadow-[1px_1px_0px_#2A2420] cursor-pointer active:scale-95"
                      : isDark
                      ? "bg-white/10 hover:bg-white/15 text-white cursor-pointer active:scale-95"
                      : "bg-black/5 hover:bg-black/10 text-zinc-900 cursor-pointer active:scale-95"
                  } ${creatorDeleteBlocked ? "opacity-50 cursor-not-allowed" : ""}`}
                >
                  {row.has_mine ? (
                    row.is_creator ? (
                      <>
                        <Trash2 size={14} strokeWidth={2.5} />
                        <span>Delete</span>
                      </>
                    ) : (
                      <>
                        <Undo2 size={14} strokeWidth={2.5} />
                        <span>Undo</span>
                      </>
                    )
                  ) : (
                    <span>Me too!</span>
                  )}
                </button>
              </div>

              {/* Poster's note from the board RPC (visible to signed-in users) */}
              {boardNote && (
                <p data-testid="ride-want-note" className={`text-[12px] leading-snug break-words ${mutedText}`}>
                  <span className="font-bold">Note:</span> {boardNote}
                </p>
              )}

              {creatorDeleteBlocked && (
                <p className={`text-[11px] leading-snug ${mutedText}`}>
                  Others have joined this plan, so it can&apos;t be deleted.
                </p>
              )}

              {/* Threshold >= 4: Gold "Create this ride" CTA */}
              {isHot && (
                <button
                  onClick={() => handleCreateThisRide(row)}
                  data-testid="create-ride-btn"
                  className={`w-full h-11 min-h-[44px] rounded-2xl text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] transition-transform ${
                    isPaper
                      ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
                      : isDark
                      ? "bg-[#FFC554]/90 text-black hover:bg-[#FFC554]"
                      : "bg-[#881337] text-white hover:bg-[#881337]/90"
                  }`}
                >
                  <Plus size={13} strokeWidth={2.5} />
                  <span>Create This Ride</span>
                  <span>→</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
