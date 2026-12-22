"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { logger } from "@/lib/logger";
import type { Session } from "@supabase/supabase-js";
import type { View, Loop, Profile } from "@/lib/types";
import { preloadAvatars } from "@/lib/imageOptimization";
import { registerServiceWorker, sendLocalNotification } from "@/lib/notifications";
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
import { createCoalescedRefetch } from "@/lib/coalescedRefetch";

/**
 * Directory safety-net poll cadence. Realtime already delivers ride /
 * membership / message changes live, so this only reconciles drift:
 * each tick is ~6 queries (feed + 2 enrichment RPCs, 2 membership
 * queries, unread RPC), and the old 45s cadence cost 8 queries/min for
 * every idle user. 2min + jitter, paused while hidden, cuts that to
 * ~2.7/min; returning to the tab still force-refreshes immediately
 * via the visibility handler in the effect below.
 */
export const DIRECTORY_POLL_MS = 120_000;

type LoopRow = Database["public"]["Tables"]["loops"]["Row"];
type MessageRow = Database["public"]["Tables"]["messages"]["Row"];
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
  setSelectedLoopState: React.Dispatch<React.SetStateAction<Loop | null>>;
  setChatSource: (s: "ride-details" | "chat-list") => void;
  setUnreadLoopIds: React.Dispatch<React.SetStateAction<string[]>>;
  /** Adopts the server-side unread set (get_unread_loop_ids RPC) into context. */
  reconcileUnread: () => Promise<void>;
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
  setSelectedLoopState,
  setChatSource,
  setUnreadLoopIds,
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

  const selectedLoopRef = useRef(selectedLoop);
  useEffect(() => {
    selectedLoopRef.current = selectedLoop;
  }, [selectedLoop]);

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
  // rides cached before the block and realtime inserts. Joined rides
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
  // Latest formatter for the realtime flush, without making the
  // subscription effect re-run when its identity changes.
  const formatLoopRowsRef = useRef(formatLoopRows);
  useEffect(() => {
    formatLoopRowsRef.current = formatLoopRows;
  }, [formatLoopRows]);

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
  // Cancelled/ended rides stay in My Rides, not Chats.
  const joinedIdsKey = userJoinedLoops.join(",");
  useEffect(() => {
    const ids = joinedIdsKey ? joinedIdsKey.split(",") : [];
    if (ids.length === 0) {
      setJoinedLoopsData([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from("loops")
        .select(LOOP_SELECT_COLUMNS)
        .in("id", ids)
        .in("status", ["open", "started", "active", "in_progress"])
        .gte("expires_at", sevenDaysAgo)
        .order("departure_time", { ascending: true })
        .order("id", { ascending: true });
      if (cancelled || error || !data) return;
      const enriched = await enrichLoopsWithDisplay(data as unknown as LoopQueryResult[]);
      if (cancelled) return;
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
    })();
    return () => {
      cancelled = true;
    };
  }, [joinedIdsKey]);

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

  // Initial data load + Realtime subscriptions
  useEffect(() => {
    registerServiceWorker();
    fetchProfile();
    Promise.all([fetchLoops(), fetchUserMemberships()]).then(() => {
      // Adopt the server-side unread set once memberships are known.
      reconcileUnread();
    });

    let channel: ReturnType<typeof supabase.channel> | null = null;
    let hideTimer: NodeJS.Timeout | null = null;

    // Realtime INSERT herd control: a new ride used to make EVERY
    // online client immediately run select-by-id + 2 enrichment RPCs
    // (3 queries x all users, same instant). The INSERT payload
    // already carries the full RLS-filtered row, so no select is
    // needed; only creator display + member count need the RPCs.
    // Pending rows are collected and enriched in ONE batched,
    // jitter-delayed flush per burst (2 RPCs total, however many
    // rides landed). Hidden tabs drop the flush — the
    // visibilitychange refresh below covers them on return.
    const pendingInserts = new Map<string, LoopQueryResult>();
    const flushPendingInserts = async () => {
      const rows = Array.from(pendingInserts.values());
      pendingInserts.clear();
      // A visibility/poll refresh may have beaten the flush; rows
      // already on screen with creator display need no enrichment.
      const fresh = rows.filter((row) => {
        if (
          row.status &&
          !["open", "started", "active", "in_progress"].includes(row.status)
        ) {
          return false;
        }
        const existing = activeLoopsRef.current.find((l) => l.id === row.id);
        return !existing?.creator;
      });
      if (fresh.length === 0) return;
      // formatLoopRows re-applies blocked/female-only/expiry filters
      // and batches both enrichment RPCs across the whole burst.
      const formatted = await formatLoopRowsRef.current(fresh);
      if (formatted.length === 0) return;
      setActiveLoops((prev) => {
        const byId = new Map(prev.map((l) => [l.id, l]));
        for (const loop of formatted) byId.set(loop.id, loop);
        return Array.from(byId.values()).sort(
          (a, b) =>
            new Date(a.departure_time || "").getTime() -
            new Date(b.departure_time || "").getTime()
        );
      });
    };
    const insertFlush = createCoalescedRefetch(flushPendingInserts, {
      delayMs: 800,
      jitterMs: 1200,
      maxWaitMs: 4000,
      // Dropped while hidden: forget the queued rows too, or a ride
      // cancelled while the channel was torn down could resurrect
      // on a later flush. The visibility refresh re-fetches truth.
      onHiddenDrop: () => pendingInserts.clear(),
    });

    const subscribeChannel = () => {
      if (channel) return;
      channel = supabase
        .channel("global-app-realtime")
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "loops" },
          async (payload) => {
            const newLoopId = payload.new?.id;
            if (!newLoopId) return;

            if (payload.new.creator_id === session.user.id) {
              setUserLoops((prev) => Array.from(new Set([...prev, newLoopId])));
            }

            if (
              payload.new.creator_id &&
              payload.new.creator_id !== session.user.id &&
              blockedIdsRef.current.has(payload.new.creator_id)
            ) {
              return;
            }

            const userGender = profileRef.current.gender;
            if (
              payload.new.is_female_only &&
              userGender !== "female" &&
              payload.new.creator_id !== session.user.id
            ) {
              return;
            }

            // Queue the payload row for the batched enrichment flush
            // (see pendingInserts above) instead of querying now.
            // A row missing its departure time cannot be rendered or
            // sorted; the next poll/visibility refresh picks it up.
            if (!payload.new.departure_time) return;
            // Keep only the feed columns, same as a feed select —
            // never spread the raw payload row into state/cache.
            const row = payload.new as LoopRow;
            pendingInserts.set(newLoopId, {
              id: row.id,
              creator_id: row.creator_id,
              destination: row.destination,
              start_point: row.start_point,
              departure_time: row.departure_time,
              participants_limit: row.participants_limit,
              is_female_only: row.is_female_only,
              purpose: row.purpose,
              expires_at: row.expires_at,
              created_at: row.created_at,
              status: row.status,
              total_fare: row.total_fare,
              is_driver_offering: row.is_driver_offering,
              vehicle_type: row.vehicle_type,
            } as LoopQueryResult);
            insertFlush.schedule();
          }
        )
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "loops" },
          (payload) => {
            const updated = payload.new as Partial<LoopRow>;
            if (!updated?.id) return;

            const inactiveStatuses = ["cancelled", "completed", "ended", "expired"];
            // A ride still waiting for its enrichment flush must not
            // resurrect after being cancelled/edited in the window.
            if (pendingInserts.has(updated.id)) {
              if (updated.status && inactiveStatuses.includes(updated.status)) {
                pendingInserts.delete(updated.id);
              } else {
                pendingInserts.set(updated.id, {
                  ...pendingInserts.get(updated.id)!,
                  ...updated,
                } as LoopQueryResult);
              }
            }
            if (updated.status && inactiveStatuses.includes(updated.status)) {
              setActiveLoops((prev) => prev.filter((l) => l.id !== updated.id));
              setSelectedLoopState((prev) => {
                if (!prev) return null;
                if (prev.id === updated.id) {
                  return { ...prev, ...updated, creator_id: updated.creator_id || prev.creator_id } as Loop;
                }
                return prev;
              });
            } else {
              setActiveLoops((prev) =>
                prev.map((l) =>
                  l.id === updated.id
                    ? ({ ...l, ...updated, creator_id: updated.creator_id || l.creator_id, creator: l.creator, member_count: l.member_count } as Loop)
                    : l
                )
              );
              setSelectedLoopState((prev) => {
                if (prev && prev.id === updated.id) {
                  return { ...prev, ...updated, creator_id: updated.creator_id || prev.creator_id, creator: prev.creator, member_count: prev.member_count } as Loop;
                }
                return prev;
              });
            }
          }
        )
        .on(
          "postgres_changes",
          { event: "DELETE", schema: "public", table: "loops" },
          (payload) => {
            const deletedId = payload.old?.id;
            if (!deletedId) return;
            pendingInserts.delete(deletedId);
            setActiveLoops((prev) => prev.filter((l) => l.id !== deletedId));
            setUserLoops((prev) => prev.filter((id) => id !== deletedId));
            setUserJoinedLoops((prev) => prev.filter((id) => id !== deletedId));
            setSelectedLoopState((prev) => (prev?.id === deletedId ? null : prev));
          }
        )
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "loop_members" },
          (payload) => {
            const newMember = payload.new as { loop_id?: string; user_id?: string };
            if (!newMember?.loop_id) return;

            if (newMember.user_id === session.user.id) {
              // Own join/create: local state + refetch own the count.
              // Incrementing here as well double-counted it.
              setUserJoinedLoops((prev) =>
                Array.from(new Set([...prev, newMember.loop_id!]))
              );
              return;
            }

            setActiveLoops((prev) =>
              prev.map((l) =>
                l.id === newMember.loop_id
                  ? { ...l, member_count: (l.member_count || 0) + 1 }
                  : l
              )
            );
            setSelectedLoopState((prev) => {
              if (prev && prev.id === newMember.loop_id) {
                return { ...prev, member_count: (prev.member_count || 0) + 1 };
              }
              return prev;
            });

          }
        )
        .on(
          "postgres_changes",
          { event: "DELETE", schema: "public", table: "loop_members" },
          (payload) => {
            const oldMember = payload.old as { loop_id?: string; user_id?: string };
            if (!oldMember?.loop_id) return;

            if (oldMember.user_id === session.user.id) {
              // Own leave (or being removed): membership state updates
              // here; the count is corrected by refetch, not decremented
              // twice.
              setUserJoinedLoops((prev) => prev.filter((id) => id !== oldMember.loop_id));
              return;
            }

            setActiveLoops((prev) =>
              prev.map((l) =>
                l.id === oldMember.loop_id
                  ? { ...l, member_count: Math.max(0, (l.member_count || 1) - 1) }
                  : l
              )
            );
            setSelectedLoopState((prev) => {
              if (prev && prev.id === oldMember.loop_id) {
                return { ...prev, member_count: Math.max(0, (prev.member_count || 1) - 1) };
              }
              return prev;
            });

          }
        )
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "messages" },
          async (payload) => {
            const newMsg = payload.new as MessageRow;
            if (!newMsg || !newMsg.loop_id || newMsg.user_id === session.user.id) return;

            const loopId = newMsg.loop_id;
            const isUserInLoop =
              userJoinedLoopsRef.current.includes(loopId) ||
              userLoopsRef.current.includes(loopId);

            if (!isUserInLoop) return;

            const isCurrentlyInThisChat =
              viewRef.current === "chat" && selectedLoopRef.current?.id === loopId;

            if (!isCurrentlyInThisChat) {
              setUnreadLoopIds((prev) => Array.from(new Set([...prev, loopId])));

              // Lock-screen safe: no message content and no sender name in
              // the local notification — anyone holding the phone could
              // read them. Generic text only; details live in the app.
              sendLocalNotification(
                "New message in your ride chat",
                {
                  body: "Open LOOP to read it.",
                  tag: `loop-msg-${loopId}`,
                },
                session.user.id
              );
            }
          }
        )
        .subscribe();
    };

    subscribeChannel();

    const handleVisibilityChange = () => {
      if (document.hidden) {
        hideTimer = setTimeout(() => {
          if (channel) {
            supabase.removeChannel(channel);
            channel = null;
          }
        }, 30000);
      } else {
        if (hideTimer) {
          clearTimeout(hideTimer);
          hideTimer = null;
        }
        subscribeChannel();
        fetchLoops(true);
        fetchUserMemberships(true);
        reconcileUnread();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    // refreshOnVisible stays false: handleVisibilityChange above
    // already force-refreshes (and resubscribes realtime) on return,
    // so the poller only needs to pause while hidden and resume its
    // jittered cadence afterwards.
    const stopPolling = startVisibilityPolling(
      () => {
        fetchLoops();
        fetchUserMemberships();
        reconcileUnread();
      },
      { intervalMs: DIRECTORY_POLL_MS, refreshOnVisible: false }
    );

    return () => {
      if (channel) supabase.removeChannel(channel);
      if (hideTimer) clearTimeout(hideTimer);
      insertFlush.cancel();
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    session.user.id,
    profileRef,
    fetchProfile,
    fetchLoops,
    fetchUserMemberships,
    setSelectedLoopState,
    setUnreadLoopIds,
    setUserLoops,
    setUserJoinedLoops,
    userJoinedLoopsRef,
    userLoopsRef,
  ]);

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
