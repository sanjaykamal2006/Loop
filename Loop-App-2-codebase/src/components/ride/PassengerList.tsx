"use client";

import React from "react";
import { ShieldCheck, MessageCircle, Phone, UserMinus } from "lucide-react";
import FastAvatar from "@/components/ui/FastAvatar";
import { toast } from "@/components/ui/NativeToast";
import type { Loop, LoopMember, Profile, ThemeClasses } from "@/lib/types";
import type { UserProfileData } from "@/components/sections/UserProfileModal";
import { phonePlaceholderText } from "@/lib/phoneSharing";

interface PassengerListProps {
  loop: Loop;
  loopMembers: LoopMember[];
  isLoadingMembers: boolean;
  sessionUserId: string;
  profile: Profile;
  isCreator: boolean;
  isJoined: boolean;
  isPast: boolean;
  onSelectUser: (user: UserProfileData) => void;
  onRemoveMember: (userId: string) => void;
  theme: ThemeClasses;
  /** Viewer's own per-ride phone consent, when known (drives placeholder copy). */
  viewerPhoneShared?: boolean | null;
  nowMs?: number;
}

export function PassengerList({
  loop,
  loopMembers,
  isLoadingMembers,
  sessionUserId,
  profile,
  isCreator,
  isJoined,
  isPast,
  onSelectUser,
  onRemoveMember,
  theme,
  viewerPhoneShared,
  nowMs,
}: PassengerListProps) {
  const { bg, border, cardBg, mutedText, accentText } = theme;
  // Numbers come only from the DB (both members shared + within 2h of
  // departure). When a co-member's number is absent, say why honestly
  // instead of leaving a dead phone icon unexplained.
  const rosterPlaceholder =
    (isJoined || isCreator) && !isPast && !isLoadingMembers
      ? loopMembers
          .filter((m) => m.user_id !== sessionUserId && !m.profiles?.phone_number)
          .map(() =>
            phonePlaceholderText({
              phone: null,
              departureTime: loop.departure_time,
              viewerShared: viewerPhoneShared,
              nowMs,
            })
          )[0] ?? null
      : null;

  return (
    <div className={`p-4 ${cardBg} border ${border} rounded-[28px] space-y-3`}>
      <div className="flex items-center justify-between">
        <p className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
          {loop.is_driver_offering ? "Driver & Passengers" : "Passengers"}
        </p>
        <span className={`text-xs font-black ${accentText}`}>
          {isLoadingMembers
            ? `${loop.member_count || 1}/${loop.participants_limit}`
            : `${loopMembers.length}/${loop.participants_limit}`}
        </span>
      </div>

      {isLoadingMembers ? (
        <div className="space-y-2">
          {Array.from({ length: Math.max(1, loop.member_count || 1) }).map((_, i) => (
            <div
              key={i}
              className={`flex items-center justify-between px-3 py-2.5 ${bg} border ${border} rounded-2xl animate-pulse`}
            >
              <div className="flex items-center gap-3 flex-1 min-w-0">
                <div className="w-8 h-8 rounded-full bg-white/10 shrink-0" />
                <div className="h-4 w-28 bg-white/10 rounded-md" />
              </div>
              <div className="h-3 w-10 bg-white/10 rounded-md shrink-0" />
            </div>
          ))}
        </div>
      ) : loopMembers.length > 0 ? (
        <div className="space-y-2">
          {loopMembers.map((member, i) => {
            const isMe = member.user_id === sessionUserId;
            const avatar = member.profiles?.avatar_url || (isMe ? profile.avatar_url : undefined);
            const displayName = isMe && profile.display_name ? profile.display_name : member.profiles?.display_name || "Member";
            const regNo = isMe && profile.reg_no ? profile.reg_no : member.profiles?.reg_no;
            const gender = isMe && profile.gender ? profile.gender : member.profiles?.gender;
            const bio = isMe && profile.bio ? profile.bio : member.profiles?.bio;
            const phone = isMe && profile.phone_number ? profile.phone_number : member.profiles?.phone_number;
            const isStudentVerified = isMe && profile.is_student_verified ? profile.is_student_verified : member.profiles?.is_student_verified;
            const canDirectContact = (isJoined || isCreator) && !isMe;

            return (
              <div
                key={member.user_id || i}
                className={`flex items-center justify-between px-3 py-2.5 ${bg} border ${border} rounded-2xl`}
              >
                <button
                  type="button"
                  aria-label={`View profile of ${displayName}`}
                  className="flex items-center gap-3 cursor-pointer flex-1 min-w-0 text-left rounded-xl focus-visible:outline-2 focus-visible:outline-[#FFC554]"
                  onClick={() =>
                    onSelectUser({
                      user_id: member.user_id,
                      display_name: displayName,
                      avatar_url: avatar,
                      reg_no: regNo,
                      gender: gender,
                      bio: bio,
                      phone_number: canDirectContact || isMe ? phone : undefined,
                      phone_placeholder:
                        canDirectContact && !phone
                          ? phonePlaceholderText({
                              phone,
                              departureTime: loop.departure_time,
                              viewerShared: viewerPhoneShared,
                              nowMs,
                            }) ?? undefined
                          : undefined,
                      is_student_verified: isStudentVerified,
                    })
                  }
                >
                  <FastAvatar
                    src={avatar}
                    name={displayName}
                    sizeClassName="w-8 h-8"
                    borderClassName="border border-white/10"
                    initialsClassName={`text-xs font-black ${accentText}`}
                    fallbackBgClassName="bg-[#FFC554]/20 border border-[#FFC554]/30"
                  />
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-sm font-bold leading-tight break-words">{displayName}</span>
                      {isStudentVerified && (
                        <span title="Institutional email on file (student status not verified)" className="shrink-0 text-emerald-400">
                          <ShieldCheck size={13} strokeWidth={2.5} />
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                      {regNo && (
                        <span className="text-[8px] bg-white/10 px-1.5 py-0.5 rounded font-bold uppercase tracking-wider text-zinc-400 truncate max-w-[90px]">
                          {regNo}
                        </span>
                      )}
                      {member.user_id === loop.creator_id && loop.is_driver_offering ? (
                        <span className={`text-[8px] bg-[#FFC554]/15 border border-[#FFC554]/25 ${accentText} px-1.5 py-0.5 rounded font-black uppercase tracking-wider`}>
                          Driver
                        </span>
                      ) : member.user_id === loop.creator_id ? (
                        <span className="text-[8px] bg-white/10 text-zinc-400 px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">
                          Host
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  {/* Direct Contact Actions for Confirmed Ride Participants */}
                  {canDirectContact && !isPast && (
                    <div className="flex items-center gap-2 mr-3">
                      {phone ? (
                        <>
                          <a
                            href={`https://wa.me/91${phone}?text=${encodeURIComponent(
                              `Hey ${displayName}, reaching out regarding our LOOP ride to ${loop?.destination || "our destination"}.`
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            aria-label="Message on WhatsApp"
                            className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-[#25D366]/15 hover:bg-[#25D366]/25 text-[#25D366] border border-[#25D366]/30 flex items-center justify-center active:scale-90 transition-transform shadow-sm"
                          >
                            <MessageCircle size={15} strokeWidth={2.5} />
                          </a>
                          <a
                            href={`tel:+91${phone}`}
                            onClick={(e) => e.stopPropagation()}
                            aria-label="Call passenger"
                            className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-blue-500/15 hover:bg-blue-500/25 text-blue-400 border border-blue-500/30 flex items-center justify-center active:scale-90 transition-transform shadow-sm"
                          >
                            <Phone size={15} strokeWidth={2.5} />
                          </a>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toast.info(
                              phonePlaceholderText({
                                phone,
                                departureTime: loop.departure_time,
                                viewerShared: viewerPhoneShared,
                                nowMs,
                              }) ?? "Phone not shared. Coordinate via in-app chat!"
                            );
                          }}
                          title={
                            phonePlaceholderText({
                              phone,
                              departureTime: loop.departure_time,
                              viewerShared: viewerPhoneShared,
                              nowMs,
                            }) ?? "Phone not shared"
                          }
                          className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-white/5 border border-white/10 text-zinc-500 flex items-center justify-center active:scale-90 opacity-60"
                        >
                          <Phone size={14} strokeWidth={2} />
                        </button>
                      )}
                    </div>
                  )}

                  <span className={`text-[10px] font-black ${mutedText} capitalize`}>
                    {gender || "—"}
                  </span>

                  {isCreator && !isPast && !isMe && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveMember(member.user_id);
                      }}
                      aria-label={`Remove ${displayName} from this ride`}
                      className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-500 flex items-center justify-center active:scale-90 ml-1 transition-colors cursor-pointer"
                    >
                      <UserMinus size={13} strokeWidth={2.5} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {rosterPlaceholder && (
        <p className={`text-[11px] font-medium leading-relaxed ${mutedText}`}>
          {rosterPlaceholder}
        </p>
      )}
    </div>
  );
}
