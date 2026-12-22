"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import type { Session } from "@supabase/supabase-js";
import type { View, Loop, Profile } from "@/lib/types";
import { preloadAvatars } from "@/lib/imageOptimization";
import { registerServiceWorker } from "@/lib/notifications";
import { readOwnedCacheWithMeta, writeOwnedCache } from "@/lib/storage";
import type { Database } from "@/lib/database.types";
import { useLoopMemberships } from "./useLoopMemberships";
import { enrichLoopsWithDisplay } from "@/lib/loopDisplay";
import { fetchMyBlockedIds } from "@/lib/trust";
import {
  LOOP_FEED_PAGE_SIZE,
  LOOP_SELECT_COLUMNS,
  LOOP_SEARCH_LIMIT,
  VEHICLE_TYPE_VARIANTS,
  departureDateBounds,
  expandSearchTerms,
  feedHasMore,
  filterCachedLoops,
  hasActiveLoopFilters,
  mergeChatLoops,
  mergeLoopPages,
  sanitizeSearchTerm,
  type LoopFeedFilters,
  type SearchLoopsResult,
} from "@/lib/loopFeed";
import { isProfileCompleteForRide } from "@/lib/profileCompleteness";
import { startVisibilityPolling } from "@/lib/polling";

/**
 * Chat-only realtime (2026-12-22, ₹0 free plan): this hook used to
 * hold the `global-app-realtime` channel for every signed-in view —
 * one Supabase socket per online student, against the free plan's
 * 200-connection / 100-msg-per-sec walls. The socket now exists only
 * inside an open chat room (useChatRoom); everything here polls,
 * visibility-aware and jittered, paused while hidden, refreshed
 * instantly on return-to-tab / window focus / own actions.
 *
 * Tiered so the fast cadence only pays for what the student is
 * looking at:
 *  - Feed on Home: 25s + 0–5s jitter. Another student's new ride
 *    appears within 30s worst case, ~14s average. Each tick is the
 *    feed select + member-count RPC (+ display-profile RPC roughly
 *    every third tick; 60s cache) ≈ 2.4 queries.
 *  - Feed off Home (chat list / details / profile / …): 2min + 30s
 *    jitter — those screens poll their own data faster, and
 *    entering Home refreshes the feed immediately if it is stale.
 *    In an open chat room the feed does not poll at all.
 *  - Unread badge: one RPC every 25s + 0–5s jitter, so a message in
 *    another ride badges (and locally alerts) within 30s; push is
 *    the instant path.
 *  - Memberships: 2min + 30s jitter. Own join/leave/create update
 *    local state and force-refetch immediately; this tier only
 *    reconciles other-device changes and host removals.
 */
export const DIRECTORY_POLL_MS = 25_000;
export const DIRECTORY_POLL_JITTER_MS = 5_000;
export const DIRECTORY_SLOW_POLL_MS = 120_000;
export const UNREAD_POLL_MS = 25_000;
export const UNREAD_POLL_JITTER_MS = 5_000;
export const MEMBERSHIPS_POLL_MS = 120_000;

type LoopRow = Database["public"]["Tables"]["loops"]["Row"];
type LoopQueryResult = LoopRow & {
  // Creator display fields + seat count are merged in by
  // enrichLoopsWithDisplay (display-only RPCs, 20261119) — feed queries no
  // longer embed profiles/loop_members, which non-members cannot read.
  creator?: { display_name?: string | null; avatar_url?: string | null } | null;
  member_count?: number;
};

interface UseLoopDirectoryOptions {
  session: Session;
  profile: Profile;
  profileRef: React.MutableRefObject<Profile>;
  fetchProfile: () => Promise<void>;
  view: View;
  setView: (v: View) => void;
  selectedLoop: Loop | null;
  setSelectedLoop: (l: Loop | null) => void;
  setChatSource: (s: "ride-details" | "chat-list") => void;
  /**
   * Adopts the server-side unread set (get_unread_loop_ids RPC) into
   * context. `notifyNew` (poll ticks only) also raises the generic
   * local alert for rides that newly became unread — the polling
   * replacement for the old realtime message handler.
   */
  reconcileUnread: (opts?: { notifyNew?: boolean }) => Promise<void>;
}

export function useLoopDirectory({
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
}: UseLoopDirectoryOptions) {
  // Cold-start cache: owner-checked (private per account), timestamped,
  // and filtered so rides that departed/expired/were cancelled since the
  // snapshot was saved are not presented as live. Until the first
  // successful fetch (lastLoopsFetchAt), HomeView labels this as saved
  // data, not live.
  const [initialCache] = useState(() =>
    readOwnedCacheWithMeta<Loop[]>("loop_active_loops_cache", session.user.id)
  );
  const [activeLoops, setActiveLoops] = useState<Loop[]>(() =>
    filterCachedLoops(initialCache?.value ?? [])
  );
  const loopsCacheSavedAt = initialCache?.savedAt ?? null;

  // Gender guard & pending actions
  const [showGenderSelect, setShowGenderSelect] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ type: "create" | "join"; data?: Loop } | null>(null);

  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const activeLoopsRef = useRef(activeLoops);
  const cacheWritePrimedRef = useRef(false);
  useEffect(() => {
    activeLoopsRef.current = activeLoops;
    // Skip the initial mount write: re-saving the restored snapshot would
    // re-stamp its savedAt to now and disguise how old the data is.
    if (!cacheWritePrimedRef.current) {
      cacheWritePrimedRef.current = true;
      return;
    }
    writeOwnedCache("loop_active_loops_cache", activeLoops, session.user.id);
  }, [activeLoops, session.user.id]);

  // --- Fetch loops (supports advance rides; keeps rides active until 2 hrs after departure) ---
  const lastFetchLoopsTimeRef = useRef<number>(0);
  const isFetchingLoopsRef = useRef<boolean>(false);
  // Pagination: page size 30, "load more" appends. Refresh re-fetches up to
  // the already-loaded count so polling never shrinks a paged-in feed.
  const [hasMoreLoops, setHasMoreLoops] = useState(false);
  const [isLoadingMoreLoops, setIsLoadingMoreLoops] = useState(false);
  const loadedFeedCountRef = useRef(0);
  // Joined rides fetched separately by id so chats don't vanish when a
  // joined ride falls outside the feed page or departs >2h ago.
  const [joinedLoopsData, setJoinedLoopsData] = useState<Loop[]>([]);
  // Stale-data signalling: when the feed last loaded successfully, and
  // whether the most recent attempt failed. HomeView shows a banner when
  // data may be out of date instead of presenting cache as live.
  const [lastLoopsFetchAt, setLastLoopsFetchAt] = useState<number | null>(null);
  const [loopsFetchFailed, setLoopsFetchFailed] = useState(false);
  // People the caller blocked (20261129). The DB already hides their
  // rides from feed/search selects; this list additionally filters
  // rides cached before the block. Joined rides
  // are fetched separately and stay visible in Chats.
  const blockedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    fetchMyBlockedIds(session.user.id).then((ids) => {
      if (cancelled || ids.length === 0) return;
      blockedIdsRef.current = new Set(ids);
      setActiveLoops((prev) =>
        prev.filter((l) => l.creator_id === session.user.id || !blockedIdsRef.current.has(l.creator_id))
      );
    });
    return () => {
      cancelled = true;
    };
  }, [session.user.id]);

  const formatLoopRows = useCallback(
    async (rows: LoopQueryResult[]): Promise<Loop[]> => {
      const nowDate = new Date();
      const userGender = profileRef.current.gender;
      const visible = rows.filter((l) => {
        const depTime = new Date(l.departure_time || "");
        if (nowDate.getTime() - depTime.getTime() > 2 * 60 * 60 * 1000) return false;
        if (l.expires_at && new Date(l.expires_at) < nowDate) return false;
        if (l.creator_id === session.user.id) return true;
        if (l.creator_id && blockedIdsRef.current.has(l.creator_id)) return false;
        if (l.is_female_only && userGender !== "female") return false;
        return true;
      });
      const enriched = await enrichLoopsWithDisplay(visible);
      return enriched.map(
        (l) =>
          ({
            ...l,
            creator: l.creator
              ? { display_name: l.creator.display_name, avatar_url: l.creator.avatar_url }
              : l.creator,
            creator_id: l.creator_id || "",
            departure_time: l.departure_time || "",
            created_at: l.created_at || "",
            is_female_only: Boolean(l.is_female_only),
            member_count: l.member_count || 0,
          } as Loop)
      );
    },
    [session.user.id, profileRef]
  );
  const fetchLoopsPage = useCallback(
    async (offset: number, limit: number): Promise<{ loops: Loop[]; returned: number } | null> => {
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from("loops")
        .select(LOOP_SELECT_COLUMNS)
        .in("status", ["open", "started", "active", "in_progress"])
        .gte("departure_time", twoHoursAgo)
        // Secondary order by id: equal departure times must not skip or
        // duplicate rows across pages.
        .order("departure_time", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + limit - 1);
      if (error || !data) return null;
      return { loops: await formatLoopRows(data as unknown as LoopQueryResult[]), returned: data.length };
    },
    [formatLoopRows]
  );

  const fetchLoops = useCallback(
    async (force = false) => {
      const now = Date.now();
      if (!force && now - lastFetchLoopsTimeRef.current < 15000 && activeLoopsRef.current.length > 0) {
        return;
      }
      if (isFetchingLoopsRef.current) return;
      isFetchingLoopsRef.current = true;
      lastFetchLoopsTimeRef.current = now;

      try {
        // Refresh at least one page, or everything already paged in —
        // capped so a long paging session cannot turn every poll into an
        // unbounded fetch. Anything beyond the cap reloads via Load More.
        const limit = Math.min(
          Math.max(LOOP_FEED_PAGE_SIZE, loadedFeedCountRef.current),
          LOOP_FEED_PAGE_SIZE * 10
        );
        const page = await fetchLoopsPage(0, limit);
        if (!page) {
          setLoopsFetchFailed(true);
        }
        if (page) {
          setLastLoopsFetchAt(Date.now());
          setLoopsFetchFailed(false);
          loadedFeedCountRef.current = page.returned;
          setHasMoreLoops(feedHasMore(page.returned, limit));
          setActiveLoops(page.loops);
          writeOwnedCache("loop_active_loops_cache", page.loops, session.user.id);
          const creatorAvatars = page.loops
            .map((l) => l.creator?.avatar_url)
            .filter((url): url is string => Boolean(url));
          if (creatorAvatars.length > 0) {
            preloadAvatars(creatorAvatars);
          }
        }
      } catch (err) {
        setLoopsFetchFailed(true);
        logger.warn("Error fetching loops:", err);
      } finally {
        isFetchingLoopsRef.current = false;
      }
    },
    [session.user.id, fetchLoopsPage]
  );

  const loadMoreLoops = useCallback(async () => {
    if (isFetchingLoopsRef.current || !hasMoreLoops) return;
    isFetchingLoopsRef.current = true;
    setIsLoadingMoreLoops(true);
    try {
      const page = await fetchLoopsPage(loadedFeedCountRef.current, LOOP_FEED_PAGE_SIZE);
      if (!page) {
        setLoopsFetchFailed(true);
      }
      if (page) {
        setLastLoopsFetchAt(Date.now());
        setLoopsFetchFailed(false);
        loadedFeedCountRef.current += page.returned;
        setHasMoreLoops(feedHasMore(page.returned));
        setActiveLoops((prev) => mergeLoopPages(prev, page.loops));
      }
    } catch (err) {
      logger.warn("Error loading more loops:", err);
    } finally {
      isFetchingLoopsRef.current = false;
      setIsLoadingMoreLoops(false);
    }
  }, [fetchLoopsPage, hasMoreLoops]);

  /**
   * Server-side search across live rides the caller can see, not just the
   * loaded feed page. Matches destination / pickup / purpose / vehicle
   * type (host name/tag are local-only, matched against the loaded feed
   * in HomeView). Campus aliases are expanded (bza -> Vijayawada Railway
   * Station, pnbs -> Vijayawada Bus Stand, ...) and the term is stripped
   * of PostgREST filter syntax, LIKE wildcards, `*` and quotes so it can
   * only ever be a plain substring match.
   *
   * Returns a status so the UI never claims completeness it does not
   * have: "error" (search failed — distinct from no matches),
   * "truncated" (the 50-row limit was hit; more matches may exist), or
   * "ok".
   */
  const searchLoops = useCallback(
    async (query: string, filters?: LoopFeedFilters): Promise<SearchLoopsResult> => {
      const term = sanitizeSearchTerm(query);
      const filtersActive = Boolean(filters && hasActiveLoopFilters(filters));
      // A bare filter (no query) still searches server-side: filtering
      // only the loaded feed page made "tomorrow" falsely look empty
      // while matching rides sat on later pages (FRESH4 major 9).
      if (term.length < 2 && !filtersActive) return { loops: [], status: "ok" };
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      let request = supabase
        .from("loops")
        .select(LOOP_SELECT_COLUMNS)
        .in("status", ["open", "started", "active", "in_progress"])
        .gte("departure_time", twoHoursAgo);
      if (term.length >= 2) {
        const fields = ["destination", "start_point", "purpose", "vehicle_type"];
        const orFilter = expandSearchTerms(term)
          .flatMap((t) => fields.map((f) => `${f}.ilike.%${t}%`))
          .join(",");
        request = request.or(orFilter);
      }
      if (filters?.vehicle) {
        // Stored spellings vary (car/cab/taxi…); match them all,
        // case-insensitively, in the query itself.
        const vehicleOr = VEHICLE_TYPE_VARIANTS[filters.vehicle]
          .map((v) => `vehicle_type.ilike.${v}`)
          .join(",");
        request = request.or(vehicleOr);
      }
      if (filters?.femaleOnly) {
        request = request.eq("is_female_only", true);
      }
      const bounds = departureDateBounds(filters?.date);
      if (bounds) {
        request = request
          .gte("departure_time", bounds.startIso)
          .lt("departure_time", bounds.endIso);
      }
      const { data, error } = await request
        .order("departure_time", { ascending: true })
        .order("id", { ascending: true })
        .limit(LOOP_SEARCH_LIMIT);
      if (error || !data) {
        if (error) logger.warn("Error searching loops:", error);
        return { loops: [], status: "error" };
      }
      return {
        loops: await formatLoopRows(data as unknown as LoopQueryResult[]),
        status: data.length >= LOOP_SEARCH_LIMIT ? "truncated" : "ok",
      };
    },
    [formatLoopRows]
  );

  // Sub-hook: Memberships & Actions (join, leave, delete, cache)
  const {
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
  } = useLoopMemberships({
    session,
    profile,
    setView,
    selectedLoop,
    setSelectedLoop,
    setActiveLoops,
    setChatSource,
    setShowGenderSelect,
    setPendingAction,
    fetchLoops,
  });

  // Fetch joined rides by id (active statuses only, last 7 days) so the
  // chat list does not depend on the home feed's page/departure window.
  // Cancelled/ended rides stay in My Rides, not Chats. Refreshed on
  // membership change, on the slow feed poll, and on entering Chats
  // (throttled): without that, a ride cancelled/edited by the host
  // would linger in the chat list with its stale status forever —
  // the old global channel masked this for feed-page rides only.
  const joinedIdsKey = userJoinedLoops.join(",");
  const lastJoinedFetchAtRef = useRef(0);
  const fetchJoinedLoops = useCallback(
    async (force = false) => {
      const ids = joinedIdsKey ? joinedIdsKey.split(",") : [];
      if (ids.length === 0) {
        setJoinedLoopsData([]);
        return;
      }
      const now = Date.now();
      if (!force && now - lastJoinedFetchAtRef.current < 30_000) return;
      lastJoinedFetchAtRef.current = now;
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from("loops")
        .select(LOOP_SELECT_COLUMNS)
        .in("id", ids)
        .in("status", ["open", "started", "active", "in_progress"])
        .gte("expires_at", sevenDaysAgo)
        .order("departure_time", { ascending: true })
        .order("id", { ascending: true });
      if (error || !data) return;
      const enriched = await enrichLoopsWithDisplay(data as unknown as LoopQueryResult[]);
      const formatted = enriched.map(
        (l) =>
          ({
            ...l,
            creator: l.creator
              ? { display_name: l.creator.display_name, avatar_url: l.creator.avatar_url }
              : l.creator,
            creator_id: l.creator_id || "",
            departure_time: l.departure_time || "",
            created_at: l.created_at || "",
            is_female_only: Boolean(l.is_female_only),
            member_count: l.member_count || 0,
          } as Loop)
      );
      setJoinedLoopsData(formatted);
    },
    [joinedIdsKey]
  );
  const fetchJoinedLoopsRef = useRef(fetchJoinedLoops);
  useEffect(() => {
    fetchJoinedLoopsRef.current = fetchJoinedLoops;
  }, [fetchJoinedLoops]);
  useEffect(() => {
    void fetchJoinedLoops(true);
  }, [fetchJoinedLoops]);

  const chatLoops = mergeChatLoops(activeLoops, joinedLoopsData, userJoinedLoops);

  const registerCreatedLoop = useCallback(
    (newLoop: Loop, opts?: { joined?: boolean }) => {
      setActiveLoops((prev) => {
        const next = prev.some((l) => l.id === newLoop.id)
          ? prev.map((l) => (l.id === newLoop.id ? newLoop : l))
          : [newLoop, ...prev];
        const sorted = [...next].sort(
          (a, b) => new Date(a.departure_time).getTime() - new Date(b.departure_time).getTime()
        );
        activeLoopsRef.current = sorted;
        writeOwnedCache("loop_active_loops_cache", sorted, session.user.id);
        return sorted;
      });
      setUserLoops((prev) => {
        const next = Array.from(new Set([...prev, newLoop.id]));
        userLoopsRef.current = next;
        if (typeof window !== "undefined" && session?.user?.id) {
          try {
            localStorage.setItem(`loop_created_loops_${session.user.id}`, JSON.stringify(next));
          } catch (err) { logger.error("src/lib/hooks/useLoopDirectory.ts: swallowed non-fatal error", err); }
        }
        return next;
      });
      if (opts?.joined !== false) setUserJoinedLoops((prev) => {
        const next = Array.from(new Set([...prev, newLoop.id]));
        userJoinedLoopsRef.current = next;
        if (typeof window !== "undefined" && session?.user?.id) {
          try {
            localStorage.setItem(`loop_joined_loops_${session.user.id}`, JSON.stringify(next));
          } catch (err) { logger.error("src/lib/hooks/useLoopDirectory.ts: swallowed non-fatal error", err); }
        }
        return next;
      });
      setSelectedLoop(newLoop);
    },
    [session.user.id, setSelectedLoop, setUserLoops, setUserJoinedLoops]
  );

  // Resume joining after profile completion modal. Faculty/allowlisted
  // accounts complete with a display name alone (no reg-no/gender).
  useEffect(() => {
    if (!pendingAction || showGenderSelect) return;
    if (!isProfileCompleteForRide(profile, session.user.email)) return;
    if (pendingAction.type === "join") {
      if (pendingAction.data) {
        joinLoop(pendingAction.data);
      }
      setPendingAction(null);
    } else if (pendingAction.type === "create") {
      setView("create");
      setPendingAction(null);
    }
  }, [profile, session.user.email, showGenderSelect, pendingAction, joinLoop, setView]);

  // Initial data load + polling (chat-only realtime: no channel is
  // opened here, on any view — see the cadence constants above).
  useEffect(() => {
    registerServiceWorker();
    fetchProfile();
    Promise.all([fetchLoops(), fetchUserMemberships()]).then(() => {
      // Adopt the server-side unread set once memberships are known.
      reconcileUnread();
    });

    // Return-to-tab force-refreshes everything at once. The pollers
    // below keep refreshOnVisible=false so they only pause/resume
    // their cadence here instead of double-fetching; their focus
    // refresh stays on for the desktop alt-tab case.
    const handleVisibilityChange = () => {
      if (document.hidden) return;
      fetchLoops(true);
      fetchUserMemberships(true);
      reconcileUnread();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    const stopFeedPolling = startVisibilityPolling(
      () => {
        // Fast tier is Home-only; other screens poll their own data.
        if (viewRef.current === "home") fetchLoops();
      },
      {
        intervalMs: DIRECTORY_POLL_MS,
        jitterMs: DIRECTORY_POLL_JITTER_MS,
        refreshOnVisible: false,
      }
    );
    const stopSlowFeedPolling = startVisibilityPolling(
      () => {
        const current = viewRef.current;
        // Home has the fast tier; an open chat room has realtime and
        // needs no feed at all (entering Home refreshes it below).
        if (current !== "home" && current !== "chat") {
          fetchLoops();
          void fetchJoinedLoopsRef.current();
        }
      },
      { intervalMs: DIRECTORY_SLOW_POLL_MS, refreshOnVisible: false }
    );
    const stopUnreadPolling = startVisibilityPolling(
      (reason) => {
        // Poll ticks may raise the generic local alert for a newly
        // unread ride; focus/visibility refreshes must not — the
        // student is already looking at the app (and push already
        // covered the time away).
        reconcileUnread({ notifyNew: reason === "poll" });
      },
      {
        intervalMs: UNREAD_POLL_MS,
        jitterMs: UNREAD_POLL_JITTER_MS,
        refreshOnVisible: false,
      }
    );
    const stopMembershipsPolling = startVisibilityPolling(
      () => {
        fetchUserMemberships();
      },
      { intervalMs: MEMBERSHIPS_POLL_MS, refreshOnVisible: false }
    );

    return () => {
      stopFeedPolling();
      stopSlowFeedPolling();
      stopUnreadPolling();
      stopMembershipsPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [session.user.id, fetchProfile, fetchLoops, fetchUserMemberships, reconcileUnread]);

  // Entering a feed-backed screen refreshes immediately when the
  // last fetch is stale (fetchLoops' own 15s throttle makes tab
  // hopping cheap). This is what makes leaving a chat room — where
  // the feed deliberately does not poll — land on a fresh board
  // instead of waiting out the next poll tick.
  useEffect(() => {
    if (view === "home" || view === "chat-list" || view === "ride-details") {
      fetchLoops();
    }
    if (view === "home" || view === "chat-list") {
      reconcileUnread();
    }
    if (view === "chat-list") {
      void fetchJoinedLoopsRef.current();
    }
  }, [view, fetchLoops, reconcileUnread]);

  return {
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
  };
}
