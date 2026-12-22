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
  return (
    <>
      {/* Offering a Ride Toggle Card with Compact Vehicle Pills */}
      <div
        className={`p-3.5 px-4 ${cardBg} ${
          isPaper
            ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
            : `border ${border}`
        } rounded-[24px] space-y-2.5 transition-all ${
          isDriver ? (isPaper ? "" : isDark ? "border-[#FFC554]/50 shadow-sm" : "border-[#881337]/40 shadow-sm") : ""
        }`}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3.5">
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center transition-colors shrink-0 ${
                isDriver
                  ? isPaper
                    ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                    : isDark
                    ? "bg-[#FFC554] text-black shadow-sm"
                    : "bg-[#881337] text-white shadow-sm"
                  : isPaper
                  ? "bg-[#FAF8F5] text-[#2A2420]/40 border border-[#2A2420]/30"
                  : isDark
                  ? "bg-white/5 text-white/40"
                  : "bg-black/5 text-black/40"
              }`}
            >
              <SteeringWheelIcon size={20} />
            </div>
            <div className="space-y-0.5">
              <span className="text-xs sm:text-[13px] font-black tracking-tight uppercase block leading-tight">
                Offering a Ride
              </span>
              <p className={`text-[10px] sm:text-[11px] font-bold ${mutedText} leading-tight`}>
                Offer a lift with your vehicle
              </p>
            </div>
          </div>
          <button
            type="button"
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
            className={`relative w-12 h-7 rounded-full p-0.5 transition-colors duration-200 shrink-0 cursor-pointer after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] ${
              isDriver
                ? isPaper
                  ? "bg-[#FFC554] border border-[#2A2420]"
                  : isDark
                  ? "bg-[#FFC554]"
                  : "bg-[#881337]"
                : isPaper
                ? "bg-[#EFE8D8] border border-[#2A2420]/30"
                : isDark
                ? "bg-zinc-800"
                : "bg-zinc-300"
            }`}
            role="switch"
            aria-checked={isDriver}
            aria-label="Offering a ride"
          >
            <div
              className={`w-6 h-6 rounded-full shadow-md transition-transform duration-200 ${
                isPaper
                  ? isDriver
                    ? "bg-[#2A2420]"
                    : "bg-[#8E887F]"
                  : "bg-white"
              } ${
                isDriver ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Compact 1-Row Vehicle Selection Pills */}
        {isDriver && (
          <div className={`pt-2 border-t ${isPaper ? "border-[#2A2420]/15" : "border-white/5"} flex gap-2 animate-fade-in`}>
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
                  className={`flex-1 h-11 min-h-[44px] rounded-xl border flex items-center justify-center gap-1.5 active:scale-95 transition-all text-xs cursor-pointer ${
                    isSelected
                      ? isPaper
                        ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420] font-black"
                        : isDark
                        ? "bg-[#FFC554] border-[#FFC554] text-black shadow-sm font-black"
                        : "bg-[#881337] border-[#881337] text-white shadow-sm font-black"
                      : isPaper
                      ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420] font-bold"
                      : `${cardBg} ${border} ${isDark ? "text-zinc-300" : "text-stone-700"} font-bold`
                  }`}
                >
                  <v.Icon
                    size={15}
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
                  <span className="text-[10px] sm:text-[11px] font-black uppercase tracking-wider">{v.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Available Seats / Capacity */}
      {isDriver && vehicleType === "car" ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between ml-1">
            <label className={`text-[10px] sm:text-[11px] uppercase font-black ${mutedText} tracking-[0.15em]`}>
              Passenger seats (not including you)
            </label>
            <span className={`text-[11px] font-bold ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}`}>
              {limit} {limit === 1 ? "passenger" : "passengers"} + you driving
            </span>
          </div>
          <div className="flex gap-2">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={limit === n}
                onClick={() => setLimit(n)}
                className={`flex-1 h-11 sm:h-12 rounded-2xl border font-black text-sm sm:text-base active:scale-95 transition-all cursor-pointer ${
                  limit === n
                    ? isPaper
                      ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                      : isDark
                      ? "bg-[#FFC554] border-[#FFC554] text-black shadow-sm"
                      : "bg-[#881337] border-[#881337] text-white shadow-sm"
                    : isPaper
                    ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                    : `${border} ${cardBg} ${isDark ? "text-zinc-300" : "text-stone-700"}`
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      ) : isDriver && (vehicleType === "bike" || vehicleType === "scooter") ? (
        <div className={`p-3.5 ${cardBg} ${
          isPaper
            ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
            : `border ${border}`
        } rounded-[20px] flex items-center justify-between`}>
          <div className="flex items-center gap-3">
            <div
              className={`w-8 h-8 rounded-xl ${
                isPaper
                  ? "bg-[#FFC554] border border-[#2A2420] text-[#2A2420]"
                  : isDark
                  ? "bg-[#FFC554]/15 text-[#FFC554]"
                  : "bg-[#881337]/10 text-[#881337]"
              } flex items-center justify-center shrink-0`}
            >
              <Users size={16} />
            </div>
            <div>
              <p className={`text-[10px] uppercase font-black ${mutedText} tracking-wider`}>Capacity</p>
              <p className="text-xs sm:text-sm font-black">1 passenger seat + you</p>
            </div>
          </div>
          <span
            className={`text-[10px] sm:text-[11px] font-bold ${
              isPaper
                ? "text-[#2A2420] bg-[#FAF8F5] border border-[#2A2420]"
                : isDark
                ? "text-[#FFC554] bg-[#FFC554]/10 border border-[#FFC554]/20"
                : "text-[#881337] bg-[#881337]/10 border border-[#881337]/25"
            } px-3 py-1 rounded-full`}>
            Driver + 1 Rider
          </span>
        </div>
      ) : !isDriver ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between ml-1">
            <label className={`text-[10px] sm:text-[11px] uppercase font-black ${mutedText} tracking-[0.15em]`}>
              Seats (including you)
            </label>
            <span className={`text-[11px] font-bold ${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}`}>
              {limit} people total, including you
            </span>
          </div>
          <div className="space-y-2">
            <div className="flex gap-2">
              {[2, 3, 4, 5, 6].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={limit === n}
                  onClick={() => setLimit(n)}
                  className={`flex-1 h-11 sm:h-12 rounded-2xl border font-black text-sm sm:text-base active:scale-95 transition-all cursor-pointer ${
                    limit === n
                      ? isPaper
                        ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                        : isDark
                        ? "bg-[#FFC554] border-[#FFC554] text-black shadow-sm"
                        : "bg-[#881337] border-[#881337] text-white shadow-sm"
                      : isPaper
                      ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                      : `${border} ${cardBg} ${isDark ? "text-zinc-300" : "text-stone-700"}`
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
            <div className="flex gap-2 px-3 sm:px-4">
              {[7, 8, 9, 10].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={limit === n}
                  onClick={() => setLimit(n)}
                  className={`flex-1 h-11 sm:h-12 rounded-2xl border font-black text-sm sm:text-base active:scale-95 transition-all cursor-pointer ${
                    limit === n
                      ? isPaper
                        ? "bg-[#FFC554] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                        : isDark
                        ? "bg-[#FFC554] border-[#FFC554] text-black shadow-sm"
                        : "bg-[#881337] border-[#881337] text-white shadow-sm"
                      : isPaper
                      ? "bg-[#FAF8F5] border border-[#2A2420]/30 text-[#2A2420]"
                      : `${border} ${cardBg} ${isDark ? "text-zinc-300" : "text-stone-700"}`
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* Female Only Option */}
      <div
        onClick={onToggleFemaleOnly}
        className={`flex items-center justify-between p-3 px-4 ${cardBg} ${
          isPaper
            ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
            : `border ${border}`
        } rounded-[22px] cursor-pointer active:scale-[0.99] transition-all ${
          isFemaleOnly ? (isPaper ? "border-pink-500" : "border-pink-500/50") : ""
        }`}
      >
        <div className="flex items-center gap-3">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center ${
              isFemaleOnly ? "bg-pink-500 text-white" : isDark ? "bg-white/5 text-white/40" : "bg-black/5 text-black/40"
            }`}
          >
            <Users size={17} strokeWidth={2.5} />
          </div>
          <div>
            <span className="text-xs sm:text-[13px] font-black tracking-tight uppercase">Female Only</span>
            <p className={`text-[10px] font-bold ${mutedText}`}>Visible to self-reported female members only</p>
            {isFemaleOnly && (
              <p className="text-[9px] text-pink-400 font-medium leading-tight mt-1 animate-fade-in">
                Gender is self-reported, editable in Profile, shown to co-riders, and not verified by Loop.
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFemaleOnly();
          }}
          className={`relative w-12 h-7 rounded-full p-0.5 transition-colors duration-200 shrink-0 cursor-pointer after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] ${
            isFemaleOnly ? "bg-pink-500" : isDark ? "bg-zinc-800" : "bg-zinc-300"
          }`}
          role="switch"
          aria-checked={isFemaleOnly}
          aria-label="Female only"
        >
          <div
            className={`w-6 h-6 rounded-full bg-white shadow-md transition-transform duration-200 ${
              isFemaleOnly ? "translate-x-5" : "translate-x-0"
            }`}
          />
        </button>
      </div>
    </>
  );
}
