"use client";

import React, { useState } from "react";
import { Share2, MapPin, Search, ShieldAlert, X } from "lucide-react";
import FastAvatar from "@/components/ui/FastAvatar";
import type { LoopMember, Profile } from "@/lib/types";
import type { UserProfileData } from "@/components/sections/UserProfileModal";
import { useModalA11y } from "@/lib/hooks/useModalA11y";
import ModalPortal from "@/components/ui/ModalPortal";
import { modalBackdropClass } from "@/lib/modalBackdrop";

interface ChatHeaderProps {
  members: LoopMember[];
  sessionUserId: string;
  currentProfile: Profile;
  avatarErrors?: Record<string, boolean>;
  isDark: boolean;
  isPaper?: boolean;
  border: string;
  cardBg: string;
  mutedText: string;
  text?: string;
  onSelectUser: (user: UserProfileData) => void;
  onViewRideDetails: () => void;
  onTriggerSos: () => void;
  hasEmergencyContacts: boolean;
  onShareLocation: () => void;
  isSharingLocation: boolean;
  onShareInvite: () => void;
  isMessageSearchOpen: boolean;
  onCloseSearch: () => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  matchingCount: number;
}

export function ChatHeader({
  members,
  sessionUserId,
  currentProfile,
  isDark,
  isPaper,
  border,
  cardBg,
  mutedText,
  text,
  onSelectUser,
  onViewRideDetails,
  onTriggerSos,
  hasEmergencyContacts,
  onShareLocation,
  isSharingLocation,
  onShareInvite,
  isMessageSearchOpen,
  onCloseSearch,
  searchQuery,
  setSearchQuery,
  matchingCount,
}: ChatHeaderProps) {
  // Sharing a location pin is explained before anything is sent: it is a
  // one-time pin posted as a chat message (see useChatRoom.handleShareLocation),
  // not live tracking, and it stays in chat history until deleted.
  const [isShareLocationConfirmOpen, setIsShareLocationConfirmOpen] = useState(false);
  const confirmRef = useModalA11y(isShareLocationConfirmOpen, () => setIsShareLocationConfirmOpen(false));
  const bodyText = text ?? (isDark ? "text-white" : "text-[#1C1917]");

  return (
    <>
      {/* Roster & Controls Header: one compact row. The roster
          scrolls on the left; SOS / share location / invite / ride
          info are small 44px icon buttons on the right instead of
          three big full-width buttons. SOS keeps a visible "SOS"
          label and sits first among the actions — never the big
          rightmost button — while the (i) info button stays last. */}
      <div className={`px-3 sm:px-4 py-2 border-b ${border} ${cardBg} z-20 shadow-sm shrink-0`}>
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto scrollbar-hide py-0.5">
            {members.map((m) => {
              const isMe = m.user_id === sessionUserId;
              const memberAvatar = isMe ? (currentProfile.avatar_url || m.profiles?.avatar_url) : m.profiles?.avatar_url;
              const memberName = isMe ? (currentProfile.display_name || m.profiles?.display_name || "You") : (m.profiles?.display_name || "Member");

              return (
                <button
                  key={m.user_id}
                  type="button"
                  aria-label={`View profile of ${memberName}`}
                  onClick={() =>
                    onSelectUser({
                      user_id: m.user_id,
                      display_name: memberName,
                      avatar_url: memberAvatar,
                      reg_no: isMe ? currentProfile.reg_no : undefined,
                      gender: isMe ? currentProfile.gender : m.profiles?.gender,
                      bio: isMe ? currentProfile.bio : m.profiles?.bio,
                      phone_number: isMe ? currentProfile.phone_number : m.profiles?.phone_number,
                      is_student_verified: isMe ? currentProfile.is_student_verified : m.profiles?.is_student_verified,
                    })
                  }
                  className="cursor-pointer active:scale-90 transition-transform group shrink-0 w-11 h-11 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFC554]"
                  title={memberName}
                >
                  <FastAvatar
                    src={memberAvatar}
                    name={memberName}
                    sizeClassName="w-10 h-10"
                    borderClassName="border-2 border-white/20 shadow-md"
                    priority={true}
                    initialsClassName={`text-xs font-black ${isDark ? "text-[#FFC554]" : "text-[#881337]"} tracking-tight`}
                    fallbackBgClassName={isDark ? "bg-[#FFC554]/20" : "bg-[#881337]/15"}
                  />
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 shrink-0" role="group" aria-label="Chat actions">
            <button
              type="button"
              onClick={onTriggerSos}
              aria-label="SOS help — emergency message to your contact"
              title={!hasEmergencyContacts ? "Add an emergency contact to enable SOS help" : "SOS help"}
              className="min-h-11 min-w-[44px] px-2.5 rounded-full bg-red-600 hover:bg-red-500 text-white text-[11px] font-black tracking-wide flex items-center justify-center gap-1 active:scale-95 shadow-sm shadow-red-600/30 transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
            >
              <ShieldAlert size={14} strokeWidth={2.6} aria-hidden="true" />
              <span>SOS</span>
            </button>

            <button
              type="button"
              onClick={() => setIsShareLocationConfirmOpen(true)}
              disabled={isSharingLocation}
              aria-label="Share location"
              title="Share location"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full ${
                isDark
                  ? "bg-[#FFC554]/15 text-[#FFC554] border border-[#FFC554]/30 hover:bg-[#FFC554]/25"
                  : "bg-[#881337]/10 text-[#881337] border border-[#881337]/25 hover:bg-[#881337]/20"
              } flex items-center justify-center active:scale-95 shadow-sm transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFC554]`}
            >
              <MapPin size={16} strokeWidth={2.5} aria-hidden="true" className={isSharingLocation ? "animate-pulse" : ""} />
            </button>

            <button
              type="button"
              onClick={onShareInvite}
              aria-label="Invite people to this ride"
              title="Invite people to this ride"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-emerald-500/15 ${isDark ? "text-emerald-400" : "text-emerald-800"} border border-emerald-500/30 flex items-center justify-center active:scale-95 shadow-sm hover:bg-emerald-500/25 transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500`}
            >
              <Share2 size={16} strokeWidth={2.5} aria-hidden="true" />
            </button>

            {/* Info Button to go back to Ride Details */}
            <button
              type="button"
              onClick={onViewRideDetails}
              aria-label="View ride details"
              title="View ride details"
              className={`w-11 h-11 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full active:scale-90 transition-all shrink-0 shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFC554] ${
                isDark
                  ? "bg-white/10 hover:bg-white/15 border border-white/10 text-white"
                  : "bg-black/5 hover:bg-black/10 border border-black/10 text-black"
              }`}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 16v-4" />
                <path d="M12 8h.01" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* In-Chat Message Search Bar — in flow under the header, so it pushes
          messages down instead of covering them. */}
      {isMessageSearchOpen && (
        <div className={`px-3 sm:px-4 py-1.5 border-b ${border} ${cardBg} flex items-center gap-2 animate-fade-in shrink-0`}>
          <div className="relative flex-1">
            <Search size={15} aria-hidden="true" className={`absolute left-3.5 top-1/2 -translate-y-1/2 ${mutedText}`} />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search messages in chat..."
              aria-label="Search messages in chat"
              autoFocus
              className={`w-full h-11 pl-10 pr-11 rounded-full ${isDark ? "bg-white/5" : "bg-black/5"} border ${border} text-base font-medium outline-none ${
                isDark ? "focus:border-[#FFC554]" : "focus:border-[#881337]"
              } transition-colors [&::-webkit-search-cancel-button]:hidden`}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                className={`absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center ${mutedText} focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
              >
                <X size={15} aria-hidden="true" />
              </button>
            )}
          </div>
          {searchQuery && (
            <span
              role="status"
              aria-live="polite"
              className={`text-[11px] font-bold shrink-0 ${
                matchingCount > 0 ? (isDark ? "text-[#FFC554]" : "text-[#881337]") : mutedText
              }`}
            >
              {matchingCount} {matchingCount === 1 ? "match" : "matches"}
            </span>
          )}
          <button
            type="button"
            onClick={onCloseSearch}
            className={`min-h-11 px-2 text-sm font-bold ${bodyText} shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
          >
            Done
          </button>
        </div>
      )}

      {/* Pre-share explanation for the location pin */}
      {isShareLocationConfirmOpen && (
        <ModalPortal><div
          className={`fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 ${modalBackdropClass(isDark, isPaper)} animate-fade-in`}
          onClick={() => setIsShareLocationConfirmOpen(false)}
        >
          <div
            ref={confirmRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-location-title"
            aria-describedby="share-location-details"
            onClick={(e) => e.stopPropagation()}
            className={`w-full sm:max-w-sm ${cardBg} border ${border} sm:rounded-[28px] rounded-t-[28px] p-5 shadow-2xl animate-in slide-in-from-bottom-6 duration-200`}
          >
            <div className="w-10 h-1 rounded-full bg-zinc-500/30 mx-auto sm:hidden -mt-1 mb-3" aria-hidden="true" />
            <h2 id="share-location-title" className={`text-base font-black tracking-tight ${bodyText}`}>
              Share your location?
            </h2>
            <div id="share-location-details" className={`mt-2 space-y-2 text-[13px] leading-relaxed font-medium ${mutedText}`}>
              <p>
                This sends a <strong className={bodyText}>one-time GPS pin</strong> as a message in this chat.
                Loop does not track you live or in the background.
              </p>
              <p>
                <strong className={bodyText}>Everyone in this ride chat</strong> can open the pin — including
                people who join the ride later.
              </p>
              <p>
                The pin <strong className={bodyText}>stays in the chat history and does not expire</strong> on
                its own — it remains until you delete it or the ride chat is purged (7 days after departure). You can delete the pin message later from its message options, but anyone who already
                saw or copied it keeps that copy.
              </p>
            </div>
            <div className="flex gap-2 mt-5">
              <button
                type="button"
                onClick={() => setIsShareLocationConfirmOpen(false)}
                className={`min-h-11 flex-1 rounded-2xl font-bold text-sm transition-all active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-[#FFC554] ${
                  isDark ? "bg-white/10 hover:bg-white/15 text-zinc-100" : "bg-black/5 hover:bg-black/10 text-zinc-800"
                }`}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSharingLocation}
                onClick={() => {
                  setIsShareLocationConfirmOpen(false);
                  onShareLocation();
                }}
                className={`min-h-11 flex-[1.4] rounded-2xl font-black text-sm flex items-center justify-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFC554] ${
                  isDark ? "bg-[#FFC554] text-black hover:bg-[#FFC554]/90" : "bg-[#881337] text-white hover:bg-[#700f2b]"
                }`}
              >
                <MapPin size={15} strokeWidth={2.5} aria-hidden="true" />
                Share my location
              </button>
            </div>
          </div>
        </div></ModalPortal>
      )}
    </>
  );
}
