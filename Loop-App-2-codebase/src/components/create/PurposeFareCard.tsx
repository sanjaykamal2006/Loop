"use client";

import React from "react";
import { Tag, Receipt } from "lucide-react";
import { AutoRickshawIcon, CarIcon, MotorcycleIcon, ScooterIcon } from "@/components/ui/VehicleIcons";

export type PreferredVehicle = "auto" | "car" | "bike" | "scooter" | null;

interface PurposeFareCardProps {
  purpose: string;
  setPurpose: (val: string) => void;
  fare: string;
  setFare: (val: string) => void;
  preferredVehicle: PreferredVehicle;
  setPreferredVehicle: (val: PreferredVehicle) => void;
  isDriver: boolean;
  isReturnTrip: boolean;
  purposeError?: string;
  fareError?: string;
  cardBg: string;
  border: string;
  mutedText: string;
  isDark: boolean;
  isPaper?: boolean;
}

/**
 * Purpose / preferred vehicle / expected fare for a pooled ride.
 * All three are optional and stored on the loops row (purpose,
 * vehicle_type, total_fare) so riders can search, filter and decide
 * before joining. A driver offering their own vehicle picks it in
 * VehiclePreferencesCard instead, and fare-splitting does not apply.
 */
export default function PurposeFareCard({
  purpose,
  setPurpose,
  fare,
  setFare,
  preferredVehicle,
  setPreferredVehicle,
  isDriver,
  isReturnTrip,
  purposeError,
  fareError,
  cardBg,
  border,
  mutedText,
  isDark,
  isPaper = false,
}: PurposeFareCardProps) {
  const inputClass = (hasError: boolean) =>
    `w-full h-11 rounded-[16px] px-3.5 text-sm font-bold outline-none transition-colors ${
      isPaper
        ? "bg-[#FAF8F5] text-[#2A2420] placeholder:text-[#8E887F]"
        : isDark
        ? "bg-white/5 text-white placeholder:text-zinc-500"
        : "bg-black/[0.04] text-zinc-900 placeholder:text-stone-500"
    } border ${hasError ? "border-red-500 ring-1 ring-red-500/60" : isPaper ? "border-[#2A2420]/30" : border}`;

  const chipClass = (active: boolean) =>
    `flex-1 min-h-[40px] rounded-xl border flex items-center justify-center gap-1.5 active:scale-95 transition-all cursor-pointer text-[10px] sm:text-[11px] font-black uppercase tracking-wider ${
      active
        ? isPaper
          ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420]"
          : isDark
          ? "bg-[#FFC554] border-[#FFC554] text-black"
          : "bg-[#881337] border-[#881337] text-white"
        : isPaper
        ? "bg-[#FAF8F5] border-[#2A2420]/30 text-[#2A2420]"
        : `${cardBg} ${border} ${isDark ? "text-zinc-300" : "text-stone-700"}`
    }`;

  return (
    <div
      className={`p-4 ${cardBg} ${
        isPaper ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]" : `border ${border}`
      } rounded-[24px] space-y-3.5`}
    >
      {/* Purpose */}
      <div className="space-y-1.5" data-create-field="purpose">
        <label
          htmlFor="create-purpose"
          className={`text-[10px] sm:text-[11px] uppercase font-black ${mutedText} tracking-[0.15em] flex items-center gap-1.5`}
        >
          <Tag size={12} /> Purpose <span className="normal-case font-bold tracking-normal">(optional)</span>
        </label>
        {isReturnTrip ? (
          <p className={`text-xs font-bold ${mutedText}`}>
            Return ride — shown as a return ride to you; riders see the route and schedule.
          </p>
        ) : (
          <>
            <input
              id="create-purpose"
              value={purpose}
              maxLength={64}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="e.g. Train, flight, exam, shopping"
              aria-invalid={Boolean(purposeError)}
              aria-describedby={purposeError ? "create-purpose-error" : undefined}
              className={inputClass(Boolean(purposeError))}
            />
            {purposeError && (
              <p id="create-purpose-error" role="alert" className="text-[11px] font-bold text-red-500">
                {purposeError}
              </p>
            )}
            <p className={`text-[10px] font-medium ${mutedText}`}>
              Shown on the ride card and searchable — helps the right people find your ride.
            </p>
          </>
        )}
      </div>

      {!isDriver && (
        <>
          {/* Preferred vehicle to share */}
          <div className="space-y-1.5" data-create-field="vehicle">
            <span className={`text-[10px] sm:text-[11px] uppercase font-black ${mutedText} tracking-[0.15em] block`}>
              Vehicle to share <span className="normal-case font-bold tracking-normal">(optional)</span>
            </span>
            <div className="flex gap-1.5" role="group" aria-label="Preferred vehicle">
              <button type="button" aria-pressed={preferredVehicle === null} onClick={() => setPreferredVehicle(null)} className={chipClass(preferredVehicle === null)}>
                Any
              </button>
              {(
                [
                  { value: "auto", label: "Auto", Icon: AutoRickshawIcon },
                  { value: "car", label: "Cab", Icon: CarIcon },
                  { value: "bike", label: "Bike", Icon: MotorcycleIcon },
                  { value: "scooter", label: "Scooter", Icon: ScooterIcon },
                ] as const
              ).map((v) => (
                <button
                  key={v.value}
                  type="button"
                  aria-pressed={preferredVehicle === v.value}
                  onClick={() => setPreferredVehicle(preferredVehicle === v.value ? null : v.value)}
                  className={chipClass(preferredVehicle === v.value)}
                >
                  <v.Icon size={14} strokeWidth={2.2} />
                  {v.label}
                </button>
              ))}
            </div>
          </div>

          {/* Expected total fare */}
          <div className="space-y-1.5" data-create-field="fare">
            <label
              htmlFor="create-fare"
              className={`text-[10px] sm:text-[11px] uppercase font-black ${mutedText} tracking-[0.15em] flex items-center gap-1.5`}
            >
              <Receipt size={12} /> Expected total fare <span className="normal-case font-bold tracking-normal">(optional)</span>
            </label>
            <div className="relative">
              <span className={`absolute left-3.5 top-1/2 -translate-y-1/2 font-black ${mutedText}`}>₹</span>
              <input
                id="create-fare"
                type="number"
                inputMode="numeric"
                min={0}
                max={20000}
                value={fare}
                onChange={(e) => setFare(e.target.value)}
                placeholder="e.g. 300"
                aria-invalid={Boolean(fareError)}
                aria-describedby={fareError ? "create-fare-error" : undefined}
                className={`${inputClass(Boolean(fareError))} pl-8`}
              />
            </div>
            {fareError ? (
              <p id="create-fare-error" role="alert" className="text-[11px] font-bold text-red-500">
                {fareError}
              </p>
            ) : (
              <p className={`text-[10px] font-medium ${mutedText}`}>
                The whole ride&apos;s fare, split between everyone including you. You can change it later on the ride page.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
