"use client";

import React, { useState } from "react";
import {
  History,
  ShieldCheck,
  Bell,
  BookOpen,
  ChevronRight,
  Download,
  UserX,
} from "lucide-react";
import { triggerHaptic } from "@/lib/haptics";
import type { AppTheme } from "@/lib/types";
import type { BlockedPerson } from "@/lib/trust";
import FastAvatar from "@/components/ui/FastAvatar";
import ExpectedFaresModal from "@/components/sections/ExpectedFaresModal";
import GuideModal from "@/components/sections/GuideModal";
import ModalPortal from "@/components/ui/ModalPortal";
import { useModalA11y } from "@/lib/hooks/useModalA11y";

interface ProfileQuickActionsCardProps {
  onNavigate: (view: "past-loops" | "trusted-vehicles") => void;
  notifEnabled: boolean;
  notifBusy?: boolean;
  onToggleNotifications: () => Promise<void>;
  onTestAlert: (e: React.MouseEvent) => Promise<void>;
  onExportData?: () => Promise<void>;
  exportBusy?: boolean;
  /** Blocked people live in this settings card now (no separate card).
   *  Names come via get_my_blocked_people; blocking is secret — the
   *  other person is not notified and cannot confirm it. */
  blockedPeople?: BlockedPerson[];
  onUnblock?: (person: BlockedPerson) => void;
  unblockBusyId?: string | null;
  toggleTheme?: () => void;
  setTheme?: (theme: AppTheme) => void;
  activeTheme?: AppTheme;
  cardBg: string;
  border: string;
  mutedText?: string;
  isDark: boolean;
  isPaper?: boolean;
}

/**
 * One compact settings card: How Loop works and Download my data
 * first (owner order), then nav rows (My Rides / Trusted Drivers /
 * Expected Fares), Notifications and Blocked people.
 * Single-line rows only — no description clutter; the honest detail
 * lives in aria-labels/titles and in the export file itself.
 */
export default function ProfileQuickActionsCard({
  onNavigate,
  notifEnabled,
  notifBusy = false,
  onToggleNotifications,
  onTestAlert,
  onExportData,
  exportBusy = false,
  blockedPeople = [],
  onUnblock,
  unblockBusyId = null,
  cardBg,
  border,
  mutedText = "",
  isDark,
  isPaper = false,
}: ProfileQuickActionsCardProps) {
  const [showFares, setShowFares] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showExportConfirm, setShowExportConfirm] = useState(false);
  const exportConfirmRef = useModalA11y(showExportConfirm, () =>
    setShowExportConfirm(false)
  );

  const labelClass = `text-[13px] font-bold truncate ${
    isPaper ? "text-[#2A2420]" : isDark ? "text-white" : "text-zinc-900"
  }`;
  const rowClass =
    "w-full min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 hover:bg-white/5 active:bg-white/10 transition-colors text-left cursor-pointer";
  const iconClass = (tint: string) =>
    `w-8 h-8 rounded-lg ${tint} flex items-center justify-center shrink-0`;
  // Each feature keeps its own apt icon colour (owner feedback: the
  // one-accent flattening went too far). Dark theme uses the bright
  // -400 shade; light/paper use -700/-800 so glyphs stay readable on
  // the pale tint (axe contrast). Yellow stays for primary buttons
  // and selected states, not every icon.
  const dark = isDark && !isPaper;
  const chip = {
    guide: `bg-fuchsia-500/15 ${dark ? "text-fuchsia-400" : "text-fuchsia-700"}`,
    myRides: `bg-purple-500/15 ${dark ? "text-purple-400" : "text-purple-700"}`,
    drivers: `bg-blue-500/15 ${dark ? "text-blue-400" : "text-blue-700"}`,
    fares: `bg-amber-500/15 ${dark ? "text-amber-400" : "text-amber-800"}`,
    notifications: `bg-emerald-500/15 ${dark ? "text-emerald-400" : "text-emerald-800"}`,
    blocked: `bg-rose-500/15 ${dark ? "text-rose-400" : "text-rose-700"}`,
    download: `bg-teal-500/15 ${dark ? "text-teal-400" : "text-teal-700"}`,
  };

  return (
    <>
      <section
        aria-label="Profile settings"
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
        {/* User guide: every feature in simple words */}
        <button
          type="button"
          onClick={() => {
            triggerHaptic(10);
            setShowGuide(true);
          }}
          aria-label="Open the user guide: how Loop works"
          className={rowClass}
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className={iconClass(chip.guide)}>
              <BookOpen size={16} strokeWidth={2.5} aria-hidden="true" />
            </span>
            <span className={labelClass}>How Loop works</span>
          </span>
          <ChevronRight size={15} className="opacity-40 shrink-0" aria-hidden="true" />
        </button>

        {/* Download my data: server-verified JSON export of own rows
            only. Scope detail is in the aria-label and the file lists
            exactly what is in and out. */}
        {onExportData && (
          <button
            type="button"
            onClick={() => setShowExportConfirm(true)}
            disabled={exportBusy}
            aria-busy={exportBusy}
            aria-label="Download my data: JSON of your own data — profile, phone, emergency contacts, rides you hosted, memberships, messages you sent, driver and fare entries, route alerts, reports you filed, people you blocked, warnings and waiting-list entries. Other people's data, reactions and push-notification keys are not included."
            className={`${rowClass} disabled:opacity-60 disabled:cursor-wait`}
          >
            <span className="flex items-center gap-3 min-w-0">
              <span className={iconClass(chip.download)}>
                <Download size={16} strokeWidth={2.5} aria-hidden="true" />
              </span>
              <span className={labelClass}>
                {exportBusy ? "Preparing download…" : "Download my data"}
              </span>
            </span>
            <ChevronRight size={15} className="opacity-40 shrink-0" aria-hidden="true" />
          </button>
        )}

        {/* My Rides */}
        <button type="button" onClick={() => onNavigate("past-loops")} className={rowClass}>
          <span className="flex items-center gap-3 min-w-0">
            <span className={iconClass(chip.myRides)}>
              <History size={16} strokeWidth={2.5} aria-hidden="true" />
            </span>
            <span className={labelClass}>My Rides</span>
          </span>
          <ChevronRight size={15} className="opacity-40 shrink-0" aria-hidden="true" />
        </button>

        {/* Trusted Drivers */}
        <button
          type="button"
          onClick={() => {
            triggerHaptic(10);
            onNavigate("trusted-vehicles");
          }}
          className={rowClass}
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className={iconClass(chip.drivers)}>
              <ShieldCheck size={16} strokeWidth={2.5} aria-hidden="true" />
            </span>
            <span className={labelClass}>Trusted Drivers</span>
          </span>
          <ChevronRight size={15} className="opacity-40 shrink-0" aria-hidden="true" />
        </button>

        {/* Expected Fares */}
        <button
          type="button"
          onClick={() => {
            triggerHaptic(10);
            setShowFares(true);
          }}
          aria-label="Open expected campus fares"
          className={rowClass}
        >
          <span className="flex items-center gap-3 min-w-0">
            <span
              aria-hidden="true"
              className={iconClass(`${chip.fares} text-sm font-black`)}
            >
              ₹
            </span>
            <span className={labelClass}>Expected Fares</span>
          </span>
          <ChevronRight size={15} className="opacity-40 shrink-0" aria-hidden="true" />
        </button>

        {/* Notifications: one toggle for all best-effort pushes (join,
            cancel, update, generic chat ping, departure reminders,
            route-alert matches, waiting-list offers, warnings, report
            outcomes). Detail stays in the switch's aria-label. */}
        <div className="w-full min-h-[52px] px-4 py-1.5 flex items-center justify-between gap-3">
          <span className="flex items-center gap-3 min-w-0">
            <span
              className={iconClass(
                notifEnabled
                  ? chip.notifications
                  : "bg-white/10 text-zinc-400"
              )}
            >
              <Bell size={16} strokeWidth={2.5} aria-hidden="true" />
            </span>
            <span className={labelClass}>Notifications</span>
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            {notifEnabled && (
              <button
                type="button"
                onClick={onTestAlert}
                aria-label="Send a test notification"
                className={`px-2.5 min-h-[44px] text-[10px] font-black uppercase tracking-wider rounded-full border active:scale-95 transition-all cursor-pointer ${
                  isPaper
                    ? "bg-[#FFC554] text-[#2A2420] border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                    : isDark
                    ? "bg-white/10 text-[#FFC554] border-white/15"
                    : "bg-black/5 text-[#8A5A00] border-black/10"
                }`}
              >
                Test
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
                      : "bg-[#FFC554] justify-end"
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
                        : isDark
                        ? "bg-black"
                        : "bg-black"
                      : isPaper
                      ? "bg-[#8E887F]"
                      : "bg-zinc-400"
                  }`}
                />
              </span>
            </button>
          </span>
        </div>

        {/* Blocked people, inside settings. Empty state is one line;
            the secret-blocking note stays available to assistive tech. */}
        {blockedPeople.length === 0 ? (
          <div
            className="w-full min-h-[48px] px-4 py-2 flex items-center justify-between gap-3"
            title="Blocking is secret: they aren't notified and Loop gives them no way to confirm it."
          >
            <span className="flex items-center gap-3 min-w-0">
              <span className={iconClass(chip.blocked)}>
                <UserX size={16} strokeWidth={2.5} aria-hidden="true" />
              </span>
              <span className={labelClass}>Blocked people</span>
            </span>
            <span className={`text-xs font-medium shrink-0 ${mutedText}`}>
              None
              <span className="sr-only">
                . You haven&apos;t blocked anyone. Blocking is secret: they
                aren&apos;t notified and Loop gives them no way to confirm it.
              </span>
            </span>
          </div>
        ) : (
          <div className="px-4 py-2">
            <div className="flex items-center gap-3 min-h-[36px]">
              <span className={iconClass(chip.blocked)}>
                <UserX size={16} strokeWidth={2.5} aria-hidden="true" />
              </span>
              <span className={labelClass}>Blocked people</span>
            </div>
            {blockedPeople.map((person) => (
              <div
                key={person.user_id}
                className="flex items-center justify-between gap-3 min-h-[48px] pl-11"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <FastAvatar
                    src={person.avatar_url || undefined}
                    name={person.display_name || "Member"}
                    sizeClassName="w-8 h-8"
                    initialsClassName="text-xs font-black"
                  />
                  <span className="text-sm font-bold truncate">
                    {person.display_name || "Member"}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={unblockBusyId === person.user_id}
                  onClick={() => onUnblock?.(person)}
                  aria-label={`Unblock ${person.display_name || "member"}`}
                  className={`min-h-[44px] px-3 rounded-full border ${border} text-[11px] font-black uppercase tracking-wider active:scale-95 transition-transform cursor-pointer disabled:opacity-50 shrink-0`}
                >
                  {unblockBusyId === person.user_id ? "Unblocking…" : "Unblock"}
                </button>
              </div>
            ))}
          </div>
        )}

      </section>
      <ExpectedFaresModal isOpen={showFares} onClose={() => setShowFares(false)} />
      <GuideModal isOpen={showGuide} onClose={() => setShowGuide(false)} />
      {showExportConfirm && onExportData && (
        <ModalPortal>
          <div className="fixed inset-0 z-[110] bg-black/60 flex items-center justify-center p-4 animate-fade-in">
            <div
              ref={exportConfirmRef}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="export-confirm-title"
              aria-describedby="export-confirm-desc"
              className={`w-full max-w-sm ${cardBg} border ${border} rounded-[28px] p-5 space-y-4 shadow-2xl`}
            >
              <h2
                id="export-confirm-title"
                className="text-sm font-black uppercase tracking-wider"
              >
                Download your data?
              </h2>
              <p
                id="export-confirm-desc"
                className={`text-xs font-medium leading-relaxed ${mutedText}`}
              >
                A JSON file with your own Loop data will download to this
                device. It can include your phone number and emergency
                contacts, so keep the file private.
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setShowExportConfirm(false)}
                  className={`min-h-[44px] rounded-[20px] border ${border} text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer`}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={exportBusy}
                  onClick={() => {
                    setShowExportConfirm(false);
                    void onExportData();
                  }}
                  className="min-h-[44px] rounded-[20px] bg-[#FFC554] text-black text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer disabled:opacity-50"
                >
                  Download
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
}
