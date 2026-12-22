"use client";

import React from "react";
import { Users } from "lucide-react";
import { SteeringWheelIcon, ScooterIcon, MotorcycleIcon, CarIcon } from "@/components/ui/VehicleIcons";

interface VehiclePreferencesCardProps {
  isDriver: boolean;
  setIsDriver: (val: boolean) => void;
  vehicleType: "scooter" | "bike" | "car";
  setVehicleType: (val: "scooter" | "bike" | "car") => void;
  limit: number;
  setLimit: (val: number) => void;
  isFemaleOnly: boolean;
  onToggleFemaleOnly: () => void;
  cardBg: string;
  border: string;
  mutedText: string;
  isDark: boolean;
  isPaper?: boolean;
}

/**
 * Switch with an unmistakable off state: grey/dark track, muted knob
 * on the LEFT. On: yellow track, dark knob on the right. (The
 * reference image's toggles look on while off — not copied.)
 * Visual track is 52x32; the tap area extends past it vertically.
 */
function ToggleSwitch({
  on,
  onClick,
  label,
  isDark,
  isPaper,
}: {
  on: boolean;
  onClick: (e: React.MouseEvent) => void;
  label: string;
  isDark: boolean;
  isPaper: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`relative h-8 w-[52px] shrink-0 cursor-pointer rounded-full p-1 transition-colors duration-200 after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] ${
        on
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
        aria-hidden="true"
        className={`block h-6 w-6 rounded-full shadow-md transition-transform duration-200 ${
          on
            ? "translate-x-5 bg-zinc-900"
            : isPaper
              ? "translate-x-0 bg-[#8E887F]"
              : isDark
                ? "translate-x-0 bg-zinc-500"
                : "translate-x-0 bg-white"
        }`}
      />
    </button>
  );
}

export default function VehiclePreferencesCard({
  isDriver,
  setIsDriver,
  vehicleType,
  setVehicleType,
  limit,
  setLimit,
  isFemaleOnly,
  onToggleFemaleOnly,
  cardBg,
  border,
  mutedText,
  isDark,
  isPaper = false,
}: VehiclePreferencesCardProps) {
  const cardClass = `${cardBg} ${
    isPaper
      ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
      : `border ${border}`
  } rounded-[24px]`;
  // Selected = yellow with dark text in every theme (owner reference).
  const selectedPill = isPaper
    ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
    : "bg-[#FFC554] border-[#FFC554] text-black shadow-sm";
  const idlePill = isPaper
    ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
    : `${border} ${cardBg} ${isDark ? "text-zinc-300" : "text-stone-700"}`;

  const seatButton = (n: number) => (
    <button
      key={n}
      type="button"
      aria-pressed={limit === n}
      aria-label={`${n} seats including you`}
      onClick={() => setLimit(n)}
      className={`h-12 min-h-[48px] flex-1 cursor-pointer rounded-[20px] border text-base font-black transition-all active:scale-95 ${
        limit === n ? selectedPill : idlePill
      }`}
    >
      {n}
    </button>
  );

  return (
    <>
      {/* Offering a Ride toggle card (+ vehicle pills when on) */}
      <div
        className={`space-y-2.5 p-3.5 px-4 transition-all ${cardClass} ${
          isDriver && !isPaper ? "border-[#FFC554]/50 shadow-sm" : ""
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition-colors ${
                isDriver
                  ? isPaper
                    ? "border border-[#2A2420] bg-[#FFC554] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                    : "bg-[#FFC554] text-black shadow-sm"
                  : isPaper
                    ? "border border-[#2A2420]/30 bg-[#FAF8F5] text-[#2A2420]/40"
                    : isDark
                      ? "bg-white/5 text-white/40"
                      : "bg-black/5 text-black/40"
              }`}
            >
              <SteeringWheelIcon size={20} />
            </div>
            <div className="min-w-0 space-y-0.5">
              <span className="block text-xs font-black uppercase leading-tight tracking-tight sm:text-[13px]">
                Offering a Ride
              </span>
              <p className={`text-[10px] font-bold leading-tight sm:text-[11px] ${mutedText}`}>
                Offer a lift with your vehicle
              </p>
            </div>
          </div>
          <ToggleSwitch
            on={isDriver}
            label="Offering a ride"
            isDark={isDark}
            isPaper={isPaper}
            onClick={() => {
              const next = !isDriver;
              setIsDriver(next);
              if (next) {
                if (vehicleType === "bike" || vehicleType === "scooter") setLimit(1);
                else setLimit(3);
              } else {
                setLimit(4);
              }
            }}
          />
        </div>

        {isDriver && (
          <div
            className={`flex animate-fade-in gap-2 border-t pt-2 ${
              isPaper ? "border-[#2A2420]/15" : isDark ? "border-white/5" : "border-black/5"
            }`}
          >
            {(
              [
                { type: "scooter", label: "Scooter (1)", Icon: ScooterIcon },
                { type: "bike", label: "Bike (1)", Icon: MotorcycleIcon },
                { type: "car", label: "Car (1-6)", Icon: CarIcon },
              ] as const
            ).map((v) => {
              const isSelected = vehicleType === v.type;
              return (
                <button
                  key={v.type}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    setVehicleType(v.type);
                    if (v.type === "scooter" || v.type === "bike") {
                      setLimit(1);
                    } else if (limit === 1) {
                      setLimit(3);
                    }
                  }}
                  className={`flex h-11 min-h-[44px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border text-xs transition-all active:scale-95 ${
                    isSelected ? `${selectedPill} font-black` : `${idlePill} font-bold`
                  }`}
                >
                  <v.Icon
                    size={15}
                    strokeWidth={2.2}
                    className={
                      isSelected
                        ? isPaper
                          ? "text-[#2A2420]"
                          : "text-black"
                        : isPaper
                          ? "text-[#2A2420]"
                          : isDark
                            ? "text-[#FFC554]"
                            : "text-amber-600"
                    }
                  />
                  <span className="text-[10px] font-black uppercase tracking-wider sm:text-[11px]">
                    {v.label}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Seats */}
      {isDriver && vehicleType === "car" ? (
        <div className="space-y-1.5">
          <label
            className={`ml-1 block text-[10px] font-black uppercase tracking-[0.15em] sm:text-[11px] ${mutedText}`}
          >
            Passenger seats (not including you)
          </label>
          <div className="flex gap-2">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={limit === n}
                aria-label={`${n} passenger seats`}
                onClick={() => setLimit(n)}
                className={`h-12 min-h-[48px] flex-1 cursor-pointer rounded-[20px] border text-base font-black transition-all active:scale-95 ${
                  limit === n ? selectedPill : idlePill
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      ) : isDriver && (vehicleType === "bike" || vehicleType === "scooter") ? (
        <div className={`flex items-center justify-between p-3.5 ${cardClass}`}>
          <div className="flex items-center gap-3">
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                isPaper
                  ? "border border-[#2A2420] bg-[#FFC554] text-[#2A2420]"
                  : "bg-[#FFC554]/15 text-amber-600 dark:text-[#FFC554]"
              }`}
            >
              <Users size={16} />
            </div>
            <div>
              <p className={`text-[10px] font-black uppercase tracking-wider ${mutedText}`}>
                Capacity
              </p>
              <p className="text-xs font-black sm:text-sm">1 passenger seat + you</p>
            </div>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-[10px] font-bold sm:text-[11px] ${
              isPaper
                ? "border border-[#2A2420] bg-[#FAF8F5] text-[#2A2420]"
                : isDark
                  ? "border border-[#FFC554]/20 bg-[#FFC554]/10 text-[#FFC554]"
                  : "border border-amber-600/30 bg-amber-500/10 text-amber-700"
            }`}
          >
            Driver + 1 Rider
          </span>
        </div>
      ) : !isDriver ? (
        <div className="space-y-1.5">
          {/* One seats label only — no duplicate "N people total" text. */}
          <label
            className={`ml-1 block text-[10px] font-black uppercase tracking-[0.15em] sm:text-[11px] ${mutedText}`}
          >
            Seats (including you)
          </label>
          <div className="space-y-2">
            <div className="flex gap-2">{[2, 3, 4, 5, 6].map(seatButton)}</div>
            <div className="flex gap-2 px-3 sm:px-4">{[7, 8, 9, 10].map(seatButton)}</div>
          </div>
        </div>
      ) : null}

      {/* Female Only toggle card */}
      <div
        onClick={onToggleFemaleOnly}
        className={`flex cursor-pointer items-center justify-between gap-3 p-3 px-4 transition-all active:scale-[0.99] ${cardClass} ${
          isFemaleOnly && !isPaper ? "border-[#FFC554]/60" : ""
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              isFemaleOnly
                ? isPaper
                  ? "border border-[#2A2420] bg-[#FFC554] text-[#2A2420]"
                  : "bg-[#FFC554] text-black"
                : isPaper
                  ? "border border-[#2A2420]/30 bg-[#FAF8F5] text-[#2A2420]/40"
                  : isDark
                    ? "bg-white/5 text-white/40"
                    : "bg-black/5 text-black/40"
            }`}
          >
            <Users size={17} strokeWidth={2.5} />
          </div>
          <div className="min-w-0">
            <span className="text-xs font-black uppercase tracking-tight sm:text-[13px]">
              Female Only
            </span>
            <p className={`text-[10px] font-semibold leading-tight ${mutedText}`}>
              Visible to self-reported female members only
            </p>
            {isFemaleOnly && (
              <p
                className={`mt-1 animate-fade-in text-[9px] font-medium leading-tight ${
                  isPaper ? "text-[#6B6660]" : isDark ? "text-amber-200/80" : "text-amber-700"
                }`}
              >
                Gender is self-reported, editable in Profile, shown to co-riders, and not
                verified by Loop.
              </p>
            )}
          </div>
        </div>
        <ToggleSwitch
          on={isFemaleOnly}
          label="Female only"
          isDark={isDark}
          isPaper={isPaper}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFemaleOnly();
          }}
        />
      </div>
    </>
  );
}
