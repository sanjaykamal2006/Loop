"use client";

import React from "react";
import { Receipt, Check, X } from "lucide-react";
import { SteeringWheelIcon } from "@/components/ui/VehicleIcons";
import type { Loop, ThemeClasses } from "@/lib/types";
import { splitFareLabel } from "@/lib/fareSplit";

interface FareSplitterCardProps {
  loop: Loop;
  isCreator: boolean;
  isPast: boolean;
  /** Fare entry after the trip: defaults to !isPast; details passes true unless cancelled. */
  canEditFare?: boolean;
  memberCount: number;
  fareInput: string;
  setFareInput: (val: string) => void;
  isEditingFare: boolean;
  setIsEditingFare: (editing: boolean) => void;
  onSaveFare: () => void;
  theme: ThemeClasses;
}

export function FareSplitterCard({
  loop,
  isCreator,
  isPast,
  canEditFare,
  memberCount,
  fareInput,
  setFareInput,
  isEditingFare,
  setIsEditingFare,
  onSaveFare,
  theme,
}: FareSplitterCardProps) {
  const { isDark, isPaper, bg, border, cardBg, mutedText } = theme;
  const fareEditable = canEditFare ?? !isPast;

  if (loop.is_driver_offering) {
    return (
      <div className={`p-4 ${cardBg} ${
        isPaper
          ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
          : isDark
          ? "border border-[#FFC554]/30"
          : "border border-[#881337]/30"
      } rounded-[28px] flex items-center justify-between shadow-sm`}>
        <div className="flex items-center gap-3">
          <div className={`w-10 h-10 rounded-2xl ${
            isPaper
              ? "bg-[#FFC554] border border-[#2A2420] text-[#2A2420]"
              : isDark
              ? "bg-[#FFC554]/15 border border-[#FFC554]/25 text-[#FFC554]"
              : "bg-[#881337]/10 border border-[#881337]/20 text-[#881337]"
          } flex items-center justify-center shrink-0`}>
            <SteeringWheelIcon size={20} />
          </div>
          <div>
            <p className={`text-[9px] font-black ${mutedText} uppercase tracking-wider`}>Student Driver</p>
            <h4 className={`font-black text-sm uppercase ${
              isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"
            }`}>
              Personal {loop.vehicle_type || "Vehicle"} Drop
            </h4>
          </div>
        </div>
        <span className={`text-[9px] font-black ${
          isPaper
            ? "text-[#2A2420] bg-[#FAF8F5] border border-[#2A2420]"
            : isDark
            ? "text-[#FFC554] bg-[#FFC554]/10 border border-[#FFC554]/25"
            : "text-[#881337] bg-[#881337]/10 border border-[#881337]/25"
        } px-2.5 py-1 rounded-full uppercase tracking-wider`}>
          Coordinate in chat
        </span>
      </div>
    );
  }

  return (
    <div className={`p-4 ${cardBg} ${
      isPaper ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]" : `border ${border}`
    } rounded-[28px] space-y-3`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Receipt size={14} className={mutedText} strokeWidth={2.5} />
          <p className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>Fare Splitter</p>
        </div>
        {isCreator && !isEditingFare && fareEditable && (
          <button
            type="button"
            onClick={() => setIsEditingFare(true)}
            className={`text-[10px] font-black ${
              isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"
            } uppercase tracking-wider active:scale-95 cursor-pointer`}
          >
            {loop.total_fare ? "Edit Fare" : "Set Fare"}
          </button>
        )}
      </div>

      {isEditingFare && fareEditable ? (
        <div className="flex items-center gap-2">
          <div className={`flex-1 flex items-center h-10 ${bg} border ${border} rounded-[16px] px-3`}>
            <span className={`font-black ${mutedText} mr-2`}>₹</span>
            <input
              aria-label="Total fare in rupees"
              type="number"
              value={fareInput} 
              onChange={e => setFareInput(e.target.value)} 
              placeholder="Total Fare"
              className="flex-1 bg-transparent text-sm font-bold outline-none"
              autoFocus
            />
          </div>
          <button
            type="button"
            aria-label="Save fare"
            onClick={onSaveFare}
            className="min-w-[44px] min-h-[44px] bg-green-500/10 text-green-500 flex items-center justify-center rounded-[16px] active:scale-95 cursor-pointer"
          >
            <Check size={16} strokeWidth={3} />
          </button>
          <button
            type="button"
            aria-label="Cancel fare editing"
            onClick={() => setIsEditingFare(false)}
            className={`min-w-[44px] min-h-[44px] ${cardBg} border border-red-500/20 text-red-500 flex items-center justify-center rounded-[16px] active:scale-95 cursor-pointer`}
          >
            <X size={16} strokeWidth={3} />
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between w-full">
          <div>
            <p className={`text-[9px] font-bold ${mutedText} uppercase tracking-wider`}>Total Fare</p>
            <h3 className="font-black text-lg">
              {loop.total_fare ? `₹${loop.total_fare}` : "Not Set"}
            </h3>
          </div>
          
          <div className="text-right">
            <p className={`text-[9px] font-bold ${mutedText} uppercase tracking-wider`}>Split Estimate (Per Person)</p>
            <h3 className={`font-black text-lg ${isPaper ? "text-[#2A2420]" : "text-[#FFC554]"}`}>
              {loop.total_fare ? splitFareLabel(loop.total_fare, memberCount) : "—"}
            </h3>
          </div>
        </div>
      )}
      {loop.total_fare ? (
        <p className={`text-[10px] font-semibold ${mutedText}`}>
          Estimate only — shares add up exactly to the total. Loop doesn&apos;t track payments; settle between yourselves (UPI/cash).
        </p>
      ) : null}
    </div>
  );
}
