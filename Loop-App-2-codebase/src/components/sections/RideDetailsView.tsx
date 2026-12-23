"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { logger } from "@/lib/logger";
import { supabase } from "@/lib/supabase";
import { useLoop } from "@/lib/LoopContext";
import { Hourglass, MapPin, Clock, XCircle, CheckCircle2, Shield, Repeat, Users } from "lucide-react";
import { toast } from "@/components/ui/NativeToast";
import type { LoopMember } from "@/lib/types";
import UserProfileModal, { UserProfileData } from "./UserProfileModal";
import EditLoopModal from "./EditLoopModal";
import { triggerHaptic } from "@/lib/haptics";
import { formatDepartureFull } from "@/lib/dateFormatter";
import { LRUCache } from "@/lib/cache";
import { buildRideInviteUrl, shareRideInvite } from "@/lib/rideLink";
import { buildWhatsAppShareUrl } from "@/lib/whatsapp";
import { PassengerList } from "@/components/ride/PassengerList";
import { PhoneShareToggle } from "@/components/ride/PhoneShareToggle";
import { RideActionButtons } from "@/components/ride/RideActionButtons";
import { chatReadOnlyMessage, isRideInProgress, isRidePast } from "@/lib/rideState";
import {
  WAITLIST_COPY,
  claimWaitlistSeat,
  fetchWaitlistStatus,
  joinWaitlist,
  leaveWaitlist,
  type WaitlistStatus,
} from "@/lib/waitlist";
import { dispatchNotificationPushes } from "@/lib/trust";
import { fetchLoopRoster, fetchDisplayProfiles } from "@/lib/loopDisplay";
import { LOOP_SELECT_COLUMNS } from "@/lib/loopFeed";
import { startVisibilityPolling } from "@/lib/polling";
import { Ban, Undo2 } from "lucide-react";
import ModalPortal from "@/components/ui/ModalPortal";

/**
 * Ride-details poll cadence (chat-only realtime): roster, ride row
 * and waitlist status used to update over a `members-<id>` channel
 * plus the global channel. Now they poll every 25s + 0–5s jitter
 * while visible (paused hidden, instant on return/focus): a join,
 * leave, host edit/cancel or waitlist offer shows within 30s worst
 * case; push is the instant path for offers/cancels. Own actions
 * (join/leave/remove/waitlist) still refresh immediately.
 */
export const RIDE_DETAILS_POLL_MS = 25_000;
export const RIDE_DETAILS_POLL_JITTER_MS = 5_000;

interface BannedMember {
  user_id: string;
  created_at: string | null;
  profiles: { display_name: string | null; avatar_url: string | null } | null;
}

// Keyed by `${userId}:${loopId}` and phone-stripped: a module-level cache
// keyed by loopId alone could serve one account's roster (with phone
// numbers) to the next account on a shared device if sign-out did not
// reload the page.
const membersCache = new LRUCache<string, LoopMember[]>({ maxSize: 30 });

function membersCacheKey(userId: string | undefined, loopId: string): string | null {
  return userId ? `${userId}:${loopId}` : null;
}

function stripMemberPhones(members: LoopMember[]): LoopMember[] {
  return members.map((m) => ({
    ...m,
    profiles: m.profiles ? { ...m.profiles, phone_number: "" } : m.profiles,
  }));
}

export default function RideDetailsView() {
  const {
    session,
    profile,
    selectedLoop,
    userJoinedLoops,
    userLoops,
    joinLoop,
    deleteLoop,
    leaveLoop,
    isJoining,
    isDeleting,
    setSelectedLoop,
    setView,
    fetchLoops,
    fetchUserMemberships,
    theme,
    setChatSource,
    setCreatePrefill,
    triggerSos,
    emergencyContacts = [],
    setShowTermsModal,
  } = useLoop();
  const { isDark, isPaper, border, cardBg, mutedText, modalBackdrop } = theme;
  const currentUserId = session?.user?.id;

  const getOfflineFallbackMembers = useCallback((loopId?: string): LoopMember[] => {
    if (!loopId) return [];
    const cacheKey = membersCacheKey(currentUserId, loopId);
    const fromMem = cacheKey ? membersCache.get(cacheKey) : undefined;
    if (fromMem && fromMem.length > 0) return fromMem;
    if (typeof window !== "undefined" && currentUserId) {
      try {
        // Per-user scoped key: a shared device must never serve one
        // account's cached roster to the next account.
        const stored = localStorage.getItem(`loop_members_${currentUserId}_${loopId}`);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed) && parsed.length > 0) {
            // Strip phone numbers defensively (legacy entries cached them).
            return parsed.map((m: LoopMember) => ({
              ...m,
              profiles: m.profiles ? { ...m.profiles, phone_number: "" } : m.profiles,
            }));
          }
        }
      } catch (err) { logger.error("src/components/sections/RideDetailsView.tsx: swallowed non-fatal error", err); }
    }
    if (selectedLoop && (selectedLoop.creator_id === currentUserId || userLoops.includes(loopId))) {
      return [
        {
          user_id: currentUserId || selectedLoop.creator_id || "creator",
          profiles: {
            display_name: profile.display_name || selectedLoop.creator?.display_name || "You",
            avatar_url: profile.avatar_url || selectedLoop.creator?.avatar_url,
            gender: profile.gender || "",
            reg_no: profile.reg_no,
            bio: profile.bio,
            phone_number: profile.phone_number,
            is_student_verified: profile.is_student_verified,
          },
        },
      ];
    }
    return [];
  }, [selectedLoop, currentUserId, userLoops, profile]);

  // Per-ride tagged state (FRESH5 major 5): roster/waitlist/bans/
  // no-show marks from a previous ride must never render on the next
  // ride, and a late response for the old ride must never overwrite
  // the new ride's state. Everything below is tagged with its ride id
  // and only derived for display when the tag matches the open ride.
  const [membersState, setMembersState] = useState<{
    loopId: string | null;
    members: LoopMember[];
  }>(() => ({
    loopId: selectedLoop?.id ?? null,
    members: getOfflineFallbackMembers(selectedLoop?.id),
  }));
  const loopMembers =
    membersState.loopId === selectedLoop?.id ? membersState.members : [];
  const [isLoadingMembers, setIsLoadingMembers] = useState(() => {
    return getOfflineFallbackMembers(selectedLoop?.id).length === 0;
  });
  const [selectedUser, setSelectedUser] = useState<UserProfileData | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState<{ userId: string; name: string } | null>(null);
  const [bannedState, setBannedState] = useState<{
    loopId: string | null;
    list: BannedMember[];
  }>({ loopId: null, list: [] });
  const bannedMembers =
    bannedState.loopId === selectedLoop?.id ? bannedState.list : [];
  const [waitlistState, setWaitlistState] = useState<{
    loopId: string | null;
    status: WaitlistStatus | null;
  }>({ loopId: null, status: null });
  const waitlist =
    waitlistState.loopId === selectedLoop?.id ? waitlistState.status : null;
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [noShowState, setNoShowState] = useState<{
    loopId: string | null;
    marks: ReadonlySet<string>;
  }>({ loopId: null, marks: new Set() });
  const noShowMarks =
    noShowState.loopId === selectedLoop?.id ? noShowState.marks : new Set<string>();
  // Viewer's DB-confirmed per-ride phone consent, tagged with its ride
  // so a stale value from another ride is never used (null = unloaded).
  const [viewerPhoneSharing, setViewerPhoneSharing] = useState<{
    loopId: string;
    shared: boolean;
  } | null>(null);
  const viewerPhoneSharedRef = useRef<{ loopId: string; shared: boolean } | null>(null);
  const viewerPhoneShared =
    viewerPhoneSharing && selectedLoop && viewerPhoneSharing.loopId === selectedLoop.id
      ? viewerPhoneSharing.shared
      : null;
  const selectedLoopRef = React.useRef(selectedLoop);
  useEffect(() => {
    selectedLoopRef.current = selectedLoop;
  }, [selectedLoop]);
  // Consent reset reflection: when departure moves earlier the DB turns
  // everyone's phone sharing off. Drop the cached viewer consent so the
  // roster placeholders stop claiming sharing is on; the toggle remounts
  // (keyed by departure below) and re-reads the DB value.
  const prevDepartureRef = React.useRef<{ loopId: string; departure: string } | null>(null);
  useEffect(() => {
    if (!selectedLoop?.id || !selectedLoop.departure_time) return;
    const prev = prevDepartureRef.current;
    prevDepartureRef.current = {
      loopId: selectedLoop.id,
      departure: selectedLoop.departure_time,
    };
    if (
      prev &&
      prev.loopId === selectedLoop.id &&
      new Date(selectedLoop.departure_time).getTime() <
        new Date(prev.departure).getTime()
    ) {
      viewerPhoneSharedRef.current = null;
      setViewerPhoneSharing(null);
      toast.info(
        "Departure moved earlier — phone sharing was reset to off for everyone. Opt in again if you still want to share."
      );
    }
  }, [selectedLoop?.id, selectedLoop?.departure_time]);

  // A one-minute heartbeat keeps the "past departure" derivation reactive and
  // pure: Date.now() is read inside a timer callback / initializer, never
  // directly during render (react-hooks/purity).
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const heartbeat = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(heartbeat);
  }, []);

  // "Past" = terminal status or expiry (departure + 5h), matching the DB
  // live definition. A ride that has merely departed is in progress:
  // join/chat/leave/cancel stay available.
  const isPast = selectedLoop ? isRidePast(selectedLoop, nowMs) : false;
  const isInProgress = selectedLoop ? isRideInProgress(selectedLoop, nowMs) : false;

  useEffect(() => {
    if (!selectedLoop) {
      setView("home");
      return;
    }
    const isCreator = selectedLoop.creator_id === session?.user?.id || userLoops.includes(selectedLoop.id);
    if (selectedLoop.is_female_only && profile.gender && profile.gender !== "female" && !isCreator) {
      toast.error("This ride is female-only (based on self-reported gender).");
      setView("home");
    }
  }, [selectedLoop, session?.user?.id, userLoops, profile.gender, setView]);

  const fetchLoopMembers = useCallback(async (loopId: string) => {
    try {
      const isAuthorized = Boolean(
        selectedLoop &&
        (selectedLoop.creator_id === session?.user?.id ||
          userLoops.includes(selectedLoop.id) ||          userJoinedLoops.includes(selectedLoop.id))
      );

      // Roster via display RPC (20261119): creator/members get full
      // fields, pre-join viewers display fields only. Direct loop_members
      // / profiles reads are member-scoped at the table level now.
      const [roster, contactsRes] = await Promise.all([
        fetchLoopRoster(loopId),
        isAuthorized
          ? supabase.rpc("get_loop_contacts", { target_loop_id: loopId })
          : Promise.resolve({ data: null, error: null }),
      ]);

      if (roster) {
        const contactsMap = new Map<string, string>();
        if (contactsRes?.data && Array.isArray(contactsRes.data)) {
          contactsRes.data.forEach((c) => {
            if (c.user_id && c.phone_number) {
              contactsMap.set(c.user_id, c.phone_number);
            }
          });
        }

        const mems = roster.map((m) => {
          const phone = contactsMap.get(m.user_id) || "";
          return {
            ...m,
            profiles: m.profiles
              ? {
                  ...m.profiles,
                  phone_number: phone,
                }
              : null,
          };
        });

        const cacheKey = membersCacheKey(session?.user?.id, loopId);
        if (cacheKey) membersCache.set(cacheKey, stripMemberPhones(mems));
        // Late response for a ride the user already left: cache it
        // under its own ride, never paint it on the current one.
        if (selectedLoopRef.current?.id === loopId) {
          setMembersState({ loopId, members: mems });
        }
        if (typeof window !== "undefined" && session?.user?.id) {
          try {
            // Never persist phone numbers to localStorage; cache the roster
            // shape only, scoped to the signed-in user.
            const cacheable = stripMemberPhones(mems);
            localStorage.setItem(
              `loop_members_${session.user.id}_${loopId}`,
              JSON.stringify(cacheable)
            );
            // Remove any legacy unscoped entry that may contain phone numbers.
            localStorage.removeItem(`loop_members_${loopId}`);
          } catch (err) { logger.error("src/components/sections/RideDetailsView.tsx: swallowed non-fatal error", err); }
        }
      }
    } catch (err) {
      logger.error("fetchLoopMembers error:", err);
    } finally {
      if (selectedLoopRef.current?.id === loopId) {
        setIsLoadingMembers(false);
      }
    }
  }, [selectedLoop, session, userLoops, userJoinedLoops]);

  const handlePhoneSharingChange = useCallback(
    (shared: boolean) => {
      const loopId = selectedLoop?.id;
      if (!loopId) return;
      const prev = viewerPhoneSharedRef.current;
      const changed = !prev || prev.loopId !== loopId || prev.shared !== shared;
      viewerPhoneSharedRef.current = { loopId, shared };
      setViewerPhoneSharing({ loopId, shared });
      // Consent changed: numbers may now appear or disappear. Re-read
      // the roster/contacts from the DB instead of guessing locally.
      if (changed && selectedLoop?.id) fetchLoopMembers(selectedLoop.id);
    },
    [fetchLoopMembers, selectedLoop?.id]
  );

  useEffect(() => {
    if (!selectedLoop?.id) return;
    const loopId = selectedLoop.id;
    const cached = getOfflineFallbackMembers(loopId);
    // Reset every per-ride slice for the new ride before fetching, so
    // nothing from the previous ride is visible even for one frame.
    setMembersState({ loopId, members: cached });
    setWaitlistState({ loopId, status: null });
    setBannedState({ loopId, list: [] });
    setNoShowState({ loopId, marks: new Set() });
    setSelectedUser(null);
    setIsLoadingMembers(cached.length === 0);
    fetchLoopMembers(loopId);
  }, [selectedLoop?.id, fetchLoopMembers, getOfflineFallbackMembers]);

  // Re-read the ride row itself: host edited/cancelled (or deleted)
  // the ride under an open details screen. Adopt the new row so
  // departure/status — and the phone-consent reset an earlier
  // departure triggers — show on the next poll instead of at manual
  // reload. A row that is gone (deleted, or no longer visible to
  // this student) clears the selection; the effect above then
  // routes Home, same as the old realtime DELETE handler.
  const refreshLoopRow = useCallback(
    async (loopId: string) => {
      const { data, error } = await supabase
        .from("loops")
        .select(LOOP_SELECT_COLUMNS)
        .eq("id", loopId)
        .maybeSingle();
      if (error) return;
      if (!data) {
        if (selectedLoopRef.current?.id === loopId) setSelectedLoop(null);
        return;
      }
      const prev = selectedLoopRef.current;
      if (prev && prev.id === loopId) {
        const row = data as Record<string, unknown>;
        // Skip the state write (and its cache write + re-render)
        // when nothing actually changed — most poll ticks.
        const unchanged = Object.entries(row).every(
          ([key, value]) =>
            (prev as unknown as Record<string, unknown>)[key] === value
        );
        if (!unchanged) {
          setSelectedLoop({
            ...prev,
            ...row,
            creator: prev.creator,
            member_count: prev.member_count,
          } as typeof prev);
        }
      }
    },
    [setSelectedLoop]
  );


  const fetchBannedMembers = useCallback(async (loopId: string) => {
    const { data, error } = await supabase
      .from("loop_bans")
      .select("user_id, created_at")
      .eq("loop_id", loopId);
    if (!error && data) {
      // Banned users are not co-members and banning no longer unlocks
      // their display profile (20261127); names resolve only if they are
      // otherwise displayable, else the list shows "Former member".
      const profiles = await fetchDisplayProfiles(data.map((b) => b.user_id));
      if (selectedLoopRef.current?.id !== loopId) return;
      setBannedState({
        loopId,
        list: data.map((b) => {
          const p = profiles.get(b.user_id);
          return {
            user_id: b.user_id,
            created_at: b.created_at,
            profiles: p
              ? { display_name: p.display_name, avatar_url: p.avatar_url }
              : null,
          } as BannedMember;
        }),
      });
    }
  }, []);

  useEffect(() => {
    const isHost =
      selectedLoop &&
      (selectedLoop.creator_id === session?.user?.id || userLoops.includes(selectedLoop.id));
    if (selectedLoop?.id && isHost) {
      fetchBannedMembers(selectedLoop.id);
    } else if (selectedLoop?.id) {
      setBannedState({ loopId: selectedLoop.id, list: [] });
    }
  }, [selectedLoop, session?.user?.id, userLoops, fetchBannedMembers]);

  const refreshWaitlist = useCallback(async (loopId: string) => {
    const status = await fetchWaitlistStatus(loopId);
    if (status && selectedLoopRef.current?.id === loopId) {
      setWaitlistState({ loopId, status });
    }
    return status;
  }, []);

  useEffect(() => {
    if (!selectedLoop?.id) return;
    void refreshWaitlist(selectedLoop.id);
  }, [selectedLoop?.id, loopMembers.length, refreshWaitlist]);

  // Poll roster + ride row + waitlist while details is open (see
  // RIDE_DETAILS_POLL_MS). Latest-callback refs keep one cadence
  // across re-renders; only switching rides restarts it.
  const detailsPollRef = useRef({ fetchLoopMembers, refreshLoopRow, refreshWaitlist });
  useEffect(() => {
    detailsPollRef.current = { fetchLoopMembers, refreshLoopRow, refreshWaitlist };
  }, [fetchLoopMembers, refreshLoopRow, refreshWaitlist]);
  const detailsLoopId = selectedLoop?.id;
  useEffect(() => {
    if (!detailsLoopId) return;
    return startVisibilityPolling(
      (reason) => {
        const poll = detailsPollRef.current;
        void poll.refreshLoopRow(detailsLoopId);
        // Mount already fetched roster + waitlist above; the
        // immediate run only re-reads the ride row, which may have
        // been edited/cancelled since it was selected.
        if (reason === "initial") return;
        void poll.fetchLoopMembers(detailsLoopId);
        void poll.refreshWaitlist(detailsLoopId);
      },
      {
        intervalMs: RIDE_DETAILS_POLL_MS,
        jitterMs: RIDE_DETAILS_POLL_JITTER_MS,
        runImmediately: true,
      }
    );
  }, [detailsLoopId]);

  const departureMs = selectedLoop ? new Date(selectedLoop.departure_time).getTime() : NaN;
  const canMarkNoShow = Boolean(
    selectedLoop &&
      (selectedLoop.creator_id === session?.user?.id || userLoops.includes(selectedLoop.id)) &&
      Number.isFinite(departureMs) &&
      nowMs >= departureMs &&
      nowMs <= departureMs + 7 * 24 * 60 * 60 * 1000 &&
      selectedLoop.status !== "cancelled"
  );

  useEffect(() => {
    if (!selectedLoop?.id || !canMarkNoShow) {
      if (selectedLoop?.id) {
        setNoShowState({ loopId: selectedLoop.id, marks: new Set() });
      }
      return;
    }
    let cancelled = false;
    supabase
      .rpc("my_no_show_marks", { p_loop_id: selectedLoop.id })
      .then(({ data, error }) => {
        if (!cancelled && !error && data) {
          setNoShowState({
            loopId: selectedLoop.id,
            marks: new Set(data.map((r) => r.user_id)),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedLoop?.id, canMarkNoShow]);

  const toggleNoShow = async (userId: string, marked: boolean) => {
    if (!selectedLoop) return;
    const { data, error } = marked
      ? await supabase.rpc("unmark_no_show", { p_loop_id: selectedLoop.id, p_user_id: userId })
      : await supabase.rpc("mark_no_show", { p_loop_id: selectedLoop.id, p_user_id: userId });
    if (error || data !== true) {
      toast.error(
        error?.message?.toLowerCase().includes("already marked")
          ? "You already marked this rider as a no-show recently — the same pair only scores once in 180 days."
          : marked
            ? "Couldn't undo the no-show mark."
            : "Couldn't mark no-show. Only the host can, within 7 days after departure, for riders who were in the ride at departure."
      );
      return;
    }
    setNoShowState((prev) => {
      const next = new Set(
        prev.loopId === selectedLoop.id ? prev.marks : []
      );
      if (marked) next.delete(userId);
      else next.add(userId);
      return { loopId: selectedLoop.id, marks: next };
    });
    void dispatchNotificationPushes(session?.access_token);
    toast.success(
      marked
        ? "No-show mark undone — the warning point was removed."
        : "Marked as no-show (1 warning point; 3 points trigger a warning). Tap again to undo."
    );
  };

  const waitlistAction = async (action: "join" | "leave" | "claim") => {
    if (!selectedLoop || waitlistBusy) return;
    setWaitlistBusy(true);
    const { error } =
      action === "join"
        ? await joinWaitlist(selectedLoop.id)
        : action === "leave"
          ? await leaveWaitlist(selectedLoop.id)
          : await claimWaitlistSeat(selectedLoop.id);
    setWaitlistBusy(false);
    if (error) {
      toast.error(error);
      void refreshWaitlist(selectedLoop.id);
      return;
    }
    void dispatchNotificationPushes(session?.access_token);
    if (action === "claim") {
      toast.success("Seat claimed — you're in this ride.");
      // Membership is the source of isJoined (phone toggle, action
      // buttons, chat entry): refresh it now, not on the 120s poll.
      await fetchUserMemberships(true);
      fetchLoops(true);
      fetchLoopMembers(selectedLoop.id);
    } else if (action === "join") {
      toast.success("You're on the waiting list. If a seat opens, the first person waiting gets 15 minutes to claim it.");
    } else {
      toast.success("Left the waiting list.");
    }
    void refreshWaitlist(selectedLoop.id);
  };

  const enterChat = () => {
    if (!selectedLoop) return;
    setChatSource("ride-details");
    setView("chat");
  };

  const requestRemoveMember = (userId: string) => {
    const member = loopMembers.find((m) => m.user_id === userId);
    setRemoveConfirm({
      userId,
      name: member?.profiles?.display_name || "this member",
    });
  };

  const removeMember = async (userId: string) => {
    if (!selectedLoop || !isCreator || isPast) return;
    setRemoveConfirm(null);
    // Host removal also bans (DB trigger): the member cannot rejoin this
    // ride unless unbanned below. The confirm dialog states this first.
    const { data: removedRows, error } = await supabase
      .from("loop_members")
      .delete()
      .match({ loop_id: selectedLoop.id, user_id: userId })
      .select("user_id");

    if (error || !removedRows || removedRows.length === 0) {
      toast.error("Failed to remove member");
    } else {
      // Removal frees a seat: the DB trigger promotes the waitlist, so
      // kick the push dispatch now (FRESH4 major 3).
      void dispatchNotificationPushes(session?.access_token);
      toast.success("Member removed and banned — they cannot rejoin this ride.");
      fetchLoopMembers(selectedLoop.id);
      fetchBannedMembers(selectedLoop.id);
    }
  };

  const unbanMember = async (userId: string) => {
    if (!selectedLoop || !isCreator) return;
    const { data: deletedRows, error } = await supabase
      .from("loop_bans")
      .delete()
      .match({ loop_id: selectedLoop.id, user_id: userId })
      .select("user_id");
    if (error || !deletedRows || deletedRows.length === 0) {
      toast.error("Failed to unban member");
    } else {
      toast.success("Ban lifted — they can join this ride again.");
      fetchBannedMembers(selectedLoop.id);
    }
  };

  const rideShareText = () => {
    if (!selectedLoop) return "";
    const shareUrl = buildRideInviteUrl(
      typeof window !== "undefined" ? window.location.origin : "https://loop-app.runs-on.dev",
      selectedLoop.id
    );
    const seatsLeft = Math.max(0, selectedLoop.participants_limit - (loopMembers.length || 1));
    const totalOfferedSeats = selectedLoop.is_driver_offering
      ? Math.max(1, selectedLoop.participants_limit - 1)
      : selectedLoop.participants_limit;
    const femaleNote = selectedLoop.is_female_only ? "\nPreference: Female passengers only" : "";
    const start = selectedLoop.start_point || "VIT-AP Campus";
    return `LOOP — Ride to ${selectedLoop.destination}\nFrom: ${start}\nSchedule: ${formatDepartureFull(selectedLoop.departure_time)}\nSeats Available: ${seatsLeft} of ${totalOfferedSeats}${femaleNote}\n\nJoin this ride:\n${shareUrl}`;
  };

  const handleShareLoop = async () => {
    triggerHaptic(12);
    if (!selectedLoop) return;
    const result = await shareRideInvite({ rideId: selectedLoop.id, text: rideShareText() });
    if (result === "copied") toast.success("Ride link copied — signed-in eligible Loop members who open it land on this ride.");
    else if (result === "failed") toast.error("Couldn't copy the ride link. Please try again.");
  };

  if (!selectedLoop) return null;

  const isCreator = Boolean(selectedLoop && (selectedLoop.creator_id === session?.user?.id || userLoops.includes(selectedLoop.id)));
  const isVerifiedHost = Boolean(
    selectedLoop && session?.user?.id && selectedLoop.creator_id === session.user.id
  );
  const isJoined = userJoinedLoops.includes(selectedLoop.id);

  return (
    <div className="space-y-2.5 pt-1">
      {/* In-progress banner: departed but still live */}
      {isInProgress && (
        <div className={`p-3.5 ${cardBg} border border-[#FFC554]/25 rounded-[24px] flex items-center justify-between shadow-sm`} role="status">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#FFC554]/10 flex items-center justify-center text-[#FFC554]">
              <Clock size={18} />
            </div>
            <div>
              <h4 className="text-xs font-black uppercase tracking-wider">Ride in progress</h4>
              <p className={`text-[10px] font-bold ${mutedText}`}>Departure time has passed — chat and joining are still open until the ride expires.</p>
            </div>
          </div>
          <span className="text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full bg-[#FFC554]/10 text-[#FFC554]">
            Live
          </span>
        </div>
      )}

      {/* Archived / Past Status Banner */}
      {isPast && (
        <div className={`p-3.5 ${cardBg} border ${selectedLoop.status === 'cancelled' ? 'border-red-500/20' : 'border-emerald-500/20'} rounded-[24px] flex items-center justify-between shadow-sm`}>
          <div className="flex items-center gap-2.5">
            {selectedLoop.status === 'cancelled' ? (
              <div className="w-8 h-8 rounded-xl bg-red-500/10 flex items-center justify-center text-red-400">
                <XCircle size={18} />
              </div>
            ) : (
              <div className="w-8 h-8 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-400">
                <CheckCircle2 size={18} />
              </div>
            )}
            <div>
              <h4 className="text-xs font-black uppercase tracking-wider">
                {selectedLoop.status === 'cancelled' ? 'Ride Cancelled' : 'Ride Completed'}
              </h4>
              <p className={`text-[10px] font-bold ${mutedText}`}>
                {chatReadOnlyMessage(selectedLoop, nowMs) ??
                  "Chat stays open until 1 day after departure."}
              </p>
            </div>
          </div>
          <span className={`text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full ${selectedLoop.status === 'cancelled' ? 'bg-red-500/10 text-red-400' : 'bg-emerald-500/10 text-emerald-400'}`}>
            Archived
          </span>
        </div>
      )}

      {/* Female-Only Ride Banner */}
      {selectedLoop.is_female_only && (
        <div className="p-3.5 rounded-[24px] bg-pink-500/10 border border-pink-500/30 flex items-start gap-3 shadow-xs">
          <div className="w-8 h-8 rounded-xl bg-pink-500/20 text-pink-400 flex items-center justify-center shrink-0 mt-0.5">
            <Users size={16} strokeWidth={2.5} />
          </div>
          <div className="flex-1 min-w-0">
            <span className="text-xs font-black uppercase tracking-wider text-pink-400">Female-Only Ride</span>
            <p className="text-[10px] text-pink-300/80 font-medium leading-relaxed mt-0.5">
              Gender is self-reported, editable in Profile, shown to co-riders only in the last 2 days before the ride, and not verified by Loop.
            </p>
          </div>
        </div>
      )}

      {/* Route Card: from place and destination, both clear.
          Pin at BOTH ends (green from, red to) with a dotted
          connector between them, balanced rows in one rounded card. */}
      <div className={`relative p-4 ${cardBg} ${
        isPaper ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]" : `border ${border}`
      } rounded-[28px]`}>
        <span
          aria-hidden="true"
          className={`absolute bottom-[46px] left-[31px] top-[46px] border-l-2 border-dotted ${
            isPaper ? "border-[#2A2420]/40" : isDark ? "border-zinc-600" : "border-stone-400"
          }`}
        />
        <div className="relative flex items-center gap-3.5">
          <span
            aria-hidden="true"
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
              isPaper
                ? "border border-[#2A2420] bg-emerald-100 text-emerald-700"
                : isDark
                  ? "bg-emerald-400/15 text-emerald-400"
                  : "bg-emerald-100 text-emerald-700"
            }`}
          >
            <MapPin size={16} strokeWidth={2.5} />
          </span>
          <div className="min-w-0 flex-1">
            <p className={`text-[10px] font-black uppercase tracking-[0.14em] ${mutedText}`}>From</p>
            <h3 className="break-words text-base font-black uppercase leading-snug tracking-tight">
              {selectedLoop.start_point || "VIT-AP Campus"}
            </h3>
          </div>
          {selectedLoop.purpose === "return" && isCreator && (
            <span className="flex shrink-0 items-center gap-1 rounded-full border border-indigo-500/35 bg-indigo-500/20 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-indigo-400">
              <Repeat size={10} strokeWidth={2.5} />
              <span>Return Ride</span>
            </span>
          )}
        </div>

        <div className="relative mt-4 flex items-center gap-3.5">
          <span
            aria-hidden="true"
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
              isPaper
                ? "border border-[#2A2420] bg-red-100 text-red-600"
                : isDark
                  ? "bg-red-500/15 text-red-400"
                  : "bg-red-100 text-red-600"
            }`}
          >
            <MapPin size={16} strokeWidth={2.5} />
          </span>
          <div className="min-w-0 flex-1">
            <p className={`text-[10px] font-black uppercase tracking-[0.14em] ${mutedText}`}>To</p>
            <h3 className="break-words text-base font-black uppercase leading-snug tracking-tight">
              {selectedLoop.destination}
            </h3>
          </div>
        </div>
      </div>

      {/* Starting Time / Schedule Card */}
      <div className={`p-4 ${cardBg} ${
        isPaper ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]" : `border ${border}`
      } rounded-[28px] flex items-center gap-4`}>
        <div className={`w-9 h-9 rounded-xl ${
          isPaper
            ? "bg-[#FFC554] border border-[#2A2420] text-[#2A2420]"
            : isDark
            ? "bg-[#FFC554]/10 text-[#FFC554]"
            : "bg-[#FFC554]/10 text-[#8A5A00]"
        } flex items-center justify-center shrink-0`}>
          <Clock size={18} strokeWidth={2.5} />
        </div>
        <div>
          <p className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>Schedule</p>
          <h3 className={`font-black text-base sm:text-lg ${
            isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#8A5A00]"
          }`}>
            {formatDepartureFull(selectedLoop.departure_time)}
          </h3>
        </div>
      </div>


      {/* Host / seats at a glance (route is in the card above) */}
      <div className={`p-4 ${cardBg} ${
        isPaper ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]" : `border ${border}`
      } rounded-[28px] grid grid-cols-2 gap-x-4 gap-y-3`}>
        {[
          {
            label: "Host",
            value: isVerifiedHost
              ? "You"
              : selectedLoop.creator?.display_name?.trim() || "Host name unavailable",
          },
          {
            label: "Seats",
            // Honest unknown: no roster and no count means we cannot
            // claim seats left — never invent "limit - 1".
            value:
              selectedLoop.participants_limit > 0 &&
              (loopMembers.length > 0 || (selectedLoop.member_count ?? 0) > 0)
                ? `${Math.max(0, selectedLoop.participants_limit - (loopMembers.length || (selectedLoop.member_count as number)))} of ${selectedLoop.participants_limit} left`
                : "Seat count unavailable",
          },
        ].map((item) => (
          <div key={item.label} className="min-w-0">
            <p className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>{item.label}</p>
            <p className="text-sm font-bold break-words">{item.value}</p>
          </div>
        ))}
      </div>

      {/* Peer-to-Peer Non-Commercial Safety Disclaimer */}
      <div className="flex items-center justify-between px-2.5 py-0.5">
        <div className="flex items-center gap-1.5 text-[9px] font-bold text-zinc-500">
          <Shield size={11} className="text-[#FFC554]/70 shrink-0" />
          <span>Peer-to-peer non-commercial cost sharing</span>
        </div>
        <button
          type="button"
          onClick={() => setShowTermsModal(true)}
          className="text-[9px] font-black text-[#FFC554] underline hover:opacity-80 active:scale-95 transition-all shrink-0 cursor-pointer"
        >
          Terms &amp; Privacy
        </button>
      </div>

      {/* Per-ride phone consent: members and host, default off */}
      {(isCreator || isJoined) && !isPast && session?.user?.id && (
        <PhoneShareToggle
          key={`${selectedLoop.id}:${session.user.id}:${selectedLoop.departure_time}`}
          loopId={selectedLoop.id}
          userId={session.user.id}
          hasOwnPhone={Boolean(profile.phone_number)}
          theme={theme}
          onSharingChange={handlePhoneSharingChange}
        />
      )}

      {/* Passengers Roster */}
      <PassengerList
        loop={selectedLoop}
        loopMembers={loopMembers}
        isLoadingMembers={isLoadingMembers}
        sessionUserId={session.user.id}
        profile={profile}
        isCreator={isCreator}
        isJoined={isJoined}
        isPast={isPast}
        onSelectUser={setSelectedUser}
        onRemoveMember={requestRemoveMember}
        theme={theme}
        viewerPhoneShared={viewerPhoneShared}
        nowMs={nowMs}
        canMarkNoShow={canMarkNoShow}
        noShowMarks={noShowMarks}
        onToggleNoShow={toggleNoShow}
      />
      {canMarkNoShow && (
        <p className={`text-[11px] font-medium px-1 ${mutedText}`}>
          Host: mark anyone who didn&apos;t show up. A no-show is 1 warning
          point for them (3 points = warning); the same host–rider pair only
          scores once in 180 days, and you can undo a mark.
        </p>
      )}

      {/* Waiting list for full rides (20261135) */}
      {!isPast && waitlist && (waitlist.is_full || waitlist.my_status || (isCreator && (waitlist.queue_count ?? 0) > 0)) && (
        <div className={`p-4 ${cardBg} border ${border} rounded-[28px] space-y-2.5`} data-testid="waitlist-card">
          <div className="flex items-center gap-2">
            <Hourglass size={14} className="text-amber-400" strokeWidth={2.5} />
            <p className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
              Waiting list
            </p>
          </div>
          {isCreator ? (
            <p className="text-xs font-medium leading-relaxed">
              {waitlist.queue_count ?? 0} Loop member
              {(waitlist.queue_count ?? 0) === 1 ? " is" : "s are"} waiting for a
              seat. When one opens, the first eligible person gets it held for
              15 minutes to claim. You don&apos;t see who is waiting.
            </p>
          ) : waitlist.my_status === "offered" ? (
            <>
              <p className="text-xs font-bold leading-relaxed" role="status">
                A seat opened and is held for you
                {waitlist.offer_expires_at
                  ? ` until ${new Date(waitlist.offer_expires_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}`
                  : " for 15 minutes"}
                . Claim it before the hold expires.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={waitlistBusy}
                  onClick={() => waitlistAction("claim")}
                  className="flex-1 min-h-[44px] rounded-2xl bg-[#FFC554] text-black text-[11px] font-black uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50"
                >
                  {waitlistBusy ? "Claiming…" : "Claim seat"}
                </button>
                <button
                  type="button"
                  disabled={waitlistBusy}
                  onClick={() => waitlistAction("leave")}
                  className={`flex-1 min-h-[44px] rounded-2xl border ${border} text-[11px] font-black uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50`}
                >
                  Give up seat
                </button>
              </div>
            </>
          ) : waitlist.my_status === "waiting" ? (
            <>
              <p className="text-xs font-medium leading-relaxed" role="status">
                You&apos;re #{waitlist.my_position ?? "—"} in line. If a seat
                opens, the first person waiting gets 15 minutes to claim it —
                we&apos;ll notify you in-app and try a push.
              </p>
              <button
                type="button"
                disabled={waitlistBusy}
                onClick={() => waitlistAction("leave")}
                className={`w-full min-h-[44px] rounded-2xl border ${border} text-[11px] font-black uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50`}
              >
                Leave waiting list
              </button>
            </>
          ) : !isJoined ? (
            <>
              <p className="text-xs font-medium leading-relaxed">{WAITLIST_COPY}</p>
              <button
                type="button"
                disabled={waitlistBusy}
                onClick={() => waitlistAction("join")}
                className="w-full min-h-[44px] rounded-2xl bg-[#FFC554] text-black text-[11px] font-black uppercase tracking-wider active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50"
              >
                {waitlistBusy ? "Joining…" : "Join waiting list"}
              </button>
            </>
          ) : null}
        </div>
      )}

      {/* Bottom Action Buttons */}
      <RideActionButtons
        loop={selectedLoop}
        isPast={isPast}
        isCreator={isVerifiedHost}
        isJoined={isJoined}
        isJoining={isJoining}
        isDeleting={isDeleting}
        showDeleteConfirm={showDeleteConfirm}
        setShowDeleteConfirm={setShowDeleteConfirm}
        emergencyContactsCount={emergencyContacts.length}
        onJoin={() => joinLoop(selectedLoop)}
        onEnterChat={enterChat}
        onShareLoop={handleShareLoop}
        whatsappShareUrl={buildWhatsAppShareUrl(rideShareText())}
        onOpenEditModal={() => setIsEditModalOpen(true)}
        onPlanReturnRide={() => {
          triggerHaptic(10);
          setCreatePrefill({
            startPoint: selectedLoop.destination,
            destination: selectedLoop.start_point || undefined,
            isReturn: true,
          });
          setView("create");
        }}
        onTriggerSos={triggerSos}
        onDeleteLoop={() => deleteLoop(selectedLoop.id)}
        onLeaveLoop={() => leaveLoop(selectedLoop.id)}
        onBackToHistory={() => setView("past-loops")}
        theme={theme}
        otherMemberCount={Math.max(0, loopMembers.length - 1)}
        isFullForViewer={Boolean(waitlist?.is_full && !isJoined && !isCreator)}
      />

      {/* Banned members (host only): removal bans permanently until lifted */}
      {isCreator && bannedMembers.length > 0 && (
        <div className={`p-4 ${cardBg} border ${border} rounded-[28px] space-y-3`}>
          <div className="flex items-center gap-2">
            <Ban size={14} className="text-red-400" strokeWidth={2.5} />
            <p className={`text-[10px] font-black ${mutedText} uppercase tracking-wider`}>
              Banned from this ride
            </p>
          </div>
          <div className="space-y-2">
            {bannedMembers.map((banned) => (
              <div
                key={banned.user_id}
                className="flex items-center justify-between gap-3 px-3 py-2.5 border border-red-500/15 bg-red-500/5 rounded-2xl"
              >
                <span className="text-sm font-bold truncate">
                  {banned.profiles?.display_name || "Former member"}
                </span>
                <button
                  type="button"
                  onClick={() => unbanMember(banned.user_id)}
                  aria-label={`Unban ${banned.profiles?.display_name || "member"}`}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-full bg-white/5 border border-white/10 text-[10px] font-black uppercase tracking-wider active:scale-95 transition-transform cursor-pointer shrink-0"
                >
                  <Undo2 size={12} strokeWidth={2.5} />
                  Unban
                </button>
              </div>
            ))}
          </div>
          <p className={`text-[10px] font-medium ${mutedText}`}>
            Banned members cannot rejoin this ride. Unban to let them join again.
          </p>
        </div>
      )}

      {/* Remove-member confirmation: removal is a permanent ban for this ride */}
      {removeConfirm && (
        <ModalPortal><div
          className={`fixed inset-0 z-[100] ${modalBackdrop} flex items-center justify-center p-4 animate-fade-in`}
          onKeyDown={(e) => {
            if (e.key === "Escape") setRemoveConfirm(null);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="remove-member-title"
            aria-describedby="remove-member-desc"
            className={`w-full max-w-sm ${cardBg} border ${border} rounded-[28px] p-5 space-y-4 shadow-2xl`}
          >
            <h2 id="remove-member-title" className="text-sm font-black uppercase tracking-wider">
              Remove {removeConfirm.name}?
            </h2>
            <p id="remove-member-desc" className={`text-xs font-medium leading-relaxed ${mutedText}`}>
              They will be removed from this ride and banned from it — they
              cannot rejoin this ride unless you unban them from the banned
              list on this screen.
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => setRemoveConfirm(null)}
                className={`h-11 rounded-[20px] border ${border} text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer`}
              >
                Keep member
              </button>
              <button
                type="button"
                onClick={() => removeMember(removeConfirm.userId)}
                className="h-11 rounded-[20px] bg-red-500 hover:bg-red-600 text-white text-xs font-black uppercase tracking-wider active:scale-[0.98] cursor-pointer"
              >
                Remove &amp; ban
              </button>
            </div>
          </div>
        </div></ModalPortal>
      )}

      <UserProfileModal user={selectedUser} isOpen={!!selectedUser} onClose={() => setSelectedUser(null)} loopId={selectedLoop?.id} departureTime={selectedLoop?.departure_time} rideStatus={selectedLoop?.status} />

      {selectedLoop && (
        <EditLoopModal
          isOpen={isEditModalOpen}
          onClose={() => setIsEditModalOpen(false)}
          loop={selectedLoop}
          currentMemberCount={loopMembers.length}
          onUpdated={(updated) => {
            setSelectedLoop(updated);
            fetchLoops(true);
          }}
        />
      )}
    </div>
  );
}
