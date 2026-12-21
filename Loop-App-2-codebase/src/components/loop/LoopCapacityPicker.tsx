"use client";

import React from "react";
import { ScooterIcon, MotorcycleIcon, CarIcon } from "@/components/ui/VehicleIcons";
import { haptic } from "@/lib/haptics";

interface LoopCapacityPickerProps {
  isDriverOffering?: boolean | null;
  vehicleType: "scooter" | "bike" | "car";
  setVehicleType: (v: "scooter" | "bike" | "car") => void;
  limit: number;
  setLimit: (n: number) => void;
  minPassengerSeats: number;
  minAllowedSeats: number;
  currentMemberCount: number;
  theme: {
    isDark: boolean;
    isPaper?: boolean;
    bg: string;
    border: string;
    mutedText: string;
  };
}

export function LoopCapacityPicker({
  isDriverOffering,
  vehicleType,
  setVehicleType,
  limit,
  setLimit,
  minPassengerSeats,
  minAllowedSeats,
  currentMemberCount,
  theme,
}: LoopCapacityPickerProps) {
  const { isDark, isPaper, bg, border, mutedText } = theme;

  return (
    <div className="space-y-3">
      {/* Student Driver Vehicle Selection (if offering ride) */}
      {isDriverOffering && (
        <div className="space-y-1.5">
          <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em] ml-1`}>
            Vehicle
          </label>
          <div className="flex gap-1.5">
            {(
              [
                { type: "scooter", label: "Scooter", Icon: ScooterIcon },
                { type: "bike", label: "Bike", Icon: MotorcycleIcon },
                { type: "car", label: "Car", Icon: CarIcon },
              ] as const
            ).map((v) => {
              const isSelected = vehicleType === v.type;
              // Two-wheelers fit driver + 1: switching to one with more
              // members already joined would strand riders over capacity.
              const cannotFitMembers =
                (v.type === "scooter" || v.type === "bike") && currentMemberCount > 2;
              return (
                <button
                  key={v.type}
                  type="button"
                  disabled={cannotFitMembers}
                  aria-label={
                    cannotFitMembers
                      ? `${v.label} unavailable: ${currentMemberCount} members already joined`
                      : v.label
                  }
                  onClick={() => {
                    haptic.selection();
                    setVehicleType(v.type);
                    if (v.type === "scooter" || v.type === "bike") {
                      setLimit(1);
                    } else if (limit === 1) {
                      setLimit(3);
                    }
                  }}
                  className={`flex-1 h-8 rounded-xl border flex items-center justify-center gap-1.5 active:scale-95 transition-all text-xs cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                    isSelected
                      ? isPaper
                        ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] font-black shadow-[1px_1px_0px_#2A2420]"
                        : isDark
                        ? "bg-[#FFC554] border-[#FFC554] text-black font-black shadow-sm"
                        : "bg-[#881337] border-[#881337] text-white font-black shadow-sm"
                      : isPaper
                      ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420] font-bold"
                      : `${bg} ${border} ${mutedText} font-bold`
                  }`}
                >
                  <v.Icon
                    size={14}
                    strokeWidth={2.2}
                    className={
                      isSelected
                        ? isPaper
                          ? "text-[#2A2420]"
                          : isDark
                          ? "text-black"
                          : "text-white"
                        : isPaper
                        ? "text-[#2A2420]"
                        : isDark
                        ? "text-[#FFC554]"
                        : "text-[#881337]"
                    }
                  />
                  <span className="text-[10px] font-black uppercase">{v.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Available Seats / Limit */}
      {isDriverOffering && vehicleType === "car" ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between ml-1">
            <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em]`}>
              Passenger seats (not including you)
            </label>
            <span className={`text-[10px] font-bold ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}`}>
              {limit} {limit === 1 ? "passenger" : "passengers"} + you driving
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              {[1, 2, 3, 4, 5, 6].map((n) => {
                const isDisabled = n < minPassengerSeats;
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={isDisabled}
                    onClick={() => {
                      haptic.medium();
                      setLimit(n);
                    }}
                    className={`flex-1 h-9 rounded-xl border font-black text-xs active:scale-95 transition-all cursor-pointer ${
                      limit === n
                        ? isPaper
                          ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                          : isDark
                          ? "bg-[#FFC554] border-[#FFC554] text-black shadow-sm"
                          : "bg-[#881337] border-[#881337] text-white shadow-sm"
                        : isDisabled
                        ? isPaper
                          ? "opacity-25 cursor-not-allowed border-[#2A2420]/15"
                          : "opacity-25 cursor-not-allowed border-white/5"
                        : isPaper
                        ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                        : `${border} ${bg} ${mutedText}`
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : isDriverOffering && (vehicleType === "bike" || vehicleType === "scooter") ? (
        <div className={`p-3 ${bg} ${
          isPaper ? "border-2 border-[#2A2420] shadow-[1px_1px_0px_#2A2420]" : `border ${border}`
        } rounded-[18px] flex items-center justify-between`}>
          <div>
            <p className={`text-[10px] uppercase font-black ${mutedText} tracking-wider`}>Capacity</p>
            <p className="text-xs font-black">1 passenger seat + you</p>
          </div>
          <span
            className={`text-[10px] font-bold ${
              isPaper
                ? "text-[#2A2420] bg-[#FAF8F5] border border-[#2A2420]"
                : isDark
                ? "text-[#FFC554] bg-[#FFC554]/10 border border-[#FFC554]/20"
                : "text-[#881337] bg-[#881337]/10 border border-[#881337]/25"
            } px-2.5 py-1 rounded-full`}
          >
            Driver + 1 Rider
          </span>
        </div>
      ) : !isDriverOffering ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between ml-1">
            <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em]`}>
              Seats (including you)
            </label>
            {currentMemberCount > 1 && (
              <span className={`text-[9px] ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"} font-bold`}>
                Min {minAllowedSeats} (Joined: {currentMemberCount})
              </span>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              {[2, 3, 4, 5, 6].map((n) => {
                const isDisabled = n < minAllowedSeats;
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={isDisabled}
                    onClick={() => {
                      haptic.medium();
                      setLimit(n);
                    }}
                    className={`flex-1 h-9 rounded-xl border font-black text-xs active:scale-95 transition-all cursor-pointer ${
                      limit === n
                        ? isPaper
                          ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                          : isDark
                          ? "bg-[#FFC554] border-[#FFC554] text-black shadow-sm"
                          : "bg-[#881337] border-[#881337] text-white shadow-sm"
                        : isDisabled
                        ? isPaper
                          ? "opacity-25 cursor-not-allowed border-[#2A2420]/15"
                          : "opacity-25 cursor-not-allowed border-white/5"
                        : isPaper
                        ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                        : `${border} ${bg} ${mutedText}`
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </div>

            <div className="flex gap-1.5">
              {[7, 8, 9, 10].map((n) => {
                const isDisabled = n < minAllowedSeats;
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={isDisabled}
                    onClick={() => {
                      haptic.medium();
                      setLimit(n);
                    }}
                    className={`flex-1 h-9 rounded-xl border font-black text-xs active:scale-95 transition-all cursor-pointer ${
                      limit === n
                        ? isPaper
                          ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                          : isDark
                          ? "bg-[#FFC554] border-[#FFC554] text-black shadow-sm"
                          : "bg-[#881337] border-[#881337] text-white shadow-sm"
                        : isDisabled
                        ? isPaper
                          ? "opacity-25 cursor-not-allowed border-[#2A2420]/15"
                          : "opacity-25 cursor-not-allowed border-white/5"
                        : isPaper
                        ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                        : `${border} ${bg} ${mutedText}`
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
