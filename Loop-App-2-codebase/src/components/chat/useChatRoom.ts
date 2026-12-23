"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { logger } from "@/lib/logger";
import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";
import type { Message, Loop, LoopMember, Profile, View } from "@/lib/types";
import type { Session } from "@supabase/supabase-js";
import { LRUCache } from "@/lib/cache";
import { formatDepartureFull } from "@/lib/dateFormatter";
import { haptic } from "@/lib/haptics";
import { useChatSearch } from "./useChatSearch";
import { useMessageHoldActions } from "./useMessageHoldActions";
import { useChatRoster } from "./useChatRoster";
import { enrichMessageProfiles, insertChatMessage, MESSAGE_SELECT_COLUMNS, MESSAGE_SELECT_COLUMNS_LEGACY } from "@/lib/chatMessages";
import { enrichLoopsWithDisplay } from "@/lib/loopDisplay";
import {
  chatReadOnlyMessage,
  isChatClosedError,
  reconcileFetchedMessages,
  removeMessageById,
} from "@/lib/rideState";
import { shareRideInvite } from "@/lib/rideLink";
import { isGeolocationPermissionDenied } from "@/lib/geolocation";
import { startVisibilityPolling } from "@/lib/polling";
import { createCoalescedRefetch } from "@/lib/coalescedRefetch";

const messageCache = new LRUCache<string, Message[]>({ maxSize: 30 });
const PAGE_SIZE = 25;

/**
 * Chat fallback poll cadence — only ticks while the realtime channel
 * is NOT subscribed. Realtime delivers messages/members live, so the
 * old unconditional 25s poll (~4 queries a tick: messages + profile
 * enrichment + roster + contacts) duplicated it at 9.6 queries/min
 * per open chat. Now: 0/min while realtime is healthy; if the socket
 * drops (or the free plan's 200-connection wall rejects it), a
 * jittered 60s poll keeps chat updating within about a minute, and
 * disconnect / reconnect / return-to-tab each refresh immediately.
 */
export const CHAT_FALLBACK_POLL_MS = 60_000;
export const CHAT_FALLBACK_JITTER_MS = 15_000;

interface UseChatRoomOptions {
  session: Session;
  selectedLoop: Loop | null;
  setSelectedLoop: (loop: Loop | null) => void;
  profile: Profile;
  userJoinedLoops: string[];
  userLoops: string[];
  activeLoops: Loop[];
  setView: (view: View) => void;
}

export function useChatRoom({
  session,
  selectedLoop,
  setSelectedLoop,
  profile,
  userJoinedLoops,
  userLoops,
  activeLoops,
  setView,
}: UseChatRoomOptions) {
  // Per-user cache key: messages must never be readable by a different
  // account that shares the same device/browser profile.
  const messagesCacheKey = useCallback(
    (loopId: string) => `loop_messages_${session.user.id}_${loopId}`,
    [session.user.id]
  );

  const [messages, setMessages] = useState<Message[]>(() => {
    if (selectedLoop?.id) {
      const fromMem = messageCache.get(selectedLoop.id);
      if (fromMem) return fromMem;
      if (typeof window !== "undefined") {
        try {
          const cached = localStorage.getItem(messagesCacheKey(selectedLoop.id));
          if (cached) return JSON.parse(cached);
        } catch (err) { logger.error("src/components/chat/useChatRoom.ts: swallowed non-fatal error", err); }
      }
    }
    return [];
  });
  const [newMessage, setNewMessage] = useState("");
  // Composer drafts are per-ride: text typed in one ride's chat must
  // never appear (or be sent) in another ride's composer.
  const draftsRef = useRef<Map<string, string>>(new Map());
  const newMessageRef = useRef("");
  useEffect(() => {
    newMessageRef.current = newMessage;
  }, [newMessage]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSharingLocation, setIsSharingLocation] = useState(false);
  // True after a PERMISSION_DENIED share attempt: ChatView shows the
  // blocked-location help banner with steps + Retry. Cleared at the
  // start of every new attempt so a press always re-asks fresh.
  const [locationDenied, setLocationDenied] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, []);
  const chatReadOnly = selectedLoop ? chatReadOnlyMessage(selectedLoop, nowMs) : null;
  const [avatarErrors] = useState<Record<string, boolean>>({});

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const currentLoopIdRef = useRef<string | null>(null);
  const loopMembersRef = useRef<LoopMember[]>([]);
  // Monotonic fetch generation: replies from a stale fetch (loop switched,
  // slow poll raced a realtime refresh) must never paint or overwrite cache.
  const fetchGenRef = useRef(0);
  // Owner of the module-level in-memory message cache; the mount effect wipes
  // the cache when a different account starts using the same tab.
  const cacheOwnerRef = useRef<string | null>(null);

  // Sub-hook 1: Search & Filtering
  const { searchQuery, setSearchQuery, matchingMsgIds } = useChatSearch(
    messages,
    session.user.id,
    profile.display_name
  );

  // Sub-hook 2: Touch/Hold Gestures & Message Actions
  const {
    editingMsgId,
    setEditingMsgId,
    editingContent,
    setEditingContent,
    actionMenuMsg,
    setActionMenuMsg,
    holdingMsgId,
    didTriggerHoldRef,
    startHold,
    moveHold,
    endHold,
    startEditMessage,
  } = useMessageHoldActions();

  // Sub-hook 3: Member Roster & Contacts
  const { members, selectedUser, setSelectedUser, fetchMembers } = useChatRoster({
    session,
    selectedLoop,
    setSelectedLoop,
    profile,
    userLoops,
    setView,
  });

  useEffect(() => {
    loopMembersRef.current = members;
  }, [members]);

  const scrollToBottom = useCallback((force = false) => {
    if (chatScrollRef.current) {
      const { scrollHeight, clientHeight } = chatScrollRef.current;
      if (force || scrollHeight > clientHeight + 20) {
        chatScrollRef.current.scrollTop = scrollHeight - clientHeight;
      }
    }
  }, []);

  // Single write path for the in-memory + localStorage message caches, so
  // a deletion/edit can never purge one copy and resurrect from the other.
  const persistMessages = useCallback(
    (loopId: string, msgs: Message[]) => {
      messageCache.set(loopId, msgs);
      try {
        localStorage.setItem(messagesCacheKey(loopId), JSON.stringify(msgs));
      } catch (err) { logger.error("src/components/chat/useChatRoom.ts: swallowed non-fatal error", err); }
    },
    [messagesCacheKey]
  );

  // Merge a fetched latest-page into what is already on screen, dropping
  // rows deleted inside the fetched window (reconcileFetchedMessages).
  // Replacing state wiped older history paged in via loadMoreMessages on
  // every realtime/poll refetch; a pure union kept deleted messages
  // (location pins included) alive forever.
  const applyFetchedPage = useCallback(
    (loopId: string, page: Message[], pageRowCount: number, fetchedAtMs: number) => {
      // Late page for a ride the user already left: cache it under its
      // own ride only; never paint it over the current chat.
      if (currentLoopIdRef.current && currentLoopIdRef.current !== loopId) {
        const cached = messageCache.get(loopId) ?? [];
        persistMessages(
          loopId,
          reconcileFetchedMessages(cached, page, {
            pageSize: PAGE_SIZE,
            fetchedAtMs,
          })
        );
        return;
      }
      setMessages((prev) => {
        // Only merge when the on-screen messages belong to this loop.
        const sameLoop = prev.length === 0 || prev[0].loop_id === loopId;
        const merged = reconcileFetchedMessages(sameLoop ? prev : [], page, {
          pageSize: PAGE_SIZE,
          fetchedAtMs,
        });
        persistMessages(loopId, merged);
        // A full latest page means older rows may exist. A short page only
        // proves "no more" when nothing older than the page is loaded.
        setHasMoreMessages((prevHasMore) =>
          pageRowCount === PAGE_SIZE ? true : merged.length > page.length ? prevHasMore : false
        );
        return merged;
      });
    },
    [persistMessages]
  );

  // Purge one deleted message from screen + both caches immediately
  // (realtime DELETE and own delete share this path).
  const purgeMessage = useCallback(
    (loopId: string, messageId: string) => {
      setMessages((prev) => {
        const sameLoop = prev.length === 0 || prev[0].loop_id === loopId;
        if (!sameLoop) return prev;
        const next = removeMessageById(prev, messageId);
        if (next.length !== prev.length) persistMessages(loopId, next);
        return next;
      });
      // The cached copy may hold the row even when it is not on screen
      // (another ride's chat was opened since); purge it there too.
      const cached = messageCache.get(loopId);
      if (cached && cached.some((m) => m.id === messageId)) {
        persistMessages(loopId, removeMessageById(cached, messageId));
      } else if (!cached) {
        try {
          const raw = localStorage.getItem(messagesCacheKey(loopId));
          if (raw) {
            const parsed = JSON.parse(raw) as Message[];
            if (Array.isArray(parsed) && parsed.some((m) => m.id === messageId)) {
              persistMessages(loopId, removeMessageById(parsed, messageId));
            }
          }
        } catch (err) { logger.error("src/components/chat/useChatRoom.ts: swallowed non-fatal error", err); }
      }
    },
    [messagesCacheKey, persistMessages]
  );
  const purgeMessageRef = useRef(purgeMessage);
  useEffect(() => {
    purgeMessageRef.current = purgeMessage;
  }, [purgeMessage]);

  const profileRef = useRef(profile);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // Apply a realtime INSERT/UPDATE payload directly instead of
  // refetching the latest 25 messages + profile enrichment on every
  // event (2 queries x every viewer x every message). The payload
  // row is RLS-filtered and carries the same columns the select
  // returns; sender display comes from the already-loaded roster or
  // an earlier message by the same sender. Anything this cannot
  // apply cleanly (unknown sender name, out-of-window row, partial
  // payload) is fixed by the coalesced reconcile fetch the handler
  // schedules after every burst — one delayed refetch per burst,
  // not one per message.
  const applyRealtimeMessage = useCallback(
    (
      loopId: string,
      payload: { eventType?: string; new?: Partial<Message> | null }
    ) => {
      const row = payload.new;
      if (!row?.id || row.loop_id !== loopId) return;
      if (typeof row.content !== "string") return;
      // Own inserts settle through the send path (optimistic row ->
      // DB row); applying the echo too would duplicate the message
      // until reconcile. A message sent from another device is
      // picked up by the scheduled reconcile instead.
      if (payload.eventType === "INSERT" && row.user_id === session.user.id) return;
      const rowId = row.id;
      const rowContent = row.content;
      setMessages((prev) => {
        const sameLoop = prev.length === 0 || prev[0].loop_id === loopId;
        if (!sameLoop) return prev;
        const existing = prev.find((m) => m.id === row.id);
        if (payload.eventType === "INSERT" && existing) return prev;
        // UPDATE for a row outside the loaded window: leave it to
        // the reconcile fetch rather than splicing history in.
        if (payload.eventType === "UPDATE" && !existing) return prev;
        const rosterSender = loopMembersRef.current.find(
          (mem) => mem.user_id === row.user_id
        );
        const senderProfiles =
          existing?.profiles ??
          (rosterSender?.profiles
            ? {
                display_name: rosterSender.profiles.display_name,
                avatar_url: rosterSender.profiles.avatar_url ?? null,
                is_student_verified:
                  rosterSender.profiles.is_student_verified ?? null,
              }
            : undefined) ??
          prev.find((m) => m.user_id === row.user_id && m.profiles)?.profiles ??
          (row.user_id === session.user.id
            ? {
                display_name: profileRef.current.display_name || "You",
                avatar_url: profileRef.current.avatar_url,
                is_student_verified: profileRef.current.is_student_verified,
              }
            : { display_name: "Member" });
        const msg: Message = {
          ...existing,
          id: rowId,
          loop_id: loopId,
          user_id: row.user_id ?? existing?.user_id ?? "",
          content: rowContent,
          created_at:
            row.created_at ?? existing?.created_at ?? new Date().toISOString(),
          edited_at: row.edited_at ?? existing?.edited_at ?? null,
          kind: row.kind ?? existing?.kind ?? null,
          payload: row.payload ?? existing?.payload ?? null,
          reactions:
            row.reactions && typeof row.reactions === "object"
              ? row.reactions
              : existing?.reactions ?? {},
          profiles: senderProfiles,
        };
        const next = existing
          ? prev.map((m) => (m.id === msg.id ? msg : m))
          : [...prev, msg].sort(
              (a, b) =>
                a.created_at.localeCompare(b.created_at) ||
                a.id.localeCompare(b.id)
            );
        persistMessages(loopId, next);
        return next;
      });
      if (payload.eventType === "INSERT") {
        requestAnimationFrame(() => scrollToBottom(false));
      }
    },
    [persistMessages, scrollToBottom, session.user.id]
  );
  const applyRealtimeMessageRef = useRef(applyRealtimeMessage);
  useEffect(() => {
    applyRealtimeMessageRef.current = applyRealtimeMessage;
  }, [applyRealtimeMessage]);

  const fetchMessages = useCallback(
    async (loopId: string) => {
      const gen = ++fetchGenRef.current;
      const fetchedAtMs = Date.now();
      const { data, error } = await supabase
        .from("messages")
        .select(MESSAGE_SELECT_COLUMNS)
        .eq("loop_id", loopId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(PAGE_SIZE);

      if (gen !== fetchGenRef.current) return; // a newer fetch superseded this one

      if (error) {
        logger.error("fetchMessages error:", error);
        const fallbackFetchedAtMs = Date.now();
        const { data: fallbackData } = await supabase
          .from("messages")
          .select(MESSAGE_SELECT_COLUMNS_LEGACY)
          .eq("loop_id", loopId)
          .order("created_at", { ascending: false })
          .limit(PAGE_SIZE);
        if (gen !== fetchGenRef.current) return; // stale during the fallback round-trip
        if (fallbackData) {
          const enriched = fallbackData.reverse().map((m) => {
            const sender = loopMembersRef.current.find((mem) => mem.user_id === m.user_id);
            return {
              id: m.id,
              loop_id: m.loop_id || loopId,
              user_id: m.user_id || "",
              content: m.content,
              created_at: m.created_at || new Date().toISOString(),
              edited_at: m.edited_at,
              reactions: (m.reactions && typeof m.reactions === "object" ? m.reactions : {}) as Message["reactions"],
              profiles: sender?.profiles
                ? {
                    display_name: sender.profiles.display_name,
                    avatar_url: sender.profiles.avatar_url ?? null,
                    is_student_verified: sender.profiles.is_student_verified ?? null,
                  }
                : { display_name: "Member" },
            } as Message;
          });
          applyFetchedPage(loopId, enriched, fallbackData.length, fallbackFetchedAtMs);
          requestAnimationFrame(() => scrollToBottom(false));
        }
      } else if (data) {
        const msgs = await enrichMessageProfiles((data as unknown as Message[]).reverse());
        if (gen !== fetchGenRef.current) return;
        applyFetchedPage(loopId, msgs, data.length, fetchedAtMs);
        requestAnimationFrame(() => scrollToBottom(false));
      }
    },
    [scrollToBottom, applyFetchedPage]
  );

  // Fetch messages on mount or loop change (instant 0ms cache check)
  useEffect(() => {
    if (cacheOwnerRef.current !== session.user.id) {
      messageCache.clear();
      cacheOwnerRef.current = session.user.id;
    }
    if (!selectedLoop?.id) return;
    if (currentLoopIdRef.current !== selectedLoop.id) {
      const prevLoopId = currentLoopIdRef.current;
      if (prevLoopId) draftsRef.current.set(prevLoopId, newMessageRef.current);
      currentLoopIdRef.current = selectedLoop.id;
      setNewMessage(draftsRef.current.get(selectedLoop.id) ?? "");
      setHasMoreMessages(false);
      const cached = messageCache.get(selectedLoop.id);
      if (cached) {
        setMessages(cached);
      } else if (typeof window !== "undefined") {
        try {
          const localCached = localStorage.getItem(messagesCacheKey(selectedLoop.id));
          setMessages(localCached ? JSON.parse(localCached) : []);
        } catch {
          setMessages([]);
        }
      } else {
        setMessages([]);
      }
    }
    fetchMessages(selectedLoop.id);
    fetchMembers(selectedLoop.id);
  }, [selectedLoop?.id, fetchMessages, fetchMembers, messagesCacheKey, session.user.id]);

  // Latest-fetch refs: keep the realtime subscription alive across parent
  // re-renders. fetchMembers/fetchMessages identities churn with context objects
  // (loops, profile); recreating the channel on every refresh caused missed
  // messages while the socket re-connected. Only loopId should re-subscribe.
  const selectedLoopRef = useRef(selectedLoop);
  const setSelectedLoopRef = useRef(setSelectedLoop);
  useEffect(() => {
    selectedLoopRef.current = selectedLoop;
    setSelectedLoopRef.current = setSelectedLoop;
  }, [selectedLoop, setSelectedLoop]);
  const fetchMessagesRef = useRef(fetchMessages);
  const fetchMembersRef = useRef(fetchMembers);
  useEffect(() => {
    fetchMessagesRef.current = fetchMessages;
    fetchMembersRef.current = fetchMembers;
  }, [fetchMessages, fetchMembers]);

  // Realtime WebSocket subscription for instant message & member
  // updates — the ONLY realtime channel in the app (chat-only
  // realtime: every other screen polls, so the free plan's
  // 200-connection wall only counts students actually inside a chat
  // room, per tab). The fallback poll below only queries while this
  // channel is not subscribed (see CHAT_FALLBACK_POLL_MS). Cleanup
  // removes the channel AND disconnects the socket (see below), so
  // leaving the chat frees the connection immediately instead of
  // lingering ~50s on supabase-js's empty-channel grace period;
  // entering the next chat reconnects on subscribe.
  useEffect(() => {
    if (!selectedLoop?.id) return;
    const loopId = selectedLoop.id;

    let stopped = false;
    let realtimeConnected = false;
    let realtimeEverConnected = false;
    const refreshChat = () => {
      fetchMessagesRef.current(loopId);
      fetchMembersRef.current(loopId);
    };
    const refreshIfVisible = () => {
      if (!stopped && document.visibilityState === "visible") refreshChat();
    };

    // Herd control: message/member payloads are applied locally
    // (below); these schedulers turn a burst of events into ONE
    // delayed, jittered reconcile fetch each, instead of a refetch
    // per event per viewer. Hidden tabs drop the run — the polling
    // helper's return-to-tab refresh covers them.
    const messageReconcile = createCoalescedRefetch(
      () => fetchMessagesRef.current(loopId),
      { delayMs: 1200, jitterMs: 800, maxWaitMs: 4000 }
    );
    const memberRefresh = createCoalescedRefetch(
      () => fetchMembersRef.current(loopId),
      { delayMs: 800, jitterMs: 800, maxWaitMs: 4000 }
    );

    const channel = supabase
      .channel(`chat-room-${loopId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "messages",
          filter: `loop_id=eq.${loopId}`,
        },
        (payload) => {
          // A deleted message (location pin included) must disappear
          // live for everyone who already loaded it, not wait for a
          // refetch window to cover it. The DELETE payload carries the
          // old row's id; purge it from screen + caches, then refetch
          // to reconcile anything else that changed.
          if (payload.eventType === "DELETE") {
            const deletedId = (payload.old as { id?: string } | null)?.id;
            if (deletedId) purgeMessageRef.current(loopId, deletedId);
          } else {
            // INSERT/UPDATE: paint from the payload now; the
            // coalesced reconcile below verifies the burst once.
            applyRealtimeMessageRef.current(loopId, payload);
          }
          messageReconcile.schedule();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "loop_members",
          filter: `loop_id=eq.${loopId}`,
        },
        () => {
          // Roster refetch is 2 RPCs; a join/leave burst coalesces
          // into one delayed refresh instead of one per event.
          memberRefresh.schedule();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "loops",
          filter: `id=eq.${loopId}`,
        },
        (payload) => {
          // Ride cancelled/ended under an open chat: adopt the new status
          // so the read-only banner + disabled composer appear immediately
          // instead of the next send failing with a raw RLS error.
          const updated = payload.new as Partial<Loop>;
          if (!updated?.id) return;
          const prev = selectedLoopRef.current;
          if (prev && prev.id === updated.id) {
            setSelectedLoopRef.current({
              ...prev,
              ...updated,
              creator: prev.creator,
              member_count: prev.member_count,
            } as Loop);
          }
        }
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          // A reconnect may have missed events while down, and the
          // poll ticks stop once connected — catch up once, now.
          // The first subscribe needs no catch-up: mount just fetched.
          const reconnected = realtimeEverConnected && !realtimeConnected;
          realtimeConnected = true;
          realtimeEverConnected = true;
          if (reconnected) refreshIfVisible();
        } else {
          // CHANNEL_ERROR / TIMED_OUT / CLOSED: fall back to polling,
          // starting with an immediate refresh instead of waiting out
          // the first interval. A channel that never connected (e.g.
          // free-plan connection wall) skips the immediate refresh —
          // mount just fetched — and polls from the first tick.
          const wasConnected = realtimeConnected;
          realtimeConnected = false;
          if (wasConnected) refreshIfVisible();
        }
      });

    // Fallback polling: jittered 60s, paused while hidden, and each
    // tick is a no-op while realtime is subscribed. Returning to the
    // tab always refreshes, connected or not — a backgrounded socket
    // may have missed events even if it still reports SUBSCRIBED.
    const stopPolling = startVisibilityPolling(
      (reason) => {
        if (reason === "poll" && realtimeConnected) return;
        refreshChat();
      },
      { intervalMs: CHAT_FALLBACK_POLL_MS, jitterMs: CHAT_FALLBACK_JITTER_MS }
    );

    return () => {
      stopped = true;
      messageReconcile.cancel();
      memberRefresh.cancel();
      stopPolling();
      // Free the socket now, not after supabase-js's ~50s
      // empty-channel grace (also disabled via
      // disconnectOnEmptyChannelsAfterMs in lib/supabase). Explicit
      // disconnect covers the path the config cannot: if the
      // unsubscribe ack times out (socket already down), removeChannel
      // never tears the channel down, so race it against a short
      // timer and disconnect anyway — that also stops the client's
      // reconnect loop from resurrecting a socket nobody is using.
      // Guarded on no channels remaining, so switching straight to
      // another chat (new channel already subscribed by the time
      // this resolves) never disconnects the new room. A stale
      // channel left in the list by a timed-out unsubscribe is
      // returned again on re-entry to the same ride and re-subscribes
      // (pre-existing supabase-js behaviour; handlers are idempotent
      // and reconciles coalesce).
      void Promise.race([
        supabase.removeChannel(channel),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ])
        .catch(() => undefined)
        .then(() => {
          if (supabase.getChannels().length === 0) {
            return supabase.realtime.disconnect();
          }
          return undefined;
        })
        .catch(() => undefined);
    };
  }, [selectedLoop?.id]);

  const loadMoreMessages = async () => {
    if (!selectedLoop?.id || messages.length === 0 || isLoadingMore) return;
    setIsLoadingMore(true);
    const loopId = selectedLoop.id;

    // Keyset on (created_at, id): a plain created_at < cursor skips or
    // repeats messages that share the oldest loaded timestamp.
    const oldest = messages[0];
    const fetchedAtMs = Date.now();
    const { data, error } = await supabase
      .from("messages")
      .select(MESSAGE_SELECT_COLUMNS)
      .eq("loop_id", loopId)
      .or(
        `created_at.lt.${oldest.created_at},and(created_at.eq.${oldest.created_at},id.lt.${oldest.id})`
      )
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PAGE_SIZE);

    if (currentLoopIdRef.current !== loopId) {
      setIsLoadingMore(false);
      return;
    }
    if (error) {
      // Pre-20261138 the kind/payload columns do not exist yet: retry
      // with legacy columns before surfacing a failure.
      const legacy = await supabase
        .from("messages")
        .select(MESSAGE_SELECT_COLUMNS_LEGACY)
        .eq("loop_id", loopId)
        .or(
          `created_at.lt.${oldest.created_at},and(created_at.eq.${oldest.created_at},id.lt.${oldest.id})`
        )
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(PAGE_SIZE);
      if (legacy.error || !legacy.data) {
        // Surface it and keep hasMore: a failed page load is not proof
        // that history is exhausted.
        logger.error("loadMoreMessages error:", error);
        toast.error("Couldn't load older messages. Please try again.");
        setIsLoadingMore(false);
        return;
      }
      const olderMessages = await enrichMessageProfiles(
        (legacy.data as unknown as Message[]).reverse()
      );
      if (currentLoopIdRef.current !== loopId) {
        setIsLoadingMore(false);
        return;
      }
      setMessages((prev) => {
        if (prev.length > 0 && prev[0].loop_id !== loopId) return prev;
        const combined = reconcileFetchedMessages(prev, olderMessages, {
          pageSize: PAGE_SIZE,
          fetchedAtMs,
          olderThan: oldest,
        });
        persistMessages(loopId, combined);
        return combined;
      });
      setHasMoreMessages(legacy.data.length === PAGE_SIZE);
      setIsLoadingMore(false);
      return;
    }
    if (data && data.length > 0) {
      const olderMessages = await enrichMessageProfiles((data as unknown as Message[]).reverse());
      if (currentLoopIdRef.current !== loopId) {
        setIsLoadingMore(false);
        return;
      }
      setMessages((prev) => {
        if (prev.length > 0 && prev[0].loop_id !== loopId) return prev;
        // Reconcile deletions inside the older window this page covered,
        // and persist to localStorage too (memory-only left deleted
        // rows to resurrect from the stored cache on reload).
        const combined = reconcileFetchedMessages(prev, olderMessages, {
          pageSize: PAGE_SIZE,
          fetchedAtMs,
          olderThan: oldest,
        });
        persistMessages(loopId, combined);
        return combined;
      });
      setHasMoreMessages(data.length === PAGE_SIZE);
    } else {
      // Short/empty older page: everything older than the cursor that
      // is still on screen was deleted; reconcile it away.
      setMessages((prev) => {
        if (prev.length > 0 && prev[0].loop_id !== loopId) return prev;
        const combined = reconcileFetchedMessages(prev, [], {
          pageSize: PAGE_SIZE,
          fetchedAtMs,
          olderThan: oldest,
        });
        persistMessages(loopId, combined);
        return combined;
      });
      setHasMoreMessages(false);
    }
    setIsLoadingMore(false);
  };

  // ---------- Optimistic message plumbing (shared by text + location sends) ----------
  const appendOptimisticMessage = useCallback((m: Message) => {
    setMessages((prev) => {
      // Never append one ride's optimistic row onto another ride's
      // screen (e.g. a location callback landing after a switch).
      if (prev.length > 0 && prev[0].loop_id !== m.loop_id) return prev;
      if (currentLoopIdRef.current && currentLoopIdRef.current !== m.loop_id) {
        return prev;
      }
      return [...prev, m];
    });
  }, []);

  const revertOptimisticMessage = useCallback((tempId: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== tempId));
  }, []);

  // Swap an optimistic row for its DB row and persist exactly once — both send
  // variants (text, location share) previously duplicated this block.
  const settleOptimisticMessage = useCallback(
    (tempId: string, realMsg: Message, loopId: string) => {
      setMessages((prev) => {
        const sameLoop = prev.length === 0 || prev[0].loop_id === loopId;
        if (!sameLoop || currentLoopIdRef.current !== loopId) {
          // Settled after a ride switch: update ONLY the origin
          // ride's cache. Persisting the on-screen (other ride's)
          // messages under loopId poisoned that cache (FRESH5 B3).
          const cached = messageCache.get(loopId) ?? [];
          const next = cached.some((m) => m.id === tempId)
            ? cached.map((m) => (m.id === tempId ? realMsg : m))
            : [...cached, realMsg];
          persistMessages(loopId, next);
          return prev;
        }
        const next = prev.map((m) => (m.id === tempId ? realMsg : m));
        persistMessages(loopId, next);
        return next;
      });
    },
    [persistMessages]
  );

  // Fire-and-forget generic chat ping after a message lands. The server
  // verifies membership + the just-sent message and derives recipients
  // and copy (no sender name, no message text); the client only names
  // the ride. A failure here must never affect sending the message.
  const notifyChatPush = useCallback(
    (loopId: string) => {
      if (!session.access_token) return;
      void fetch("/api/push/notify-chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ loopId }),
        keepalive: true,
      }).catch((notifyErr) => {
        logger.warn("Chat notification request failed:", notifyErr);
      });
    },
    [session.access_token]
  );

  const sendMessage = async () => {
    if (!newMessage.trim() || !selectedLoop?.id) return;
    if (chatReadOnly) {
      toast.error(chatReadOnly);
      return;
    }
    haptic.snap();
    const textToSend = newMessage.trim();
    setNewMessage("");

    const tempId = `temp-${Date.now()}`;
    const loopId = selectedLoop.id;
    appendOptimisticMessage({
      id: tempId,
      loop_id: loopId,
      user_id: session.user.id,
      content: textToSend,
      created_at: new Date().toISOString(),
      profiles: {
        display_name: profile.display_name || "You",
        avatar_url: profile.avatar_url,
        is_student_verified: profile.is_student_verified,
      },
    });
    scrollToBottom(true);

    const { data, error } = await insertChatMessage({
      loopId,
      userId: session.user.id,
      content: textToSend,
    });

    if (error) {
      logger.error("Send message error:", error);
      if (isChatClosedError(error.message)) {
        // Ride was cancelled/ended (or membership revoked) under us:
        // refresh the loop row so the read-only banner takes over, and
        // never show the raw RLS policy text.
        const { data: fresh } = await supabase
          .from("loops")
          .select("status, expires_at, departure_time")
          .eq("id", loopId)
          .maybeSingle();
        const prev = selectedLoopRef.current;
        if (fresh && prev && prev.id === loopId) {
          setSelectedLoopRef.current({ ...prev, ...fresh } as Loop);
          toast.error(chatReadOnlyMessage({ ...prev, ...fresh } as Loop) || "This chat is read-only now.");
        } else {
          toast.error("This chat is read-only now — the ride may have ended or you may no longer be a member.");
        }
      } else {
        // DB-side fair-use caps (rate limits) send user-friendly message
        // text; surface it instead of the generic failure toast.
        toast.error(error.message || "Message failed to send");
      }
      revertOptimisticMessage(tempId);
      if (currentLoopIdRef.current === loopId) {
        setNewMessage(textToSend);
      } else {
        // Failed after a switch: stash the draft on its own ride,
        // never into the composer now on screen.
        draftsRef.current.set(loopId, textToSend);
      }
      return;
    }
    if (!data) {
      // Neither row nor error: never leave a forever-temp row with
      // the draft lost.
      toast.error("Message failed to send");
      revertOptimisticMessage(tempId);
      if (currentLoopIdRef.current === loopId) {
        setNewMessage(textToSend);
      } else {
        draftsRef.current.set(loopId, textToSend);
      }
      return;
    }
    if (data) {
      settleOptimisticMessage(
        tempId,
        {
          ...(data as unknown as Partial<Message>),
          loop_id: data.loop_id || loopId,
          user_id: data.user_id || session.user.id,
          created_at: data.created_at || new Date().toISOString(),
          reactions: (data.reactions && typeof data.reactions === "object" ? data.reactions : {}) as Message["reactions"],
          profiles: {
            display_name: profile.display_name || "You",
            avatar_url: profile.avatar_url,
            is_student_verified: profile.is_student_verified,
          },
        } as Message,
        loopId
      );
      notifyChatPush(loopId);
    }
  };

  const saveEditMessage = async () => {
    if (!editingMsgId || !editingContent.trim()) return;
    if (chatReadOnly) {
      toast.error(chatReadOnly);
      return;
    }
    const { data: updatedRows, error } = await supabase
      .from("messages")
      .update({ content: editingContent.trim(), edited_at: new Date().toISOString() })
      .eq("id", editingMsgId)
      .select("id");

    if (error || !updatedRows || updatedRows.length === 0) {
      // 0 rows = RLS filtered it out (not your message / no longer a
      // member). Never paint the edit as saved when nothing changed.
      toast.error(chatReadOnly || "Failed to edit message — chat may have closed (1 day after departure, or the ride was cancelled).");
    } else {
      const editedAt = new Date().toISOString();
      const editLoopId = selectedLoop?.id;
      const applyEdit = (list: Message[]) =>
        list.map((m) =>
          m.id === editingMsgId
            ? { ...m, content: editingContent.trim(), edited_at: editedAt }
            : m
        );
      setMessages((prev) => {
        if (!editLoopId || (prev.length > 0 && prev[0].loop_id !== editLoopId)) {
          return prev;
        }
        const next = applyEdit(prev);
        persistMessages(editLoopId, next);
        return next;
      });
      setEditingMsgId(null);
      setEditingContent("");
    }
  };

  const deleteMessage = async (messageId: string) => {
    const deleteLoopId =
      messages.find((m) => m.id === messageId)?.loop_id ?? selectedLoop?.id;
    try {
      const { data, error } = await supabase.from("messages").delete().eq("id", messageId).select("id");

      if (error) {
        logger.error("Delete message error:", error);
        toast.error("Failed to delete message");
      } else if (!data || data.length === 0) {
        logger.warn("No message was deleted in database");
        toast.error("Failed to delete message");
      } else {
        if (deleteLoopId) {
          purgeMessage(deleteLoopId, messageId);
        } else {
          setMessages((prev) => removeMessageById(prev, messageId));
        }
        toast.success("Message deleted");
      }
    } catch (err) {
      logger.error("deleteMessage exception:", err);
      toast.error("Failed to delete message");
    }
  };

  const handleShareLocation = async () => {
    if (!selectedLoop) return;
    if (chatReadOnly) {
      toast.error(chatReadOnly);
      return;
    }
    if (!navigator.geolocation) {
      toast.error("Geolocation is not supported by your browser");
      return;
    }
    // Every press is a fresh ask: never let a previous denial (or the
    // banner it raised) block re-asking. If the user fixed the site
    // setting, this call succeeds; if not, it denies again and the
    // banner comes back.
    setLocationDenied(false);
    setIsSharingLocation(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loopId = selectedLoop.id;
        if (currentLoopIdRef.current !== loopId) {
          // Switched rides while GPS was resolving: do not send a
          // location pin into either ride from a stale press.
          setIsSharingLocation(false);
          toast.info("Location share cancelled — you switched rides.");
          return;
        }
        const { latitude, longitude } = pos.coords;
        const mapsUrl = `https://maps.google.com/maps?q=${latitude},${longitude}`;
        const content = `Location shared: ${mapsUrl}`;

        const optimisticId = `loc-${Date.now()}`;
        appendOptimisticMessage({
          id: optimisticId,
          loop_id: loopId,
          user_id: session.user.id,
          content,
          kind: "location_pin",
          payload: { lat: latitude, lng: longitude },
          created_at: new Date().toISOString(),
          profiles: {
            display_name: profile.display_name || "Me",
            avatar_url: profile.avatar_url,
            is_student_verified: profile.is_student_verified,
          },
        });
        if (chatScrollRef.current) {
          chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
        }

        void (async () => {
          const { data: inserted, error } = await insertChatMessage({
            loopId,
            userId: session.user.id,
            content,
            kind: "location_pin",
            payload: { lat: latitude, lng: longitude },
          });

          setIsSharingLocation(false);
          if (error || !inserted) {
            toast.error(
              error && isChatClosedError(error.message)
                ? "This chat is read-only now — location can't be shared."
                : "Failed to share location"
            );
            revertOptimisticMessage(optimisticId);
            return;
          }
          settleOptimisticMessage(
            optimisticId,
            {
              ...(inserted as unknown as Partial<Message>),
              loop_id: inserted.loop_id || loopId,
              user_id: inserted.user_id || session.user.id,
              created_at: inserted.created_at || new Date().toISOString(),
              profiles: {
                display_name: profile.display_name || "Me",
                avatar_url: profile.avatar_url,
                is_student_verified: profile.is_student_verified,
              },
            } as Message,
            loopId
          );
          notifyChatPush(loopId);
        })();
      },
      (err) => {
        setIsSharingLocation(false);
        if (isGeolocationPermissionDenied(err)) {
          // Not a raw "User denied Geolocation" toast: the banner
          // explains the browser blocked it, how to allow it in site
          // settings, and offers Retry (which calls this again).
          setLocationDenied(true);
        } else {
          toast.error(
            "Couldn't get your location. Check GPS is on and try again."
          );
        }
      },
      { timeout: 10000, enableHighAccuracy: true, maximumAge: 0 }
    );
  };

  const handleShare = async () => {
    if (!selectedLoop) return;
    const timeDisplay = formatDepartureFull(selectedLoop.departure_time);
    // Invite link to this exact ride (was the bare homepage, which dumped
    // recipients on the feed to hunt for the ride themselves).
    const text = `Join my ride on LOOP!\n${selectedLoop.start_point} -> ${selectedLoop.destination}\nDeparture: ${timeDisplay}`;
    const result = await shareRideInvite({ rideId: selectedLoop.id, text });
    if (result === "copied") toast.success("Ride link copied — signed-in eligible Loop members who open it land on this ride.");
    else if (result === "failed") toast.error("Couldn't copy the ride link. Please try again.");
  };

  const handleOpenReturnLoop = (returnLoopId: string) => {
    const found = activeLoops.find((l) => l.id === returnLoopId);
    if (found) {
      setSelectedLoop(found);
    } else {
      supabase
        .from("loops")
        .select("*")
        .eq("id", returnLoopId)
        .single()
        .then(async ({ data }) => {
          if (!data) return;
          const [enriched] = await enrichLoopsWithDisplay([data]);
          setSelectedLoop(enriched as unknown as Loop);
        });
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setNewMessage(e.target.value);
  };

  return {
    messages,
    chatReadOnly,
    newMessage,
    editingMsgId,
    setEditingMsgId,
    editingContent,
    setEditingContent,
    actionMenuMsg,
    setActionMenuMsg,
    holdingMsgId,
    didTriggerHoldRef,
    startHold,
    moveHold,
    endHold,
    members,
    selectedUser,
    setSelectedUser,
    avatarErrors,
    hasMoreMessages,
    isLoadingMore,
    isSharingLocation,
    locationDenied,
    dismissLocationDenied: () => setLocationDenied(false),
    searchQuery,
    setSearchQuery,
    matchingMsgIds,
    messagesEndRef,
    chatScrollRef,
    loadMoreMessages,
    sendMessage,
    saveEditMessage,
    deleteMessage,
    handleOpenReturnLoop,
    handleInputChange,
    startEditMessage,
    handleShareLocation,
    handleShare,
  };
}

export type ChatRoom = ReturnType<typeof useChatRoom>;
