"use client";

import { logger } from "@/lib/logger";

import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from "react";
import { supabase } from "@/lib/supabase";
import type { Session } from "@supabase/supabase-js";
import { toast } from "@/components/ui/NativeToast";
import { readOwnedCache, writeOwnedCache } from "@/lib/storage";
import type { View, Loop, Profile, ThemeClasses, EmergencyContact, AppTheme } from "@/lib/types";
import { useAuthSession } from "@/lib/hooks/useAuthSession";
import { useEmergencySos } from "@/lib/hooks/useEmergencySos";
import { useLoopDirectory } from "@/lib/hooks/useLoopDirectory";
import { enrichLoopsWithDisplay } from "@/lib/loopDisplay";
import { sendLocalNotification } from "@/lib/notifications";
import { UIProvider, useUI } from "@/lib/UIContext";
import type { LoopFeedFilters, SearchLoopsResult } from "@/lib/loopFeed";
import { parseAppRoute, buildAppRoute } from "@/lib/appRoute";
import {
  resolveRideLinkTarget,
  deadRideLinkMessage,
  RIDE_LINK_NOT_FOUND_MESSAGE,
  RIDE_LINK_INVALID_MESSAGE,
  RIDE_LINK_LOAD_FAILED_MESSAGE,
} from "@/lib/rideLink";

export { useUI, UIProvider };

export interface LoopContextValue {
  // Session
  session: Session;

  // Navigation
  view: View;
  setView: (v: View) => void;
  selectedLoop: Loop | null;
  setSelectedLoop: (l: Loop | null) => void;

  // Theme
  theme: ThemeClasses;
  themeTransition: { active: boolean; nextTheme: "dark" | "light" | "paper" } | null;
  toggleTheme: () => void;
  setTheme: (theme: AppTheme) => void;

  // Profile
  profile: Profile;
  isProfileLoaded: boolean;
  /** Profile fetch failed (not merely incomplete): gates retry, not modal-loop. */
  profileLoadFailed: boolean;
  fetchProfile: () => Promise<void>;
  updateProfile: (updates: Partial<Profile>) => Promise<boolean>;
  handleSignOut: () => Promise<void>;

  // Loops
  activeLoops: Loop[];
  chatLoops: Loop[];
  fetchLoops: (force?: boolean) => Promise<void>;
  searchLoops: (query: string, filters?: LoopFeedFilters) => Promise<SearchLoopsResult>;
  lastLoopsFetchAt: number | null;
  loopsFetchFailed: boolean;
  /** When the cold-start feed cache snapshot was saved (null = none/legacy). */
  loopsCacheSavedAt: number | null;
  loadMoreLoops: () => Promise<void>;
  hasMoreLoops: boolean;
  isLoadingMoreLoops: boolean;
  userJoinedLoops: string[];
  userLoops: string[];
  fetchUserMemberships: (force?: boolean) => Promise<void>;

  // Actions
  registerCreatedLoop: (loop: Loop, opts?: { joined?: boolean }) => void;
  joinLoop: (loop: Loop, profileOverride?: Partial<Profile>) => Promise<void>;
  deleteLoop: (loopId: string) => Promise<void>;
  leaveLoop: (loopId: string) => Promise<void>;
  isJoining: boolean;
  isDeleting: boolean;

  // Gender guard
  showGenderSelect: boolean;
  setShowGenderSelect: (v: boolean) => void;
  pendingAction: { type: "create" | "join"; data?: Loop } | null;
  setPendingAction: (a: { type: "create" | "join"; data?: Loop } | null) => void;

  // Utility
  formatTime: (iso: string) => string;
  chatSource: "ride-details" | "chat-list";
  setChatSource: (s: "ride-details" | "chat-list") => void;

  // Messages & notifications
  unreadLoopIds: string[];
  markLoopAsRead: (loopId: string) => void;
  reconcileUnread: (opts?: { notifyNew?: boolean }) => Promise<void>;

  // Return trip prefill
  createPrefill: { startPoint?: string; destination?: string; travelDate?: string; departTime?: string; isReturn?: boolean } | null;
  setCreatePrefill: (p: { startPoint?: string; destination?: string; travelDate?: string; departTime?: string; isReturn?: boolean } | null) => void;

  // Emergency SOS & Safety
  emergencyContact: EmergencyContact | null;
  emergencyContacts: EmergencyContact[];
  saveEmergencyContact: (contact: EmergencyContact | null) => void;
  saveEmergencyContacts: (contacts: EmergencyContact[]) => void;
  showSosModal: boolean;
  setShowSosModal: (show: boolean) => void;
  showEmergencyContactModal: boolean;
  setShowEmergencyContactModal: (show: boolean) => void;
  triggerSos: () => void;

  // Declarative Modals & Search Controls
  showTermsModal: boolean;
  setShowTermsModal: (show: boolean) => void;
  showTeluguGuideModal: boolean;
  setShowTeluguGuideModal: (show: boolean) => void;
  showCreatorModal: boolean;
  setShowCreatorModal: (show: boolean) => void;
  showBuyCoffeeModal: boolean;
  setShowBuyCoffeeModal: (show: boolean) => void;
  isMessageSearchOpen: boolean;
  setIsMessageSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleMessageSearch: () => void;
  isChatSearchOpen: boolean;
  setIsChatSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleChatSearch: () => void;
}

const LoopContext = createContext<LoopContextValue | null>(null);

export function useLoop() {
  const ctx = useContext(LoopContext);
  if (!ctx) throw new Error("useLoop must be used within LoopProvider");
  return ctx;
}

function LoopProviderInner({ session, children }: { session: Session; children: React.ReactNode }) {
  const [view, setViewState] = useState<View>(() => {
    if (typeof window === "undefined") return "home";
    const route = parseAppRoute(window.location.pathname, window.location.search);
    if (route.view !== "ride-details" && route.view !== "chat") return route.view;
    const cached = readOwnedCache<Loop>("loop_selected_loop", session.user.id);
    const isInAppRefresh =
      (window.history.state as { inApp?: boolean } | null)?.inApp === true;
    return isInAppRefresh && cached?.id === route.rideId ? route.view : "home";
  });
  const [selectedLoop, setSelectedLoopState] = useState<Loop | null>(() =>
    // Owner-checked cache: two accounts sharing a device never restore
    // each other's last-opened ride.
    readOwnedCache<Loop>("loop_selected_loop", session.user.id)
  );

  // Unread badges survive reloads via the same owner-checked cache.
  const [unreadLoopIds, setUnreadLoopIds] = useState<string[]>(
    () => readOwnedCache<string[]>("loop_unread_loopids", session.user.id) ?? []
  );
  const [chatSource, setChatSource] = useState<"ride-details" | "chat-list">("ride-details");

  // Mirrors `view` for callbacks that must not re-subscribe on view changes.
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  // Mirrors `selectedLoop`; also updated synchronously in setSelectedLoop
  // so a following setView("ride-details" | "chat") in the same tick can
  // already build the ride URL.
  const selectedLoopRef = useRef<Loop | null>(null);

  const [createPrefill, setCreatePrefill] = useState<{ startPoint?: string; destination?: string; travelDate?: string; departTime?: string; isReturn?: boolean } | null>(null);

  // Declarative Modals & Search Controls from scoped UIContext
  const {
    showTermsModal,
    setShowTermsModal,
    showTeluguGuideModal,
    setShowTeluguGuideModal,
    showCreatorModal,
    setShowCreatorModal,
    showBuyCoffeeModal,
    setShowBuyCoffeeModal,
    isMessageSearchOpen,
    setIsMessageSearchOpen,
    toggleMessageSearch,
    isChatSearchOpen,
    setIsChatSearchOpen,
    toggleChatSearch,
  } = useUI();

  // ---------- Server-backed chat read state ----------
  // Badges used to live only in localStorage; they now sync from
  // chat_read_state so they are cross-device and survive local wipes.

  // Fire-and-forget write of "this chat has been read". A badge must never
  // depend on the write succeeding — failures are logged and swallowed.
  // Server timestamp via the mark_chat_read RPC (20261120): the DB stamps
  // last_read_at with its own clock and direct client writes to
  // chat_read_state are revoked, so a skewed device clock can no longer
  // leave a badge stale. Called only on chat entry, never on
  // ride-details open.
  const persistReadMark = useCallback((loopId: string) => {
    void supabase.rpc("mark_chat_read", { p_loop_id: loopId }).then(({ error }) => {
      if (error) logger.error("unread read-mark write failed:", error);
    });
  }, []);

  // Ask the DB for the authoritative unread set and adopt it. Called on
  // load, on the unread poll (25s), on return-to-tab/focus, and when
  // entering Home/Chats; the loop the user is actively reading is
  // excluded. Chat-only realtime: this poll replaced the global
  // channel's message handler, so a poll tick that finds a ride newly
  // unread also raises the same generic local alert the handler used
  // to (no sender, no message text — lock-screen safe). The first
  // successful reconcile only sets the baseline: pre-existing unread
  // must not alert on app open. Throttled so tab-hopping plus the
  // poll cannot stack RPCs.
  const unreadReconcileBusyRef = useRef(false);
  const lastUnreadReconcileAtRef = useRef(0);
  const prevServerUnreadRef = useRef<Set<string> | null>(null);
  const reconcileUnread = useCallback(
    async (opts?: { notifyNew?: boolean }) => {
      if (unreadReconcileBusyRef.current) return;
      const now = Date.now();
      if (now - lastUnreadReconcileAtRef.current < 5_000) return;
      lastUnreadReconcileAtRef.current = now;
      unreadReconcileBusyRef.current = true;
      try {
        const { data, error } = await supabase.rpc("get_unread_loop_ids");
        if (error) {
          logger.error("unread reconcile failed:", error);
          return;
        }
        const serverUnread = (data as { loop_id: string }[] | null)?.map((r) => r.loop_id) ?? [];
        const readingId = viewRef.current === "chat" ? selectedLoopRef.current?.id : undefined;
        const visibleUnread = serverUnread.filter((id) => id !== readingId);
        const prev = prevServerUnreadRef.current;
        prevServerUnreadRef.current = new Set(visibleUnread);
        setUnreadLoopIds(visibleUnread);
        if (opts?.notifyNew && prev) {
          const newlyUnread = visibleUnread.filter((id) => !prev.has(id));
          if (newlyUnread.length > 0) {
            void sendLocalNotification(
              "New message in your ride chat",
              {
                body: "Open LOOP to read it.",
                tag: `loop-msg-${newlyUnread[0]}`,
              },
              session.user.id
            );
          }
        }
      } finally {
        unreadReconcileBusyRef.current = false;
      }
    },
    [session.user.id]
  );

  const setSelectedLoop = useCallback(
    (loop: Loop | null) => {
      selectedLoopRef.current = loop;
      setSelectedLoopState(loop);
      // Deliberately no unread clearing here: selecting a ride (details,
      // deep link, edit, fare save) is not reading its chat. Badges clear
      // only when the chat is actually entered (ChatView / chat list).
      if (loop) {
        writeOwnedCache("loop_selected_loop", loop, session.user.id);
      } else {
        writeOwnedCache("loop_selected_loop", null, session.user.id);
      }
    },
    [session.user.id]
  );

  const markLoopAsRead = useCallback(
    (loopId: string) => {
      setUnreadLoopIds((prev) => prev.filter((id) => id !== loopId));
      persistReadMark(loopId);
    },
    [persistReadMark]
  );

  // Persist the unread badge set so it survives reloads (per account).
  useEffect(() => {
    writeOwnedCache("loop_unread_loopids", unreadLoopIds, session.user.id);
  }, [unreadLoopIds, session.user.id]);

  // Auth & Profile & Theme hook
  const {
    profile,
    profileRef,
    isProfileLoaded,
    profileLoadFailed,
    fetchProfile,
    updateProfile,
    theme,
    themeTransition,
    toggleTheme,
    setTheme,
    handleSignOut,
  } = useAuthSession({ session });

  // ---------- Browser navigation, per-screen URLs & deep links ----------
  // The URL is the source of truth for which screen is showing
  // (appRoute.ts): setView pushes the screen's canonical path, popstate
  // re-reads the path, and a fresh load opens whatever screen the path
  // names. History entries created in-app carry { inApp: true } so a
  // refresh of e.g. an archived ride reopens it, while a freshly opened
  // share link (no in-app state) still goes through invite validation.
  const applyView = useCallback((v: View) => {
    viewRef.current = v;
    setViewState(v);
  }, []);

  const setView = useCallback(
    (v: View) => {
      const rideId = selectedLoopRef.current?.id;
      const url = buildAppRoute(v, rideId);
      // Ride screens without a selected ride have no URL to show; home is
      // the honest fallback (MainApp already renders Home in that case).
      applyView(url === "/" && v !== "home" ? "home" : v);
      const state = { view: v, rideId: rideId ?? null, inApp: true };
      if (window.location.pathname + window.location.search === url) {
        // Same screen again (e.g. tapping the active tab): refresh the
        // entry instead of stacking duplicates Back must wade through.
        window.history.replaceState(state, "", url);
      } else {
        window.history.pushState(state, "", url);
      }
    },
    [applyView]
  );

  // Keep the ref mirror current for state set outside setSelectedLoop
  // (initial cache restore).
  useEffect(() => {
    selectedLoopRef.current = selectedLoop;
  }, [selectedLoop]);

  const openRideRequestRef = useRef(0);

  useEffect(() => {
    // This provider only mounts once a session exists, so a link opened
    // while logged out lands here after login: the URL survives in-place
    // login, and page.tsx also stashes the ride id in sessionStorage for
    // auth flows that redirect through the bare origin.
    const goHome = () => {
      applyView("home");
      window.history.replaceState({ view: "home", inApp: true }, "", "/");
    };

    const openRideById = async (
      rideId: string,
      targetView: "ride-details" | "chat",
      inviteGate: boolean
    ) => {
      const requestId = ++openRideRequestRef.current;
      const isCurrent = () => openRideRequestRef.current === requestId;
      // Same fields the feed shows — an invite link exposes no more
      // about a ride than browsing Home does.
      const { data, error } = await supabase
        .from("loops")
        .select(
          "id, creator_id, destination, start_point, departure_time, participants_limit, is_female_only, purpose, expires_at, created_at, status, total_fare, is_driver_offering, vehicle_type"
        )
        .eq("id", rideId)
        .maybeSingle();

      if (!isCurrent()) return;
      if (error) {
        toast.error(RIDE_LINK_LOAD_FAILED_MESSAGE);
        goHome();
        return;
      }
      if (!data) {
        toast.error(RIDE_LINK_NOT_FOUND_MESSAGE);
        goHome();
        return;
      }

      if (inviteGate) {
        // Cancelled / ended / expired: say which, honestly. A ride that
        // merely departed is still live until it expires (rideState).
        const deadMessage = deadRideLinkMessage(data);
        if (deadMessage) {
          toast.info(deadMessage);
          goHome();
          return;
        }

        // Female-only rides are hidden from everyone but the host and
        // students whose self-reported gender is female — same rule as
        // the feed, including when gender is unset (fail closed).
        if (data.is_female_only && data.creator_id !== session.user.id) {
          const { data: userProfile } = await supabase
            .from("profiles")
            .select("gender")
            .eq("id", session.user.id)
            .maybeSingle();

          if (!isCurrent()) return;
          if (userProfile?.gender !== "female") {
            toast.error("This ride is female-only (self-reported gender).");
            goHome();
            return;
          }
        }
      }

      const [enriched] = await enrichLoopsWithDisplay([data]);
      if (!isCurrent()) return;
      const formatted: Loop = {
        ...enriched,
        creator: enriched.creator
          ? {
              display_name: enriched.creator.display_name,
              avatar_url: enriched.creator.avatar_url,
            }
          : enriched.creator,
        creator_id: enriched.creator_id || "",
        departure_time: enriched.departure_time || "",
        created_at: enriched.created_at || "",
        is_female_only: Boolean(enriched.is_female_only),
        member_count: enriched.member_count || 0,
      } as Loop;
      setSelectedLoop(formatted);
      if (targetView === "chat" && viewRef.current !== "ride-details") {
        setChatSource("chat-list");
      }
      applyView(targetView);
      // Canonicalize the entry (/?loop=<id> becomes /ride/<id>) without
      // adding a history step Back would have to undo.
      window.history.replaceState(
        { view: targetView, rideId, inApp: true },
        "",
        buildAppRoute(targetView, rideId)
      );
    };

    const route = parseAppRoute(window.location.pathname, window.location.search);
    // Consumes any remembered pending ride either way, so it cannot
    // hijack a later, unrelated login.
    const target = resolveRideLinkTarget(window.location.search);
    const isInAppEntry =
      (window.history.state as { inApp?: boolean } | null)?.inApp === true;

    if (target.invalid || route.invalidRideId) {
      toast.error(RIDE_LINK_INVALID_MESSAGE);
      goHome();
    } else if (route.rideId && (route.view === "ride-details" || route.view === "chat")) {
      // Invite validation applies to a freshly opened ride link, not to
      // a refresh/back-forward of a screen the user already reached
      // in-app, and not to chat (membership/RLS govern chat access, and
      // past-ride chats stay reopenable).
      void openRideById(
        route.rideId,
        route.view,
        route.view === "ride-details" && !isInAppEntry
      );
    } else if (target.rideId) {
      // Pending ride remembered across a login redirect that dropped
      // the original URL.
      void openRideById(target.rideId, "ride-details", true);
    } else if (!route.known) {
      goHome();
    } else {
      // Initial view state already matches this route; just
      // canonicalize the URL (aliases, trailing slash).
      window.history.replaceState(
        { view: route.view, inApp: true },
        "",
        buildAppRoute(route.view)
      );
    }

    const handlePopState = () => {
      const next = parseAppRoute(window.location.pathname, window.location.search);
      if (next.invalidRideId) {
        goHome();
        return;
      }
      if (next.rideId && (next.view === "ride-details" || next.view === "chat")) {
        if (selectedLoopRef.current?.id === next.rideId) {
          if (next.view === "chat" && viewRef.current !== "ride-details") {
            setChatSource("chat-list");
          }
          applyView(next.view);
        } else {
          // Back/forward to a different ride than the one selected:
          // load it (already validated when first opened, so no invite
          // gate) instead of showing the wrong ride under its URL.
          void openRideById(next.rideId, next.view, false);
        }
        return;
      }
      applyView(next.known ? next.view : "home");
    };
    window.addEventListener("popstate", handlePopState);

    // Push tap while the app is already open: the service worker
    // postMessages the target when it cannot navigate the client itself
    // (no WindowClient.navigate, e.g. iOS). Route to the exact ride the
    // push names instead of leaving the user on their last screen. Only
    // same-origin app routes are honoured; anything else is ignored.
    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (!data || data.type !== "LOOP_NOTIFICATION_NAVIGATE" || !data.url) return;
      let parsed: URL;
      try {
        parsed = new URL(data.url, window.location.origin);
      } catch {
        return;
      }
      if (parsed.origin !== window.location.origin) return;
      const next = parseAppRoute(parsed.pathname, parsed.search);
      if (next.invalidRideId || !next.known) return;
      if (next.rideId && (next.view === "ride-details" || next.view === "chat")) {
        // No invite gate: a push only goes to the host/members of that
        // ride, and a cancel push must land on the cancelled ride, not
        // bounce home with a "dead link" toast.
        void openRideById(next.rideId, next.view, false);
        return;
      }
      applyView(next.view);
      window.history.pushState(
        { view: next.view, inApp: true },
        "",
        buildAppRoute(next.view)
      );
    };
    navigator.serviceWorker?.addEventListener("message", handleServiceWorkerMessage);

    return () => {
      window.removeEventListener("popstate", handlePopState);
      navigator.serviceWorker?.removeEventListener("message", handleServiceWorkerMessage);
    };
  }, [applyView, setSelectedLoop, session.user.id]);

  // Loop directory & memberships hook
  const {
    activeLoops,
    chatLoops,
    loadMoreLoops,
    hasMoreLoops,
    isLoadingMoreLoops,
    userJoinedLoops,
    userLoops,
    isJoining,
    isDeleting,
    showGenderSelect,
    setShowGenderSelect,
    pendingAction,
    setPendingAction,
    fetchLoops,
    searchLoops,
    lastLoopsFetchAt,
    loopsFetchFailed,
    loopsCacheSavedAt,
    fetchUserMemberships,
    registerCreatedLoop,
    joinLoop,
    deleteLoop,
    leaveLoop,
  } = useLoopDirectory({
    session,
    profile,
    profileRef,
    fetchProfile,
    view,
    setView,
    selectedLoop,
    setSelectedLoop,
    setChatSource,
    reconcileUnread,
  });

  // Emergency SOS hook
  const {
    emergencyContact,
    emergencyContacts,
    saveEmergencyContact,
    saveEmergencyContacts,
    showSosModal,
    setShowSosModal,
    showEmergencyContactModal,
    setShowEmergencyContactModal,
    triggerSos,
  } = useEmergencySos({
    session,
    activeLoops,
    userJoinedLoops,
    userLoops,
    selectedLoop,
  });

  const formatTime = useCallback((iso: string) => {
    const d = new Date(iso);
    return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });
  }, []);

  const value: LoopContextValue = useMemo(
    () => ({
    session,
    view,
    setView,
    selectedLoop,
    setSelectedLoop,
    theme,
    themeTransition,
    toggleTheme,
    setTheme,
    profile,
    isProfileLoaded,
    profileLoadFailed,
    fetchProfile,
    updateProfile,
    handleSignOut,
    activeLoops,
    chatLoops,
    fetchLoops,
    searchLoops,
    lastLoopsFetchAt,
    loopsFetchFailed,
    loopsCacheSavedAt,
    loadMoreLoops,
    hasMoreLoops,
    isLoadingMoreLoops,
    userJoinedLoops,
    userLoops,
    fetchUserMemberships,
    registerCreatedLoop,
    joinLoop,
    deleteLoop,
    leaveLoop,
    isJoining,
    isDeleting,
    showGenderSelect,
    setShowGenderSelect,
    pendingAction,
    setPendingAction,
    formatTime,
    chatSource,
    setChatSource,
    unreadLoopIds,
    markLoopAsRead,
    reconcileUnread,
    createPrefill,
    setCreatePrefill,
    emergencyContact,
    emergencyContacts,
    saveEmergencyContact,
    saveEmergencyContacts,
    showSosModal,
    setShowSosModal,
    showEmergencyContactModal,
    setShowEmergencyContactModal,
    triggerSos,
    showTermsModal,
    setShowTermsModal,
    showTeluguGuideModal,
    setShowTeluguGuideModal,
    showCreatorModal,
    setShowCreatorModal,
    showBuyCoffeeModal,
    setShowBuyCoffeeModal,
    isMessageSearchOpen,
    setIsMessageSearchOpen,
    toggleMessageSearch,
    isChatSearchOpen,
    setIsChatSearchOpen,
    toggleChatSearch,
  }),
    [
      session, view, setView, selectedLoop, setSelectedLoop, theme, themeTransition, toggleTheme, setTheme,
      profile, isProfileLoaded, profileLoadFailed, fetchProfile, updateProfile, handleSignOut, activeLoops, chatLoops, fetchLoops, searchLoops,
      lastLoopsFetchAt, loopsFetchFailed, loopsCacheSavedAt, loadMoreLoops, hasMoreLoops, isLoadingMoreLoops,
      userJoinedLoops, userLoops, fetchUserMemberships, registerCreatedLoop, joinLoop, deleteLoop,
      leaveLoop, isJoining, isDeleting, showGenderSelect, setShowGenderSelect, pendingAction,
      setPendingAction, formatTime, chatSource, setChatSource, unreadLoopIds, markLoopAsRead,
      reconcileUnread,
      createPrefill, setCreatePrefill, emergencyContact, emergencyContacts, saveEmergencyContact,
      saveEmergencyContacts, showSosModal, setShowSosModal, showEmergencyContactModal,
      setShowEmergencyContactModal, triggerSos, showTermsModal, setShowTermsModal,
      showTeluguGuideModal, setShowTeluguGuideModal, showCreatorModal, setShowCreatorModal,
      showBuyCoffeeModal, setShowBuyCoffeeModal, isMessageSearchOpen, setIsMessageSearchOpen,
      toggleMessageSearch, isChatSearchOpen, setIsChatSearchOpen, toggleChatSearch,
    ]
  );

  return <LoopContext.Provider value={value}>{children}</LoopContext.Provider>;
}

export function LoopProvider({ session, children }: { session: Session; children: React.ReactNode }) {
  return (
    <UIProvider>
      <LoopProviderInner session={session}>{children}</LoopProviderInner>
    </UIProvider>
  );
}
