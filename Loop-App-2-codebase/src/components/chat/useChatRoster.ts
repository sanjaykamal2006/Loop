"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import { toast } from "@/components/ui/NativeToast";
import type { Loop, LoopMember, Profile, View } from "@/lib/types";
import type { Session } from "@supabase/supabase-js";
import type { UserProfileData } from "@/components/sections/UserProfileModal";
import { REMOVED_FROM_RIDE_MESSAGE } from "@/lib/rideState";
import { fetchLoopRoster } from "@/lib/loopDisplay";

interface UseChatRosterOptions {
  session: Session;
  selectedLoop: Loop | null;
  setSelectedLoop: (loop: Loop | null) => void;
  profile: Profile;
  userLoops: string[];
  setView: (view: View) => void;
}

export function useChatRoster({
  session,
  selectedLoop,
  setSelectedLoop,
  profile,
  userLoops,
  setView,
}: UseChatRosterOptions) {
  // Tagged by ride (FRESH5 major 5): the previous ride's roster must
  // never render in the next ride's chat, and a late roster response
  // for the old ride must never overwrite the new one.
  const [membersState, setMembersState] = useState<{
    loopId: string | null;
    list: LoopMember[];
  }>({ loopId: null, list: [] });
  const members =
    membersState.loopId === selectedLoop?.id ? membersState.list : [];
  const setMembers = useCallback(
    (list: LoopMember[]) =>
      setMembersState({ loopId: selectedLoop?.id ?? null, list }),
    [selectedLoop?.id]
  );
  const [selectedUser, setSelectedUser] = useState<UserProfileData | null>(null);
  const selectedLoopIdRef = useRef<string | null>(selectedLoop?.id ?? null);
  useEffect(() => {
    selectedLoopIdRef.current = selectedLoop?.id ?? null;
    setSelectedUser(null);
  }, [selectedLoop?.id]);

  const fetchMembers = useCallback(
    async (loopId: string) => {
      try {
        // Roster via display RPC (20261119): members/creator get full
        // profile fields; direct loop_members/profiles reads are
        // member-scoped at the table level.
        const roster = await fetchLoopRoster(loopId);
        if (selectedLoopIdRef.current !== loopId) return;
        if (!roster) {
          logger.warn("fetchMembers roster query failed");
          return;
        }

        const rawMemberRows = roster;
        const userIds = Array.from(new Set(rawMemberRows.map((r) => r.user_id)));

        if (!selectedLoop || selectedLoop.id !== loopId) return;
        const isCreator = selectedLoop.creator_id === session?.user?.id || userLoops.includes(loopId);
        // Membership from the DB rows just fetched — not the local joined
        // list, which is stale exactly when it matters (host just removed
        // this user; realtime/poll lands here first).
        const isMember = userIds.includes(session?.user?.id);

        if (!isCreator && !isMember) {
          const { data: checkRow } = await supabase
            .from("loop_members")
            .select("loop_id")
            .eq("loop_id", loopId)
            .eq("user_id", session?.user?.id)
            .maybeSingle();

          if (!checkRow) {
            // Distinguish "host removed + banned you" from "never joined".
            const { data: banned } = await supabase.rpc("is_banned_from_loop", {
              p_loop_id: loopId,
            });
            toast.error(
              banned === true
                ? REMOVED_FROM_RIDE_MESSAGE
                : "You must join this ride to view its chat."
            );
            setView("home");
            setSelectedLoop(null);
            return;
          }
          if (session?.user?.id && !userIds.includes(session.user.id)) {
            userIds.push(session.user.id);
          }
        } else if (isCreator && session?.user?.id && !userIds.includes(session.user.id)) {
          // Creator whose auto-enrolment failed still belongs in the roster.
          userIds.push(session.user.id);
        }

        const { data: contacts } = await supabase.rpc("get_loop_contacts", {
          target_loop_id: loopId,
        });

        const profMap: Record<string, NonNullable<LoopMember["profiles"]>> = {};
        for (const row of rawMemberRows) {
          if (row.profiles) profMap[row.user_id] = row.profiles;
        }

        const contactsMap = new Map<string, string>();
        if (contacts && Array.isArray(contacts)) {
          (contacts as { user_id?: string; phone_number?: string }[]).forEach((c) => {
            if (c.user_id && c.phone_number) {
              contactsMap.set(c.user_id, c.phone_number);
            }
          });
        }

        const memberList: LoopMember[] = [...rawMemberRows];
        if (isCreator && session?.user?.id && !memberList.some((r) => r.user_id === session.user.id)) {
          memberList.push({ user_id: session.user.id, profiles: null });
        }

        const formatted = memberList.map((r) => {
          const isMe = r.user_id === session.user.id;
          const fetchedProf = profMap[r.user_id] || {};
          const contactPhone = contactsMap.get(r.user_id) || "";
          return {
            user_id: r.user_id,
            profiles: {
              display_name: isMe
                ? profile.display_name || fetchedProf.display_name || "You"
                : fetchedProf.display_name || "Member",
              avatar_url: isMe ? profile.avatar_url || fetchedProf.avatar_url : fetchedProf.avatar_url,
              reg_no: isMe ? profile.reg_no || fetchedProf.reg_no : fetchedProf.reg_no,
              gender: isMe ? profile.gender || fetchedProf.gender : fetchedProf.gender,
              bio: isMe ? profile.bio || fetchedProf.bio : fetchedProf.bio,
              phone_number: isMe ? profile.phone_number || contactPhone : contactPhone,
              is_student_verified: isMe ? profile.is_student_verified : fetchedProf.is_student_verified,
            },
          };
        });

        if (selectedLoopIdRef.current !== loopId) return;
        setMembersState({ loopId, list: formatted });
      } catch (e) {
        logger.error("fetchMembers error:", e);
      }
    },
    [selectedLoop, session, userLoops, setView, setSelectedLoop, profile]
  );

  return {
    members,
    setMembers,
    selectedUser,
    setSelectedUser,
    fetchMembers,
  };
}
