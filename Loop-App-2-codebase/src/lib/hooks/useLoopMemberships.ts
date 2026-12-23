"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import { toast } from "@/components/ui/NativeToast";
import { haptic } from "@/lib/haptics";
import type { Session } from "@supabase/supabase-js";
import type { Loop, Profile, View } from "@/lib/types";
import { mapJoinLoopError, REMOVED_FROM_RIDE_MESSAGE } from "@/lib/rideState";
import { markNotificationPromptPending } from "@/lib/reminders";
import { dispatchNotificationPushes } from "@/lib/trust";
import { isProfileCompleteForRide } from "@/lib/profileCompleteness";

interface UseLoopMembershipsOptions {
  session: Session;
  profile: Profile;
  setView: (v: View) => void;
  selectedLoop: Loop | null;
  setSelectedLoop: (l: Loop | null) => void;
  setActiveLoops: React.Dispatch<React.SetStateAction<Loop[]>>;
  setChatSource: (s: "ride-details" | "chat-list") => void;
  setShowGenderSelect: (v: boolean) => void;
  setPendingAction: (a: { type: "create" | "join"; data?: Loop } | null) => void;
  fetchLoops: (force?: boolean) => Promise<void>;
}

export function useLoopMemberships({
  session,
  profile,
  setView,
  setSelectedLoop,
  setActiveLoops,
  setChatSource,
  setShowGenderSelect,
  setPendingAction,
  fetchLoops,
}: UseLoopMembershipsOptions) {
  const [isJoining, setIsJoining] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const [userJoinedLoops, setUserJoinedLoops] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const cached = localStorage.getItem(`loop_joined_loops_${session.user.id}`);
        if (cached) return JSON.parse(cached);
      } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }
    }
    return [];
  });

  const [userLoops, setUserLoops] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const cached = localStorage.getItem(`loop_created_loops_${session.user.id}`);
        if (cached) return JSON.parse(cached);
      } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }
    }
    return [];
  });

  const userJoinedLoopsRef = useRef(userJoinedLoops);
  useEffect(() => {
    userJoinedLoopsRef.current = userJoinedLoops;
    if (typeof window !== "undefined" && session?.user?.id) {
      try {
        localStorage.setItem(`loop_joined_loops_${session.user.id}`, JSON.stringify(userJoinedLoops));
      } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }
    }
  }, [userJoinedLoops, session?.user?.id]);

  const userLoopsRef = useRef(userLoops);
  useEffect(() => {
    userLoopsRef.current = userLoops;
    if (typeof window !== "undefined" && session?.user?.id) {
      try {
        localStorage.setItem(`loop_created_loops_${session.user.id}`, JSON.stringify(userLoops));
      } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }
    }
  }, [userLoops, session?.user?.id]);

  const lastFetchMembershipsTimeRef = useRef<number>(0);
  const isFetchingMembershipsRef = useRef<boolean>(false);
  // A forced refresh (e.g. right after a waitlist claim) that arrives
  // while an older fetch is in flight must not be dropped: the older
  // fetch may have read membership before the claim committed and
  // would overwrite joined state with the stale list.
  const pendingForceMembershipsRef = useRef<boolean>(false);
  const fetchUserMembershipsRef = useRef<(force?: boolean) => Promise<void>>(
    async () => {}
  );

  const fetchUserMemberships = useCallback(
    async (force = false) => {
      const now = Date.now();
      if (!force && now - lastFetchMembershipsTimeRef.current < 15000) {
        return;
      }
      if (isFetchingMembershipsRef.current) {
        if (force) pendingForceMembershipsRef.current = true;
        return;
      }
      isFetchingMembershipsRef.current = true;
      lastFetchMembershipsTimeRef.current = now;

      try {
        const [{ data: joinedData }, { data: creatorData }] = await Promise.all([
          supabase.from("loop_members").select("loop_id").eq("user_id", session.user.id),
          supabase.from("loops").select("id").eq("creator_id", session.user.id),
        ]);

        if (joinedData) {
          const joinedIds = (joinedData as { loop_id: string }[]).map((m) => m.loop_id);
          setUserJoinedLoops(joinedIds);
          if (typeof window !== "undefined") {
            try {
              localStorage.setItem(`loop_joined_loops_${session.user.id}`, JSON.stringify(joinedIds));
            } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }
          }
        }
        if (creatorData) {
          const creatorIds = (creatorData as { id: string }[]).map((l) => l.id);
          setUserLoops(creatorIds);
          if (typeof window !== "undefined") {
            try {
              localStorage.setItem(`loop_created_loops_${session.user.id}`, JSON.stringify(creatorIds));
            } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }
          }
        }
      } catch (err) {
        logger.warn("Error fetching memberships:", err);
      } finally {
        isFetchingMembershipsRef.current = false;
        if (pendingForceMembershipsRef.current) {
          pendingForceMembershipsRef.current = false;
          void fetchUserMembershipsRef.current(true);
        }
      }
    },
    [session.user.id]
  );
  useEffect(() => {
    fetchUserMembershipsRef.current = fetchUserMemberships;
  }, [fetchUserMemberships]);

  const joinLoop = useCallback(
    async (loop: Loop, profileOverride?: Partial<Profile>) => {
      const currentGender = profileOverride?.gender || profile.gender;
      const currentName = profileOverride?.display_name || profile.display_name;
      const currentReg = profileOverride?.reg_no || profile.reg_no;

      // Faculty/allowlisted accounts have no reg-no and are not forced
      // through gender either (profileCompleteness); students still are.
      if (
        !isProfileCompleteForRide(
          { display_name: currentName || "", gender: currentGender, reg_no: currentReg },
          session.user.email
        )
      ) {
        setPendingAction({ type: "join", data: loop });
        setShowGenderSelect(true);
        return;
      }
      // No local capacity block: member_count here can be stale, and the DB
      // capacity trigger is the authority. Its rejection is surfaced below.
      if (loop.is_female_only && currentGender !== "female" && loop.creator_id !== session.user.id) {
        toast.error("This ride is female-only (self-reported gender).");
        return;
      }

      if (isJoining) return;
      setIsJoining(true);

      try {
        const { error } = await supabase.from("loop_members").insert({
          loop_id: loop.id,
          user_id: session.user.id,
        });

        if (error && error.code !== "23505") {
          logger.error("Failed to insert loop membership:", error);
          let message = mapJoinLoopError(error.message);
          if (!message) {
            // RLS rejections are generic; probe whether this is a host ban
            // (the definer RPC works even though the banned user cannot
            // necessarily SELECT the ban row) so the toast can be honest.
            const { data: banned } = await supabase.rpc("is_banned_from_loop", {
              p_loop_id: loop.id,
            });
            if (banned === true) {
              message = REMOVED_FROM_RIDE_MESSAGE;
            } else {
              const { data: ownBan } = await supabase
                .from("loop_bans")
                .select("loop_id")
                .eq("loop_id", loop.id)
                .eq("user_id", session.user.id)
                .maybeSingle();
              if (ownBan) message = REMOVED_FROM_RIDE_MESSAGE;
            }
          }
          toast.error(message || "Failed to join loop. Please try again.");
          return;
        }

        const previousJoined = userJoinedLoopsRef.current;
        const isAlreadyMember = previousJoined.includes(loop.id);
        // No optimistic member_count change: the refetch below (and
        // the feed poll) own the count. Doing both double-counted
        // the user's own join.
        const updatedLoop = loop;

        const nextJoined = Array.from(new Set([...previousJoined, loop.id]));
        userJoinedLoopsRef.current = nextJoined;
        setUserJoinedLoops(nextJoined);
        try {
          localStorage.setItem(`loop_joined_loops_${session.user.id}`, JSON.stringify(nextJoined));
        } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }

        setSelectedLoop(updatedLoop);
        setChatSource("ride-details");
        setView("chat");
        haptic.success();
        toast.success("Joined loop!");

        // First join (or first create) is when the one-time
        // notification opt-in prompt may show; it self-suppresses
        // once answered or when permission is already decided.
        if (!isAlreadyMember) {
          markNotificationPromptPending(session.user.id);
        }

        // Fire-and-forget host notification. The server derives the
        // recipient and copy from the verified membership; the client only
        // names the ride. A failure here must never affect the join.
        if (!error && !isAlreadyMember && loop.creator_id !== session.user.id && session.access_token) {
          void fetch("/api/push/notify-join", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ loopId: loop.id }),
            keepalive: true,
          }).catch((notifyErr) => {
            logger.warn("Join notification request failed:", notifyErr);
          });
        }

        fetchLoops(true);
        fetchUserMemberships(true);
      } catch (err) {
        logger.error("joinLoop error:", err);
        toast.error("Failed to join loop. Please try again.");
      } finally {
        setIsJoining(false);
      }
    },
    [profile, session.user.id, session.user.email, session.access_token, isJoining, fetchLoops, fetchUserMemberships, setSelectedLoop, setView, setChatSource, setPendingAction, setShowGenderSelect]
  );

  const deleteLoop = useCallback(
    async (loopId: string) => {
      if (!loopId) {
        toast.error("Invalid loop reference");
        return;
      }
      if (isDeleting) return;

      setIsDeleting(true);
      try {
        // delete_loop is a soft-cancel (status -> 'cancelled') gated by RLS.
        // It RETURNS the cancelled row(s); an empty result means the ride was
        // not found or is not owned by the caller — never treat that as success.
        const { data: rpcRows, error: rpcError } = await supabase.rpc("delete_loop", {
          loop_id: loopId,
        });
        const cancelledRows = Array.isArray(rpcRows) ? rpcRows : [];

        if (!rpcError && cancelledRows.length > 0) {
          toast.success("Ride cancelled for everyone");
        } else {
          if (rpcError) {
            logger.warn("delete_loop RPC failed, falling back to direct table update:", rpcError);
          }
          const { data: updateRows, error: updateError } = await supabase
            .from("loops")
            .update({ status: "cancelled" })
            .eq("id", loopId)
            .select("id");

          if (updateError) {
            logger.error("Error deleting loop:", updateError);
            toast.error(updateError.message || "Failed to delete ride");
            return;
          }
          if (!updateRows || updateRows.length === 0) {
            // RLS filtered the row out — the caller does not own this ride.
            toast.error("Ride not found or you are not the host");
            return;
          }
          toast.success("Ride cancelled for everyone");
        }

        // Fire-and-forget member notification. The server verifies the
        // caller is the host and the ride is actually cancelled, derives
        // recipients (joined members, not the host) and fixed copy, and
        // dedupes repeat calls. A failure here must never affect the cancel.
        if (session.access_token) {
          void fetch("/api/push/notify-cancel", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({ loopId }),
            keepalive: true,
          }).catch((notifyErr) => {
            logger.warn("Cancel notification request failed:", notifyErr);
          });
        }

        // Cancelling expires the waitlist in the DB trigger; dispatch
        // any pending notification pushes now instead of waiting for an
        // unrelated event (FRESH4 major 3).
        void dispatchNotificationPushes(session.access_token);

        setActiveLoops((prev) => prev.filter((l) => l.id !== loopId));
        setUserLoops((prev) => prev.filter((id) => id !== loopId));
        setSelectedLoop(null);
        setView("home");
        fetchLoops(true);
        fetchUserMemberships(true);
      } catch (err: unknown) {
        logger.error("Unexpected error deleting loop:", err);
        toast.error("Failed to delete ride");
      } finally {
        setIsDeleting(false);
      }
    },
    [isDeleting, session.access_token, setView, fetchLoops, fetchUserMemberships, setSelectedLoop, setActiveLoops]
  );

  const leaveLoop = useCallback(
    async (loopId: string) => {
      // Server first, then local state: no optimistic count decrement
      // (the refetch below owns the count; both together
      // double-counted) and no "Left loop" toast before the delete lands.
      const { error } = await supabase
        .from("loop_members")
        .delete()
        .eq("loop_id", loopId)
        .eq("user_id", session.user.id);
      if (error) {
        logger.error("Failed to leave loop:", error);
        toast.error("Failed to leave loop");
        return;
      }

      setUserJoinedLoops((prev) => {
        const next = prev.filter((id) => id !== loopId);
        try {
          localStorage.setItem(`loop_joined_loops_${session.user.id}`, JSON.stringify(next));
        } catch (err) { logger.error("src/lib/hooks/useLoopMemberships.ts: swallowed non-fatal error", err); }
        return next;
      });
      // Leaving may promote the first waitlisted student: the DB trigger
      // creates their 15-minute offer + in-app notification, but the push
      // only goes out when the outbox dispatch is kicked. Kick it now —
      // previously the offer could expire before any unrelated dispatch
      // (FRESH4 major 3). Best-effort; never blocks leaving.
      void dispatchNotificationPushes(session.access_token);

      setView("home");
      haptic.warning();
      toast.success("Left loop");
      fetchLoops(true);
      fetchUserMemberships(true);
    },
    [session.user.id, session.access_token, setView, fetchLoops, fetchUserMemberships]
  );

  return {
    userJoinedLoops,
    setUserJoinedLoops,
    userLoops,
    setUserLoops,
    isJoining,
    isDeleting,
    fetchUserMemberships,
    joinLoop,
    deleteLoop,
    leaveLoop,
    userJoinedLoopsRef,
    userLoopsRef,
  };
}
