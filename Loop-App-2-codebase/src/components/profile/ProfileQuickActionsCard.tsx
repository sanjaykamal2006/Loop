"use client";

import React, { useState } from "react";
import { History, ShieldCheck, Bell, ChevronRight, Download } from "lucide-react";
import { triggerHaptic } from "@/lib/haptics";
import type { AppTheme } from "@/lib/types";
import ExpectedFaresModal from "@/components/sections/ExpectedFaresModal";

interface ProfileQuickActionsCardProps {
  onNavigate: (view: "past-loops" | "trusted-vehicles") => void;
  notifEnabled: boolean;
  notifBusy?: boolean;
  onToggleNotifications: () => Promise<void>;
  onTestAlert: (e: React.MouseEvent) => Promise<void>;
  onExportData?: () => Promise<void>;
  exportBusy?: boolean;
  toggleTheme?: () => void;
  setTheme?: (theme: AppTheme) => void;
  activeTheme?: AppTheme;
  cardBg: string;
  border: string;
  isDark: boolean;
  isPaper?: boolean;
}

export default function ProfileQuickActionsCard({
  onNavigate,
  notifEnabled,
  notifBusy = false,
  onToggleNotifications,
  onTestAlert,
  onExportData,
  exportBusy = false,
  cardBg,
  border,
  isDark,
  isPaper = false,
}: ProfileQuickActionsCardProps) {
  // Expected fares get a visible entry point here (previously only a small
  // pill inside Trusted Drivers, where nobody found them).
  const [showFares, setShowFares] = useState(false);
  return (
    <>
    <div
      className={`${cardBg} ${
        isPaper
          ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
          : `border ${border} shadow-sm`
      } rounded-[24px] overflow-hidden divide-y ${
        isPaper
          ? "divide-[#2A2420]/15"
          : isDark
          ? "divide-white/5"
          : "divide-black/5"
      }`}
    >
      {/* My Rides */}
      <button
        onClick={() => onNavigate("past-loops")}
        className="w-full px-4.5 py-3.5 sm:py-4 flex items-center justify-between hover:bg-white/5 active:bg-white/10 transition-colors text-left cursor-pointer"
      >
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-purple-500/15 flex items-center justify-center text-purple-400 shrink-0">
            <History size={18} strokeWidth={2.5} />
          </div>
          <span className={`text-[13px] sm:text-sm font-bold ${isDark ? "text-white" : "text-zinc-900"}`}>
            My Rides
          </span>
        </div>
        <ChevronRight size={16} className="opacity-40" />
      </button>

      {/* Trusted Drivers */}
      <button
        onClick={() => {
          triggerHaptic(10);
          onNavigate("trusted-vehicles");
        }}
        className="w-full px-4.5 py-3.5 sm:py-4 flex items-center justify-between hover:bg-white/5 active:bg-white/10 transition-colors text-left cursor-pointer"
      >
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-blue-500/15 flex items-center justify-center text-blue-400 shrink-0">
            <ShieldCheck size={18} strokeWidth={2.5} />
          </div>
          <span className={`text-[13px] sm:text-sm font-bold ${isDark ? "text-white" : "text-zinc-900"}`}>
            Trusted Drivers
          </span>
        </div>
        <ChevronRight size={16} className="opacity-40" />
      </button>

      {/* Expected Fares */}
      <button
        onClick={() => {
          triggerHaptic(10);
          setShowFares(true);
        }}
        aria-label="Open expected campus fares"
        className="w-full px-4.5 py-3.5 sm:py-4 flex items-center justify-between hover:bg-white/5 active:bg-white/10 transition-colors text-left cursor-pointer"
      >
        <div className="flex items-center gap-3">
          <div aria-hidden="true" className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-500 shrink-0 text-base font-black">
            ₹
          </div>
          <span className="flex flex-col">
            <span className={`text-[13px] sm:text-sm font-bold ${isDark ? "text-white" : "text-zinc-900"}`}>
              Expected Fares
            </span>
            <span className={`text-[11px] font-medium ${isDark ? "text-zinc-400" : "text-zinc-600"}`}>
              What Loop members usually pay for campus routes
            </span>
          </span>
        </div>
        <ChevronRight size={16} className="opacity-40" />
      </button>

      {/* Download my data: server-verified JSON export of own rows only.
          Scope copy must stay honest about what is excluded. */}
      {onExportData && (
        <button
          type="button"
          onClick={onExportData}
          disabled={exportBusy}
          aria-busy={exportBusy}
          className="w-full px-4.5 py-3.5 sm:py-4 flex items-center justify-between hover:bg-white/5 active:bg-white/10 transition-colors text-left cursor-pointer disabled:opacity-60 disabled:cursor-wait"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-teal-500/15 flex items-center justify-center text-teal-400 shrink-0">
              <Download size={18} strokeWidth={2.5} />
            </div>
            <span className="flex flex-col min-w-0">
              <span className={`text-[13px] sm:text-sm font-bold ${isDark ? "text-white" : "text-zinc-900"}`}>
                {exportBusy ? "Preparing download…" : "Download my data"}
              </span>
              <span className={`text-[11px] font-medium ${isDark ? "text-zinc-400" : "text-zinc-600"}`}>
                JSON of your own data: profile, phone, emergency contacts, rides
                you hosted, memberships of rides you joined, messages you
                sent, driver entries/votes, fare entries, route alerts,
                rider reports you filed, people you blocked, your warning
                points/warnings/notifications/sanctions, waiting-list
                entries and ride participation.
                Other people&apos;s data, reactions and push-notification
                keys are not included; the file lists exactly what is in
                and out.
              </span>
            </span>
          </div>
          <ChevronRight size={16} className="opacity-40 shrink-0" />
        </button>
      )}

      {/* Notifications: ride pushes (join, cancel, update, generic
          chat ping, departure reminders, route-alert matches) plus
          trust/waitlist pushes (warning, report outcome, seat offer)
          share this one toggle. All best-effort; reminders only when
          Loop's reminder scheduler is configured/running. */}
      <div className="w-full px-4.5 py-3.5 sm:py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div
            className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl ${
              notifEnabled ? "bg-emerald-500/15 text-emerald-400" : "bg-white/10 text-zinc-400"
            } flex items-center justify-center transition-colors shrink-0`}
          >
            <Bell size={18} strokeWidth={2.5} />
          </div>
          <span className="flex flex-col">
            <span className={`text-[13px] sm:text-sm font-bold ${isDark ? "text-white" : "text-zinc-900"}`}>
              Notifications
            </span>
            <span className={`text-[11px] font-medium ${isDark ? "text-zinc-400" : "text-zinc-600"}`}>
              Best-effort pushes: someone joins your ride, the host cancels or updates your ride, generic chat pings (no message text), departure reminders about 1 hour and 15 minutes before (only if Loop's reminder scheduler is running), route-alert matches, waiting-list seat offers, warnings and report outcomes
            </span>
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          {notifEnabled && (
            <button
              type="button"
              onClick={onTestAlert}
              className={`px-3 min-h-[44px] min-w-[44px] text-[10px] font-black uppercase tracking-wider rounded-full border active:scale-95 transition-all ${
                isPaper
                  ? "bg-[#FFC554] text-[#2A2420] border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                  : isDark
                  ? "bg-white/10 text-[#FFC554] border-white/15"
                  : "bg-black/5 text-[#881337] border-black/10"
              }`}
            >
              Test local
            </button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={notifEnabled}
            aria-label="Enable notifications: join alerts, ride-cancel and ride-update alerts, generic chat pings, best-effort departure reminders, route-alert matches, waiting-list seat offers, warnings and report outcomes"
            aria-busy={notifBusy}
            disabled={notifBusy}
            onClick={onToggleNotifications}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center cursor-pointer disabled:opacity-60 disabled:cursor-wait"
          >
            <span
              aria-hidden="true"
              className={`w-11 h-6.5 rounded-full p-0.5 transition-colors ease-in-out flex items-center ${
                notifEnabled
                  ? isPaper
                    ? "bg-[#FFC554] border border-[#2A2420] justify-end"
                    : isDark
                    ? "bg-[#FFC554] justify-end"
                    : "bg-[#881337] justify-end"
                  : isPaper
                  ? "bg-[#EFE8D8] border border-[#2A2420]/30 justify-start"
                  : isDark
                  ? "bg-white/15 justify-start"
                  : "bg-black/15 justify-start"
              }`}
            >
              <span
                className={`w-5.5 h-5.5 rounded-full shadow-sm ${
                  notifEnabled
                    ? isPaper
                      ? "bg-[#2A2420]"
                      : isDark ? "bg-black" : "bg-white"
                    : isPaper
                    ? "bg-[#8E887F]"
                    : "bg-zinc-400"
                }`}
              />
            </span>
          </button>
        </div>
      </div>
    </div>
    <ExpectedFaresModal isOpen={showFares} onClose={() => setShowFares(false)} />
    </>
  );
}
