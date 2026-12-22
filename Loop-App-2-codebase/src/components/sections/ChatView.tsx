"use client";

import React, { useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { useLoop } from "@/lib/LoopContext";
import { toast } from "@/components/ui/NativeToast";
import UserProfileModal from "./UserProfileModal";
import { ChatHeader } from "@/components/chat/ChatHeader";
import { MessageList } from "@/components/chat/MessageList";
import { ChatComposer } from "@/components/chat/ChatComposer";
import { MessageActionModal } from "@/components/chat/MessageActionModal";
import { useChatRoom } from "@/components/chat/useChatRoom";
import { LocationDeniedBanner } from "@/components/chat/LocationDeniedBanner";
import { REMOVED_FROM_RIDE_MESSAGE } from "@/lib/rideState";

export default function ChatView() {
  const {
    session,
    selectedLoop,
    setSelectedLoop,
    profile,
    formatTime,
    theme,
    setView,
    userJoinedLoops,
    userLoops,
    isJoining,
    activeLoops,
    triggerSos,
    emergencyContacts = [],
    isMessageSearchOpen,
    setIsMessageSearchOpen,
    markLoopAsRead,
  } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText, text } = theme;

  // Guard against unauthorized chat access (IDOR & URL / state manipulation defense)
  useEffect(() => {
    if (!selectedLoop?.id) {
      setView("home");
      return;
    }

    let isCancelled = false;

    const verifyAccess = async () => {
      // 1. If user is creator, access is granted
      if (selectedLoop.creator_id === session.user.id || userLoops.includes(selectedLoop.id)) return;

      // 2. If user is already in local joined loops state, access is granted
      if (userJoinedLoops.includes(selectedLoop.id)) return;

      // 3. If joining is in flight, do not kick out
      if (isJoining) return;

      // 4. If not in local cache, verify membership with database
      const { data, error } = await supabase
        .from("loop_members")
        .select("loop_id")
        .eq("loop_id", selectedLoop.id)
        .eq("user_id", session.user.id)
        .maybeSingle();

      if (isCancelled) return;

      if (userJoinedLoops.includes(selectedLoop.id)) return;

      if (!data || error) {
        const { data: banned } = await supabase.rpc("is_banned_from_loop", {
          p_loop_id: selectedLoop.id,
        });
        if (isCancelled) return;
        toast.error(
          banned === true
            ? REMOVED_FROM_RIDE_MESSAGE
            : "Access denied: You must join this ride to access the group chat."
        );
        setView("home");
      }
    };

    verifyAccess();

    return () => {
      isCancelled = true;
    };
  }, [selectedLoop?.id, selectedLoop?.creator_id, session.user.id, userJoinedLoops, userLoops, isJoining, setView]);

  // Unread badges clear on chat entry only — opening ride details must
  // not mark messages read.
  useEffect(() => {
    if (selectedLoop?.id) markLoopAsRead(selectedLoop.id);
  }, [selectedLoop?.id, markLoopAsRead]);

  const room = useChatRoom({
    session,
    selectedLoop,
    setSelectedLoop,
    profile,
    userJoinedLoops,
    userLoops,
    activeLoops,
    setView,
  });
  const {
    newMessage,
    actionMenuMsg,
    setActionMenuMsg,
    members,
    selectedUser,
    setSelectedUser,
    avatarErrors,
    isSharingLocation,
    searchQuery,
    setSearchQuery,
    matchingMsgIds,
    sendMessage,
    deleteMessage,
    handleInputChange,
    handleShareLocation,
    handleShare,
  } = room;

  if (!selectedLoop) return null;

  const isHost = selectedLoop?.creator_id === session.user.id;

  return (
    <div className="flex-1 flex flex-col relative z-10 overflow-hidden">
      <ChatHeader
        members={members}
        sessionUserId={session.user.id}
        currentProfile={profile}
        avatarErrors={avatarErrors}
        isDark={isDark}
        isPaper={isPaper}
        border={border}
        cardBg={cardBg}
        mutedText={mutedText}
        text={text}
        onSelectUser={setSelectedUser}
        onViewRideDetails={() => setView("ride-details")}
        onTriggerSos={triggerSos}
        hasEmergencyContacts={emergencyContacts.length > 0}
        onShareLocation={handleShareLocation}
        isSharingLocation={isSharingLocation}
        onShareInvite={handleShare}
        isMessageSearchOpen={isMessageSearchOpen}
        onCloseSearch={() => {
          setIsMessageSearchOpen(false);
          setSearchQuery("");
        }}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        matchingCount={matchingMsgIds.size}
      />

      {room.locationDenied && (
        <LocationDeniedBanner
          isDark={isDark}
          isPaper={isPaper}
          border={border}
          cardBg={cardBg}
          mutedText={mutedText}
          text={text}
          isRetrying={isSharingLocation}
          onRetry={handleShareLocation}
          onDismiss={room.dismissLocationDenied}
        />
      )}

      {room.chatReadOnly && (
        <div
          role="status"
          className="mx-4 mt-2 px-3.5 py-2.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-red-400 text-[11px] font-bold leading-relaxed"
        >
          {room.chatReadOnly}
        </div>
      )}

      <MessageList room={room} />

      <ChatComposer
        readOnlyReason={room.chatReadOnly}
        newMessage={newMessage}
        onInputChange={handleInputChange}
        onSendMessage={sendMessage}
        cardBg={cardBg}
        border={border}
        isDark={isDark}
      />

      <UserProfileModal user={selectedUser} isOpen={!!selectedUser} onClose={() => setSelectedUser(null)} loopId={selectedLoop?.id} departureTime={selectedLoop?.departure_time} rideStatus={selectedLoop?.status} />

      <MessageActionModal
        actionMenuMsg={actionMenuMsg}
        sessionUserId={session.user.id}
        isHost={isHost}
        isDark={isDark}
        isPaper={isPaper}
        cardBg={cardBg}
        border={border}
        text={text}
        mutedText={mutedText}
        formatTime={formatTime}
        onClose={() => setActionMenuMsg(null)}
        onStartEdit={room.startEditMessage}
        onDeleteMessage={deleteMessage}
        canEdit={!room.chatReadOnly}
      />
    </div>
  );
}
