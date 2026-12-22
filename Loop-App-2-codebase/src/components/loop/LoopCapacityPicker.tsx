"use client";

import React from "react";
import { haptic } from "@/lib/haptics";

interface LoopCapacityPickerProps {
  isDriverOffering?: boolean | null;
  /** Existing vehicle (not editable); only shapes the seat picker. */
  vehicleType: "scooter" | "bike" | "car";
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
      {/* Available Seats / Limit */}
      {isDriverOffering && vehicleType === "car" ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between ml-1">
            <label className={`text-[10px] uppercase font-black ${mutedText} tracking-[0.15em]`}>
              Passenger seats (not including you)
            </label>
            <span className={`text-[10px] font-bold ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#8A5A00]"}`}>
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
                          : "bg-[#FFC554] border-[#8A5A00] text-black shadow-sm"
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
                : "text-[#8A5A00] bg-[#FFC554]/10 border border-[#8A5A00]/25"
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
              <span className={`text-[9px] ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#8A5A00]"} font-bold`}>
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
                          : "bg-[#FFC554] border-[#8A5A00] text-black shadow-sm"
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
                          : "bg-[#FFC554] border-[#8A5A00] text-black shadow-sm"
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
