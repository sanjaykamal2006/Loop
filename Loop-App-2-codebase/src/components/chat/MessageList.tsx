"use client";

import React from "react";
import { Send, Check, X, Navigation, Map as MapIcon, ChevronRight, Search, Repeat, MoreHorizontal } from "lucide-react";
import FastAvatar from "@/components/ui/FastAvatar";
import { locationPinCard, returnTripCard, isHostUpdateCard } from "@/lib/chatCards";
import { useLoop } from "@/lib/LoopContext";
import { chatDayKey, chatDayLabel } from "./chatUtils";
import type { ChatRoom } from "./useChatRoom";

export interface MessageListProps {
  /** The whole useChatRoom bundle — replaces the previous 26-prop handoff. */
  room: ChatRoom;
}

export function MessageList({ room }: MessageListProps) {
  const {
    messages,
    hasMoreMessages,
    isLoadingMore,
    loadMoreMessages,
    searchQuery,
    matchingMsgIds,
    editingMsgId,
    setEditingMsgId,
    editingContent,
    setEditingContent,
    saveEditMessage,
    holdingMsgId,
    didTriggerHoldRef,
    startHold,
    moveHold,
    endHold,
    setActionMenuMsg,
    startEditMessage,
    handleOpenReturnLoop,
    setSelectedUser,
    chatScrollRef,
    messagesEndRef,
  } = room;
  const { session, profile, theme, formatTime } = useLoop();
  const sessionUserId = session.user.id;
  const { isDark, border, cardBg, mutedText, text } = theme;
  const onCancelEdit = () => setEditingMsgId(null);

  return (
    <div
      ref={chatScrollRef}
      role="log"
      aria-live="polite"
      aria-atomic="false"
      aria-label="Chat messages"
      className="flex-1 overflow-y-auto px-4 py-2 scrollbar-hide space-y-1 pb-4"
    >
      {hasMoreMessages && (
        <div className="flex justify-center py-2">
          <button
            onClick={loadMoreMessages}
            disabled={isLoadingMore}
            className={`min-h-11 text-xs font-bold ${
              isDark
                ? "text-[#FFC554] bg-[#FFC554]/10 border-[#FFC554]/20 hover:bg-[#FFC554]/20"
                : "text-[#8A5A00] bg-[#FFC554]/10 border-[#8A5A00]/25 hover:bg-[#FFC554]/20"
            } border px-4 rounded-full transition-all active:scale-95 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
          >
            {isLoadingMore ? "Loading older messages..." : "↑ Load older messages"}
          </button>
        </div>
      )}

      {/* Empty Search State */}
      {Boolean(searchQuery.trim()) && matchingMsgIds.size === 0 && (
        <div className="py-12 text-center">
          <Search size={22} className={`mx-auto mb-2 opacity-30 ${mutedText}`} />
          <p className="text-xs font-bold">No messages found</p>
          <p className={`text-[11px] ${mutedText} mt-1`}>No message matches &ldquo;{searchQuery}&rdquo;</p>
        </div>
      )}

      {messages.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-full text-center">
          <div className={`w-14 h-14 rounded-full ${cardBg} border ${border} flex items-center justify-center mb-3`}>
            <Send size={22} className="opacity-20 -rotate-12" />
          </div>
          <p className={`text-xs font-black ${mutedText} uppercase tracking-widest`}>No messages yet</p>
          <p className={`text-[11px] font-medium ${mutedText} mt-1`}>Be the first to say hi!</p>
        </div>
      ) : (
        messages.map((msg, idx) => {
          const isMe = msg.user_id === sessionUserId;
          // Cards render only from DB-validated structured kinds; typed
          // maps URLs / return markers are plain text (B3).
          const pin = locationPinCard(msg);
          const mapsUrl = pin?.mapsUrl ?? null;
          const isLocationMsg = Boolean(pin);
          const showSender = (idx === 0 || messages[idx - 1]?.user_id !== msg.user_id) && !isLocationMsg;
          const isEditing = editingMsgId === msg.id;
          // Optimistic prefixes: "opt-" (useChatRoom), "temp-"/"loc-" (location +
          // attachment placeholders) — none of these are persisted DB ids, so they
          // all get the optimistic treatment (no context menu, delivery marker).
          const isOptimistic =
            msg.id.startsWith("opt-") ||
            msg.id.startsWith("temp-") ||
            msg.id.startsWith("loc-");
          const senderName = isMe ? profile.display_name || "You" : msg.profiles?.display_name || "Member";
          const senderAvatar = isMe ? profile.avatar_url : msg.profiles?.avatar_url;
          const isSearchActive = Boolean(searchQuery.trim());
          const isMatch = matchingMsgIds.has(msg.id);
          const showDaySeparator =
            idx === 0 || chatDayKey(messages[idx - 1].created_at) !== chatDayKey(msg.created_at);

          return (
            <React.Fragment key={msg.id}>
              {showDaySeparator && (
                <div className="flex items-center gap-3 py-3" role="separator" aria-label={chatDayLabel(msg.created_at)}>
                  <span className={`flex-1 border-t ${border}`} aria-hidden="true" />
                  <span className={`text-[11px] font-bold ${mutedText} shrink-0`}>
                    {chatDayLabel(msg.created_at)}
                  </span>
                  <span className={`flex-1 border-t ${border}`} aria-hidden="true" />
                </div>
              )}
            <div
              className={`flex flex-col ${isMe ? "items-end" : "items-start"} ${showSender ? "mt-4" : "mt-0.5"}`}
            >
              {showSender && (
                <button
                  type="button"
                  aria-label={`View profile of ${senderName}`}
                  onClick={() =>
                    setSelectedUser({
                      user_id: msg.user_id,
                      display_name: isMe ? profile.display_name : msg.profiles?.display_name || "Member",
                      avatar_url: isMe ? profile.avatar_url : msg.profiles?.avatar_url,
                      reg_no: isMe ? profile.reg_no : undefined,
                      gender: isMe ? profile.gender : undefined,
                      bio: isMe ? profile.bio : undefined,
                      phone_number: isMe ? profile.phone_number : undefined,
                      is_student_verified: isMe ? profile.is_student_verified : msg.profiles?.is_student_verified,
                    })
                  }
                  className={`flex items-center gap-1.5 min-h-11 px-1 -mb-1 cursor-pointer hover:opacity-80 active:scale-95 transition-all rounded-lg focus-visible:outline-2 focus-visible:outline-[#FFC554] ${
                    isMe ? "flex-row-reverse" : ""
                  }`}
                >
                  <FastAvatar
                    src={senderAvatar}
                    name={senderName}
                    sizeClassName="w-4 h-4"
                    roundedClassName="rounded-full"
                    initialsClassName={`text-[8px] font-bold ${isDark ? "text-[#FFC554]" : "text-[#8A5A00]"}`}
                    fallbackBgClassName={isDark ? "bg-[#FFC554]/20" : "bg-[#FFC554]/15"}
                  />
                  <p
                    className={`text-[11px] font-semibold ${
                      isMe ? (isDark ? "text-[#FFC554]" : "text-[#8A5A00]") : mutedText
                    }`}
                  >
                    {isMe ? "You" : msg.profiles?.display_name || "Member"}
                  </p>
                </button>
              )}

              {isEditing ? (
                <div className={`w-full max-w-[85%] ${cardBg} border ${border} rounded-[18px] p-2 flex gap-2 items-center`}>
                  <input
                    autoFocus
                    value={editingContent}
                    onChange={(e) => setEditingContent(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveEditMessage();
                      if (e.key === "Escape") onCancelEdit();
                    }}
                    className="flex-1 bg-transparent text-[13px] font-medium outline-none"
                  />
                  <button
                    aria-label="Save edited message"
                    onClick={saveEditMessage}
                    className={`w-11 h-11 rounded-lg ${
                      isDark ? "bg-[#FFC554] text-black" : "bg-[#FFC554] text-black"
                    } flex items-center justify-center shrink-0 active:scale-90 focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
                  >
                    <Check size={13} strokeWidth={3} />
                  </button>
                  <button
                    aria-label="Cancel editing message"
                    onClick={onCancelEdit}
                    className={`w-11 h-11 rounded-lg ${isDark ? "bg-white/10 text-white" : "bg-black/5 text-zinc-800"} flex items-center justify-center shrink-0 active:scale-90 focus-visible:outline-2 focus-visible:outline-[#FFC554]`}
                  >
                    <X size={13} />
                  </button>
                </div>
              ) : (
                <div className={`flex items-center gap-0.5 w-full ${isMe ? "flex-row-reverse" : ""}`}>
                <div
                  className={`relative ${isLocationMsg ? "max-w-[calc(100%-48px)]" : "max-w-[calc(80%-8px)]"} group select-none transition-all duration-150 cursor-pointer ${
                    holdingMsgId === msg.id ? "scale-[0.97] opacity-85" : "active:scale-[0.99]"
                  } ${
                    isSearchActive
                      ? isMatch
                        ? isDark
                          ? "ring-2 ring-[#FFC554] rounded-[20px] shadow-[0_0_12px_rgba(255,197,84,0.35)] scale-[1.01] transition-all"
                          : "ring-2 ring-[#8A5A00] rounded-[20px] shadow-[0_0_12px_rgba(255,197,84,0.25)] scale-[1.01] transition-all"
                        : // De-emphasise non-matches by colour, not opacity:
                          // faded text fails contrast while searching.
                          "saturate-[0.35] transition-all"
                      : ""
                  }`}
                  onTouchStart={(e) => startHold(msg, e)}
                  onTouchMove={moveHold}
                  onTouchEnd={endHold}
                  onTouchCancel={endHold}
                  onMouseDown={(e) => startHold(msg, e)}
                  onMouseMove={moveHold}
                  onMouseUp={endHold}
                  onMouseLeave={endHold}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!isOptimistic && !editingMsgId) {
                      setActionMenuMsg(msg);
                    }
                  }}
                  onDoubleClick={() => isMe && !isOptimistic && !isLocationMsg && startEditMessage(msg)}
                >
                  {!mapsUrl ? (
                    (() => {
                      const returnInfo = returnTripCard(msg);
                      if (returnInfo) {
                        return (
                          <div
                            className={`px-4 py-3 text-[13px] font-medium shadow-sm break-words whitespace-pre-wrap ${
                              isMe
                                ? `${isDark ? "bg-[#FFC554] text-black" : "bg-[#FFC554] text-black"} rounded-[20px] rounded-tr-[4px] ${
                                    isOptimistic ? "opacity-60" : ""
                                  }`
                                : `${cardBg} border ${border} ${text} rounded-[20px] rounded-tl-[4px]`
                            }`}
                          >
                            <p className="font-semibold leading-relaxed">Return trip available! Check it out</p>
                            <p className="text-[11px] font-medium opacity-80 mt-0.5">
                              Shared by {senderName}
                            </p>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenReturnLoop(returnInfo.returnLoopId!);
                              }}
                              className={`mt-2.5 px-3 py-1.5 rounded-full flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider active:scale-95 transition-all shadow-sm ${
                                isMe
                                  ? isDark
                                    ? "bg-black text-white hover:bg-zinc-800"
                                    : "bg-white text-black hover:bg-zinc-100"
                                  : isDark
                                  ? "bg-[#FFC554] text-black hover:bg-[#FFC554]/90"
                                  : "bg-[#FFC554] text-black hover:bg-[#F5B93F]"
                              }`}
                            >
                              <Repeat size={12} strokeWidth={2.5} />
                              <span>View Return Ride</span>
                              <ChevronRight size={13} strokeWidth={2.5} />
                            </button>
                          </div>
                        );
                      }
                      return (
                        <div
                          className={`px-4 py-2.5 text-[13px] font-medium shadow-sm break-words whitespace-pre-wrap ${
                            isMe
                              ? `${isDark ? "bg-[#FFC554] text-black" : "bg-[#FFC554] text-black"} rounded-[18px] rounded-tr-[4px] ${
                                  isOptimistic ? "opacity-60" : ""
                                }`
                              : `${cardBg} border ${border} ${text} rounded-[18px] rounded-tl-[4px]`
                          }`}
                        >
                          {isHostUpdateCard(msg) && (
                            <p className="text-[11px] font-black uppercase tracking-wider opacity-80 mb-1">
                              Host update · {senderName}
                            </p>
                          )}
                          {msg.content}
                        </div>
                      );
                    })()
                  ) : (
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        if (didTriggerHoldRef.current) {
                          e.preventDefault();
                          didTriggerHoldRef.current = false;
                        }
                      }}
                      className={`block w-[240px] max-w-[80vw] p-3 rounded-[20px] border shadow-sm transition-all active:scale-[0.98] ${
                        isDark
                          ? "bg-[#18181B] border-white/10 text-white shadow-black/40"
                          : "bg-white border-zinc-200/80 text-zinc-900 shadow-zinc-200/60"
                      }`}
                    >
                      {/* Main Content: Accent Circle + Title + Subtitle */}
                      <div className="flex items-center gap-2.5">
                        <div
                          className="w-10 h-10 rounded-full bg-rose-500 flex items-center justify-center shrink-0 shadow-sm"
                        >
                          <Navigation
                            size={18}
                            className="fill-white text-white"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            {/* Theme comes from the app (isDark), not the OS
                                prefers-color-scheme the dark: variant follows. */}
                            <h4 className={`font-bold text-[13px] tracking-tight leading-tight ${isDark ? "text-white" : "text-zinc-900"}`}>
                              Location pin
                            </h4>
                            <div className={`flex items-center px-1.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[10px] font-bold shrink-0 ${isDark ? "text-emerald-400" : "text-emerald-800"}`}>
                              <span>One-time pin</span>
                            </div>
                          </div>
                          <p className={`text-[11px] font-medium mt-0.5 ${isDark ? "text-zinc-400" : "text-zinc-600"}`}>
                            Shared by {senderName} · stays in chat history
                          </p>
                        </div>
                      </div>

                      {/* Bottom Action Bar */}
                      <div className={`border-t pt-2 mt-2.5 flex items-center justify-between ${isDark ? "border-white/10 text-zinc-400" : "border-zinc-200 text-zinc-600"}`}>
                        <div className="flex items-center gap-1.5">
                          <MapIcon size={13} strokeWidth={2.2} aria-hidden="true" />
                          <span className="text-[11px] font-bold tracking-widest uppercase">OPEN IN MAPS</span>
                        </div>
                        <ChevronRight size={14} strokeWidth={2.5} aria-hidden="true" />
                      </div>
                    </a>
                  )}
                </div>
                  {/* Message options: always visible (not hover/long-press
                      only) with a full 44px touch target beside the bubble. */}
                  {!isOptimistic && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActionMenuMsg(msg);
                      }}
                      aria-label={`Message options for message from ${senderName}`}
                      className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-[#FFC554]"
                    >
                      <span
                        className={`w-7 h-7 rounded-full flex items-center justify-center shadow-sm transition-all ${
                          isDark
                            ? "bg-white/10 hover:bg-white/20 text-zinc-200"
                            : "bg-black/5 hover:bg-black/10 text-zinc-700"
                        }`}
                      >
                        <MoreHorizontal size={14} aria-hidden="true" />
                      </span>
                    </button>
                  )}
                </div>
              )}

              {/* Full-strength muted text at 11px: the old 9px at 40% opacity
                  failed contrast in every theme. */}
              <div className="flex items-center gap-1.5 mt-1 px-1">
                <time dateTime={msg.created_at} className={`text-[11px] font-medium ${mutedText}`}>
                  {formatTime(msg.created_at)}
                </time>
                {msg.edited_at && <span className={`text-[11px] ${mutedText} italic`}>edited</span>}
              </div>
            </div>
            </React.Fragment>
          );
        })
      )}
      <div ref={messagesEndRef} />
    </div>
  );
}
