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
import { UIProvider, useUI } from "@/lib/UIContext";
import type { SearchLoopsResult } from "@/lib/loopFeed";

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
  updateProfile: (updates: Partial<Profile>) => Promise<boolean>;
  handleSignOut: () => Promise<void>;

  // Loops
  activeLoops: Loop[];
  chatLoops: Loop[];
  fetchLoops: (force?: boolean) => Promise<void>;
  searchLoops: (query: string) => Promise<SearchLoopsResult>;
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
  pendingAction: { type: "create" | "join"; data?: Loop; prefill?: { destination?: string; depart_date?: string; depart_time?: string } } | null;
  setPendingAction: (a: { type: "create" | "join"; data?: Loop; prefill?: { destination?: string; depart_date?: string; depart_time?: string } } | null) => void;

  // Utility
  formatTime: (iso: string) => string;
  chatSource: "ride-details" | "chat-list";
  setChatSource: (s: "ride-details" | "chat-list") => void;

  // Messages & notifications
  unreadLoopIds: string[];
  markLoopAsRead: (loopId: string) => void;
  reconcileUnread: () => Promise<void>;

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
  const [view, setViewState] = useState<View>("home");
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
  // Client timestamp: PostgREST cannot set last_read_at = now() on the
  // upsert-conflict path, and there is no mark-read RPC; a skewed device
  // clock can therefore leave a badge stale until reconcile. Called only
  // on chat entry, never on ride-details open.
  const persistReadMark = useCallback(
    (loopId: string) => {
      void supabase
        .from("chat_read_state")
        .upsert(
          { user_id: session.user.id, loop_id: loopId, last_read_at: new Date().toISOString() },
          { onConflict: "user_id,loop_id" }
        )
        .then(({ error }) => {
          if (error) logger.error("unread read-mark write failed:", error);
        });
    },
    [session.user.id]
  );

  // Ask the DB for the authoritative unread set and adopt it. Called on load
  // and on every membership refresh; the loop the user is actively reading is
  // excluded (the same rule the realtime handler applies).
  const unreadReconcileBusyRef = useRef(false);
  const reconcileUnread = useCallback(async () => {
    if (unreadReconcileBusyRef.current) return;
    unreadReconcileBusyRef.current = true;
    try {
      const { data, error } = await supabase.rpc("get_unread_loop_ids");
      if (error) {
        logger.error("unread reconcile failed:", error);
        return;
      }
      const serverUnread = (data as { loop_id: string }[] | null)?.map((r) => r.loop_id) ?? [];
      const readingId = viewRef.current === "chat" ? selectedLoopRef.current?.id : undefined;
      setUnreadLoopIds(serverUnread.filter((id) => id !== readingId));
    } finally {
      unreadReconcileBusyRef.current = false;
    }
  }, []);

  const setSelectedLoop = useCallback(
    (loop: Loop | null) => {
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
    fetchProfile,
    updateProfile,
    theme,
    themeTransition,
    toggleTheme,
    setTheme,
    handleSignOut,
  } = useAuthSession({ session });

  // Browser navigation & Deep link handler
  const setView = useCallback((v: View) => {
    setViewState(v);
    window.history.pushState({ view: v }, "", "");
  }, []);

  const selectedLoopRef = useRef(selectedLoop);
  useEffect(() => {
    selectedLoopRef.current = selectedLoop;
  }, [selectedLoop]);

  useEffect(() => {
    // Check for deep-linked loop (?loop=<id>)
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const deepLoopId = params.get("loop");

      if (deepLoopId) {
        (async () => {
          const { data, error } = await supabase
            .from("loops")
            .select("*, loop_members(count), creator:profiles!fk_loops_creator_id(display_name, avatar_url)")
            .eq("id", deepLoopId)
            .single();

          if (data && !error) {
            // Check if ride has ended, cancelled, or expired
            const isEnded = ["cancelled", "ended", "expired"].includes(data.status || "");
            const isExpired = data.expires_at && new Date(data.expires_at) < new Date();
            const isOld = Date.now() - new Date(data.departure_time || "").getTime() > 2 * 60 * 60 * 1000;
            if (isEnded || isExpired || isOld) {
              toast.info("This ride has already ended or expired.");
              setViewState("home");
              window.history.replaceState({ view: "home" }, "", window.location.pathname);
              return;
            }

            // Check female-only restriction
            if (data.is_female_only && data.creator_id !== session.user.id) {
              const { data: userProfile } = await supabase
                .from("profiles")
                .select("gender")
                .eq("id", session.user.id)
                .maybeSingle();

              if (userProfile && userProfile.gender && userProfile.gender !== "female") {
                toast.error("This ride is female-only (self-reported gender).");
                setViewState("home");
                window.history.replaceState({ view: "home" }, "", window.location.pathname);
                return;
              }
            }

            const formatted: Loop = {
              ...data,
              creator: data.creator
                ? {
                    display_name: (data.creator as { display_name?: string | null }).display_name,
                    avatar_url: (data.creator as { avatar_url?: string | null }).avatar_url,
                  }
                : data.creator,
              creator_id: data.creator_id || "",
              departure_time: data.departure_time || "",
              created_at: data.created_at || "",
              is_female_only: Boolean(data.is_female_only),
              member_count: (data.loop_members as unknown as { count: number }[])?.[0]?.count || 0,
            } as Loop;
            setSelectedLoop(formatted);
            setViewState("ride-details");
            window.history.replaceState({ view: "ride-details" }, "", window.location.pathname);
            return;
          }
          window.history.replaceState({ view: "home" }, "", window.location.pathname);
        })();
      } else {
        window.history.replaceState({ view: "home" }, "", "");
      }
    }

    const handlePopState = (e: PopStateEvent) => {
      if (e.state?.view) {
        if ((e.state.view === "chat" || e.state.view === "ride-details") && !selectedLoopRef.current) {
          setViewState("home");
          return;
        }
        setViewState(e.state.view);
      } else {
        setViewState("home");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [setSelectedLoop, session.user.id]);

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
    setSelectedLoopState,
    setChatSource,
    setUnreadLoopIds,
    reconcileUnread,
    setCreatePrefill,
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
      profile, isProfileLoaded, updateProfile, handleSignOut, activeLoops, chatLoops, fetchLoops, searchLoops,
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
