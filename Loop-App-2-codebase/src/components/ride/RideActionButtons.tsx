"use client";

import React from "react";
import { ArrowLeft, Share2, Edit3, Repeat, ShieldAlert, Trash2, LogOut as LeaveIcon, MessageSquare, MessageCircle } from "lucide-react";
import type { Loop, ThemeClasses } from "@/lib/types";
import { chatReadOnlyMessage } from "@/lib/rideState";

interface RideActionButtonsProps {
  loop: Loop;
  isPast: boolean;
  isCreator: boolean;
  isJoined: boolean;
  isJoining: boolean;
  isDeleting: boolean;
  showDeleteConfirm: boolean;
  setShowDeleteConfirm: (show: boolean) => void;
  emergencyContactsCount: number;
  onJoin: () => void;
  onEnterChat: () => void;
  onShareLoop: () => void;
  /** wa.me invite link (route + time + invite URL, no phone numbers). */
  whatsappShareUrl?: string;
  onOpenEditModal: () => void;
  onPlanReturnRide: () => void;
  onTriggerSos: () => void;
  onDeleteLoop: () => void;
  onLeaveLoop: () => void;
  onBackToHistory: () => void;
  theme: ThemeClasses;
  /** Members other than host, for late-cancel warning copy. */
  otherMemberCount?: number;
  /** Ride full (incl. reserved waitlist offers) for a non-member. */
  isFullForViewer?: boolean;
}

export function RideActionButtons({
  loop,
  isPast,
  isCreator,
  isJoined,
  isJoining,
  isDeleting,
  showDeleteConfirm,
  setShowDeleteConfirm,
  emergencyContactsCount,
  onJoin,
  onEnterChat,
  onShareLoop,
  whatsappShareUrl,
  onOpenEditModal,
  onPlanReturnRide,
  onTriggerSos,
  onDeleteLoop,
  onLeaveLoop,
  onBackToHistory,
  theme,
  otherMemberCount = 0,
  isFullForViewer = false,
}: RideActionButtonsProps) {
  const { isDark, isPaper, border, cardBg } = theme;

  if (isPast) {
    return (
      <div className="flex flex-col gap-2 pt-1">
        {(isJoined || isCreator) && (
          <button
            type="button"
            onClick={onEnterChat}
            className={`w-full py-3.5 ${
              isPaper
                ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
                : isDark
                ? "bg-[#FFC554] text-black shadow-lg shadow-[#FFC554]/15"
                : "bg-[#FFC554] text-black shadow-lg shadow-[#FFC554]/20"
            } rounded-[22px] text-xs font-black uppercase tracking-wider active:scale-[0.98] transition-transform flex items-center justify-center gap-2 shadow-sm cursor-pointer`}
          >
            <MessageSquare size={16} />
            {chatReadOnlyMessage(loop) ? "View Chat (Read-Only)" : "Open Chat"}
          </button>
        )}
        <button
          type="button"
          onClick={onBackToHistory}
          className={`w-full py-3.5 ${cardBg} ${
            isPaper ? "border-2 border-[#2A2420] text-[#2A2420] shadow-[2px_2px_0px_#2A2420]" : `border ${border}`
          } rounded-[22px] text-xs font-black uppercase tracking-wider active:scale-[0.98] transition-transform flex items-center justify-center gap-2 shadow-sm cursor-pointer`}
        >
          <ArrowLeft size={16} />
          Back to My Rides
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 pt-1">
      {loop.is_female_only && !isJoined && (
        <p className="text-[10px] text-center text-pink-400 font-bold px-2 py-0.5">
          Female-Only Ride: Gender is self-reported, editable in Profile, shown to co-riders only in the last 2 days before the ride, and not verified by Loop.
        </p>
      )}

      {/* Primary Action Button: Join Loop or Open Chat */}
      <button
        type="button"
        onClick={isJoined ? onEnterChat : onJoin}
        disabled={isJoining}
        className={`w-full h-12 ${
          isPaper
            ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] hover:brightness-105"
            : isDark
            ? "bg-[#FFC554] text-black shadow-lg shadow-[#FFC554]/15"
            : "bg-[#FFC554] text-black shadow-lg shadow-[#FFC554]/20"
        } font-black rounded-[22px] text-[11px] uppercase tracking-[0.2em] disabled:opacity-50 active:scale-[0.98] transition-all cursor-pointer`}
      >
        {isJoining ? "Joining..." : isJoined ? "Open Chat" : isFullForViewer ? "Ride Full — See Waiting List Below" : "Join Loop"}
      </button>

      {/* Share invite link to this exact ride: generic share sheet
          plus a direct WhatsApp button (contact picker, text ready). */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onShareLoop}
          className={`min-h-[44px] py-3 px-2 ${
            isPaper
              ? "bg-[#FAF8F5] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : `${cardBg} border ${border}`
          } font-black text-[10px] uppercase tracking-wider rounded-[20px] active:scale-[0.98] flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer`}
        >
          <Share2 size={13} strokeWidth={2.5} aria-hidden="true" />
          Share Ride Link
        </button>
        {whatsappShareUrl ? (
          <a
            href={whatsappShareUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Share this ride on WhatsApp"
            className={`min-h-[44px] py-3 px-2 ${
              isPaper
                ? "bg-[#25D366] border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                : "bg-[#25D366] hover:bg-[#1fb857] text-black"
            } font-black text-[10px] uppercase tracking-wider rounded-[20px] active:scale-[0.98] flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer`}
          >
            <MessageCircle size={13} strokeWidth={2.5} aria-hidden="true" />
            WhatsApp
          </a>
        ) : (
          <span aria-hidden="true" />
        )}
      </div>

      {/* Edit Ride Details (Host only) */}
      {isCreator && (
        <button
          type="button"
          onClick={onOpenEditModal}
          className={`w-full py-3 ${cardBg} ${
            isPaper
              ? "border-2 border-[#2A2420] text-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
              : isDark
              ? "border border-[#FFC554]/30 hover:border-[#FFC554]/60 text-[#FFC554]"
              : "border border-[#8A5A00]/30 hover:border-[#8A5A00]/60 text-[#8A5A00]"
          } rounded-[20px] font-black text-[10px] uppercase tracking-[0.2em] active:scale-[0.98] flex items-center justify-center gap-1.5 transition-colors shadow-sm cursor-pointer`}
        >
          <Edit3 size={13} strokeWidth={2.5} />
          Edit Ride Details
        </button>
      )}

      {/* Plan Return Ride (Host only, non-return rides) */}
      {isCreator && loop.purpose !== "return" && (
        <button
          type="button"
          onClick={onPlanReturnRide}
          className={`w-full py-3 ${cardBg} border border-indigo-500/30 hover:border-indigo-500/60 rounded-[20px] text-indigo-400 font-black text-[10px] uppercase tracking-[0.2em] active:scale-[0.98] flex items-center justify-center gap-1.5 transition-colors shadow-sm cursor-pointer`}
        >
          <Repeat size={13} strokeWidth={2.5} />
          Plan Return Ride
        </button>
      )}

      {/* Emergency SOS */}
      <button
        type="button"
        onClick={onTriggerSos}
        aria-label="Emergency SOS"
        className={`w-full py-3 ${
          emergencyContactsCount === 0
            ? "bg-red-600/10 hover:bg-red-600/20 border border-red-500/25 text-red-400/80"
            : "bg-red-600/15 hover:bg-red-600/25 border border-red-500/40 hover:border-red-500/70 text-red-400 hover:text-red-300"
        } rounded-[20px] font-black text-[10px] uppercase tracking-[0.2em] active:scale-[0.98] flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer`}
      >
        <ShieldAlert size={14} strokeWidth={2.5} />
        <span>{emergencyContactsCount === 0 ? "Setup Emergency Contact (Required for SOS)" : "Emergency SOS"}</span>
      </button>

      {/* Cancel Ride (host only; server re-verifies host on submit and
          joined members get a best-effort push notification) */}
      {isCreator && (
        showDeleteConfirm ? (
          <div className="space-y-2 animate-fade-in" role="alertdialog" aria-label="Confirm cancel ride">
            <p className={`text-[11px] font-bold text-center px-2 ${isDark ? "text-zinc-300" : "text-stone-700"}`}>
              Cancel this ride for everyone? Loop will try to push-notify joined members who have notifications on, but delivery isn&apos;t guaranteed — tell them yourself too. This can&apos;t be undone.
              {otherMemberCount > 0 &&
              new Date(loop.departure_time).getTime() - Date.now() <= 2 * 60 * 60 * 1000 ? (
                <>
                  {" "}
                  Cancelling within 2 hours of departure (or after) with
                  riders joined gives you 1 warning point — 3 points trigger
                  a warning.
                </>
              ) : null}
            </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(false)}
              disabled={isDeleting}
              className={`flex-1 py-3 ${cardBg} border ${border} rounded-[20px] text-xs font-bold text-zinc-400 active:scale-[0.98] disabled:opacity-50 cursor-pointer`}
            >
              Keep ride
            </button>
            <button
              type="button"
              onClick={onDeleteLoop}
              disabled={isDeleting}
              className="flex-1 py-3 bg-red-500 hover:bg-red-600 text-white font-black text-[10px] uppercase tracking-[0.15em] rounded-[20px] active:scale-[0.98] flex items-center justify-center gap-1.5 shadow-md disabled:opacity-50 cursor-pointer"
            >
              <Trash2 size={13} strokeWidth={2.5} className={isDeleting ? "animate-spin" : ""} />
              {isDeleting ? "Cancelling..." : "Yes, cancel ride"}
            </button>
          </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(true)}
            disabled={isDeleting}
            className={`w-full py-3 ${cardBg} border ${border} rounded-[20px] ${isDark ? "text-red-400" : "text-red-700"} hover:text-red-500 font-black text-[10px] uppercase tracking-[0.2em] active:scale-[0.98] flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer`}
          >
            <Trash2 size={13} strokeWidth={2.5} />
            Cancel Ride
          </button>
        )
      )}

      {/* Leave Loop (Passenger only) */}
      {isJoined && !isCreator && (
        <button
          type="button"
          onClick={onLeaveLoop}
          className={`w-full py-3 ${cardBg} border ${border} rounded-[20px] ${isDark ? "text-red-400" : "text-red-700"} hover:text-red-500 font-black text-[10px] uppercase tracking-[0.2em] active:scale-[0.98] flex items-center justify-center gap-1.5 cursor-pointer`}
        >
          <LeaveIcon size={13} strokeWidth={2.5} />
          Leave Loop
        </button>
      )}
    </div>
  );
}
