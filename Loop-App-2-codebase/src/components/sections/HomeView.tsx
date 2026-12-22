"use client";

import React, { useEffect, useState } from "react";
import { useLoop } from "@/lib/LoopContext";
import { getDepartureDateBadge, getLocalTodayStr, getLocalTomorrowStr } from "@/lib/dateFormatter";
import { MapPin, Search, ShieldAlert, X, Repeat } from "lucide-react";
import { VehicleTypeIcon } from "@/components/ui/VehicleIcons";
import { triggerHaptic, haptic } from "@/lib/haptics";
import { HandDrawnArrow, WashiTape, HandDrawnSearch } from "@/components/ui/HandDrawnIcons";
import PullToRefresh from "@/components/ui/PullToRefresh";
import RouteAlertsPanel from "./RouteAlertsPanel";
import { ROUTE_ALERTS_TOGGLE_EVENT } from "./AppHeader";
import TrustBanner from "./TrustBanner";
import type { Loop } from "@/lib/types";
import {
  applyLoopFilters,
  EMPTY_LOOP_FILTERS,
  hasActiveLoopFilters,
  isLoopStillLive,
  loopMatchesSearchQuery,
  mergeSearchResults,
  purposeLabel,
  vehicleLabel,
  type LoopFeedFilters,
  type SearchLoopsStatus,
} from "@/lib/loopFeed";
import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";
import { matchCommonPlace } from "@/lib/places";
import { normalizeRouteText } from "@/lib/reminders";
import { isProfileCompleteForRide } from "@/lib/profileCompleteness";

const POPULAR_CAMPUS_ROUTES = [
  {
    id: "bza-station",
    name: "Vijayawada Railway Station",
    destination: "Vijayawada Railway Station",
    subtitle: "Peak train arrivals & departures",
  },
  {
    id: "airport",
    name: "Vijayawada Airport",
    destination: "Airport",
    subtitle: "Gannavaram flight sync & express autos",
  },
  {
    id: "bus-stand",
    name: "Vijayawada Bus Stand",
    destination: "Vijayawada Bus Stand",
    subtitle: "PNBS RTC & inter-city coaches",
  },
];

interface LoopCardProps {
  loop: Loop;
  isJoined: boolean;
  isHost: boolean;
  isDark: boolean;
  isPaper?: boolean;
  cardBg: string;
  border: string;
  timeFormatted: string;
  index: number;
  onSelect: () => void;
}

const LoopCard = React.memo(function LoopCard({
  loop,
  isJoined,
  isHost,
  isDark,
  isPaper = false,
  cardBg,
  border,
  timeFormatted,
  index,
  onSelect,
}: LoopCardProps) {
  // Honest unknown state: a missing/zero count means the seat-count call
  // failed (a real ride always has at least its host) — never invent
  // "1 of 4". Fullness is only claimed from real numbers.
  const seatsKnown =
    typeof loop.member_count === "number" &&
    loop.member_count > 0 &&
    typeof loop.participants_limit === "number" &&
    loop.participants_limit > 0;
  const currentSeats = seatsKnown ? (loop.member_count as number) : null;
  const maxSeats = seatsKnown ? (loop.participants_limit as number) : null;
  const isFull = seatsKnown && (currentSeats as number) >= (maxSeats as number);
  const dateBadge = getDepartureDateBadge(loop.departure_time);
  const hostName = isHost ? "You" : loop.creator?.display_name?.trim() || null;
  // "return" is a host-only marker (badge below); other purposes are the
  // host's own words and help riders pick a ride.
  const purpose = loop.purpose?.toLowerCase() === "return" && !isHost ? null : purposeLabel(loop.purpose);
  const vehicle = vehicleLabel(loop.vehicle_type);
  const fare = loop.total_fare != null && loop.total_fare > 0 ? `₹${loop.total_fare} total` : null;
  const metaParts = [dateBadge, hostName ? `Host: ${hostName}` : null, purpose, vehicle, fare].filter(Boolean);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Ride from ${loop.start_point || "Campus"} to ${loop.destination}, departs ${dateBadge} ${timeFormatted}${hostName ? `, host ${hostName}` : ""}${purpose ? `, purpose ${purpose}` : ""}${fare ? `, fare ${fare}` : ""}, ${seatsKnown ? `${currentSeats} of ${maxSeats} seats filled` : "seat count unavailable"}`}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      style={{ "--stagger-delay": `${Math.min(index, 8) * 45}ms` } as React.CSSProperties}
      className={`p-3 px-3.5 sm:px-4 min-h-[44px] flex items-center ${cardBg} rounded-[24px] cursor-pointer active:scale-[0.965] relative transition-all duration-150 animate-card-enter focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFC554] focus-visible:ring-offset-2 ${
        isPaper
          ? "border-2 border-[#2A2420] shadow-[2px_2.5px_0px_#2A2420] hover:shadow-[3px_3.5px_0px_#2A2420]"
          : `border ${border} shadow-sm hover:border-[#FFC554]/30`
      }`}
    >
      {/* Washi Tape strip in Paper Theme */}
      {isPaper && (
        <WashiTape
          width={54}
          height={14}
          color={index % 2 === 0 ? "coral" : "yellow"}
          angle={index % 2 === 0 ? -1.6 : 1.8}
          className="absolute -top-2 left-6 z-20"
        />
      )}

      {/* Left Squircle Icon Container */}
      <div className={`w-12 h-12 rounded-[18px] flex items-center justify-center shrink-0 ${
        isPaper
          ? "bg-[#FAF8F5] border border-[#2A2420]/30 shadow-xs"
          : isDark
          ? "bg-white/[0.04] border border-white/10"
          : "bg-black/[0.04] border border-black/10"
      }`}>
        <VehicleTypeIcon
          vehicleType={loop.vehicle_type}
          size={22}
          className={isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"}
          strokeWidth={2}
        />
      </div>

      {/* Route & Info Block */}
      <div className="ml-3 sm:ml-3.5 flex-1 min-w-0 flex flex-col justify-center">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className={`font-bold text-[13px] sm:text-[14px] ${isPaper ? "text-[#2A2420]" : isDark ? "text-white" : "text-zinc-900"} leading-snug break-words`}>
            {loop.start_point || "Campus"}
          </span>
          {isPaper ? (
            <HandDrawnArrow size={14} color="#2A2420" className="shrink-0 mx-0.5" />
          ) : (
            <span className={`font-bold text-xs shrink-0 mx-0.5 ${isDark ? "text-[#FFC554]" : "text-[#881337]"}`}>→</span>
          )}
          <span className={`font-bold text-[13px] sm:text-[14px] ${isPaper ? "text-[#2A2420]" : isDark ? "text-white" : "text-zinc-900"} leading-snug break-words`}>
            {loop.destination}
          </span>
        </div>

        {/* Date / host / purpose / vehicle / fare sub-row */}
        {metaParts.length > 0 && (
          <p className={`text-[10px] sm:text-[11px] font-semibold mt-0.5 leading-snug break-words ${isPaper ? "text-[#57534E]" : isDark ? "text-zinc-400" : "text-stone-600"}`}>
            {metaParts.join(" · ")}
          </p>
        )}

        {/* Badges sub-row */}
        {(isJoined || loop.is_female_only || (loop.purpose === "return" && isHost) || isHost || isFull || (loop.status && loop.status !== "open")) && (
          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
            {/* RETURN BADGE - only visible to the author (host) */}
            {loop.purpose === "return" && isHost && (
              <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0 flex items-center gap-1 ${
                isDark
                  ? "bg-indigo-500/20 text-indigo-300 border border-indigo-500/35"
                  : "bg-indigo-600/10 text-indigo-800 border border-indigo-700/30"
              }`}>
                <Repeat size={8} strokeWidth={2.5} />
                <span>Return</span>
              </span>
            )}

            {isHost && (
              <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0 ${
                isPaper
                  ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420]"
                  : isDark
                  ? "bg-[#FFC554]/15 text-[#FFC554] border border-[#FFC554]/25"
                  : "bg-[#881337]/10 text-[#881337] border border-[#881337]/30"
              }`}>
                Host
              </span>
            )}

            {isJoined && !isHost && (
              <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0 ${
                isPaper
                  ? "bg-[#FAF8F5] text-[#2A2420] border border-[#2A2420]"
                  : isDark
                  ? "bg-[#FFC554]/15 text-[#FFC554] border border-[#FFC554]/25"
                  : "bg-[#881337]/10 text-[#881337] border border-[#881337]/30"
              }`}>
                Joined
              </span>
            )}

            {loop.is_female_only && (
              <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0 ${
                isDark
                  ? "bg-pink-500/15 text-pink-300 border border-pink-500/25"
                  : "bg-pink-500/10 text-pink-800 border border-pink-700/30"
              }`}>
                Female
              </span>
            )}

            {isFull && !isJoined && !isHost && (
              <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0 ${
                isDark
                  ? "bg-amber-500/15 text-amber-300 border border-amber-500/25"
                  : "bg-amber-600/10 text-amber-800 border border-amber-700/30"
              }`}>
                Full · Waitlist
              </span>
            )}

            {loop.status && loop.status !== "open" && (
              <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0 ${
                isPaper
                  ? "bg-[#FAF8F5] text-[#2A2420] border border-[#2A2420]"
                  : isDark
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25"
                  : "bg-emerald-600/10 text-emerald-800 border border-emerald-700/30"
              }`}>
                Started
              </span>
            )}
          </div>
        )}
      </div>

      {/* Subtle Vertical Divider */}
      <div className={`w-px h-8 ${isDark ? "bg-white/10" : "bg-black/10"} shrink-0 mx-2 sm:mx-3`} />

      {/* Time & Seats Block */}
      <div className="shrink-0 flex flex-col items-end justify-center">
        <span className={`font-bold text-[12px] sm:text-[13px] tracking-tight ${isDark ? "text-white" : "text-zinc-900"} whitespace-nowrap`}>
          {timeFormatted}
        </span>
        <div className="flex items-center gap-1 mt-1">
          <span className={`text-[9px] font-mono font-bold ${
            isFull
              ? isDark ? "text-red-300" : "text-red-700"
              : isDark ? "text-zinc-400" : "text-stone-600"
          }`}>
            {seatsKnown ? `${currentSeats}/${maxSeats}` : "? seats"}
          </span>
          <div className="flex items-center gap-0.5" title={seatsKnown ? `${currentSeats} of ${maxSeats} seats filled` : "Seat count unavailable"}>
            {seatsKnown && Array.from({ length: Math.min(maxSeats as number, 6) }).map((_, i) => (
              <span
                key={i}
                className={`w-1.5 h-1.5 rounded-full transition-colors ${
                  i < (currentSeats as number)
                    ? isDark ? "bg-[#FFC554]" : "bg-[#881337]"
                    : isDark ? "bg-white/20" : "bg-black/15"
                }`}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});

export default function HomeView() {
  const {
    activeLoops,
    userJoinedLoops,
    userLoops,
    setSelectedLoop,
    setView,
    formatTime,
    theme,
    profile,
    setShowGenderSelect,
    setPendingAction,
    setCreatePrefill,
    fetchLoops,
    searchLoops,
    lastLoopsFetchAt,
    loopsFetchFailed,
    fetchUserMemberships,
    loadMoreLoops,
    hasMoreLoops,
    isLoadingMoreLoops,
    emergencyContacts,
    setShowEmergencyContactModal,
    session,
    profileLoadFailed,
    fetchProfile,
  } = useLoop();
  const { border, cardBg, mutedText, isDark, isPaper } = theme;

  const [searchQuery, setSearchQuery] = useState("");
  // Home is just two tabs: My Rides (hosted/joined) and All Rides.
  const [homeTab, setHomeTab] = useState<"all" | "my">("all");
  // Route alerts live behind the small bell icon in the header
  // (AppHeader dispatches this event); the panel only takes space
  // on Home while it is open.
  const [showRouteAlerts, setShowRouteAlerts] = useState(false);
  useEffect(() => {
    const toggle = () => setShowRouteAlerts((v) => !v);
    window.addEventListener(ROUTE_ALERTS_TOGGLE_EVENT, toggle);
    return () => window.removeEventListener(ROUTE_ALERTS_TOGGLE_EVENT, toggle);
  }, []);
  const [emergencyDismissed, setEmergencyDismissed] = useState(() => {
    try {
      return typeof window !== "undefined" &&
        localStorage.getItem(`loop_emergency_prompt_dismissed_${session?.user?.id || ""}`) === "1";
    } catch {
      return false;
    }
  });
  const [filters, setFilters] = useState<LoopFeedFilters>(EMPTY_LOOP_FILTERS);
  const filtersActive = hasActiveLoopFilters(filters);
  // Server-side search results (live rides you can see, not just the
  // loaded page), tagged with the query+filters they answer and a status
  // so the UI never claims completeness on error/truncation. Filters run
  // server-side too: filtering only the loaded page made a filtered view
  // falsely read empty (FRESH4 major 9).
  const [serverSearch, setServerSearch] = useState<{
    query: string;
    results: Loop[];
    status: SearchLoopsStatus;
  }>({ query: "", results: [], status: "ok" });
  const trimmedQuery = searchQuery.trim();
  const serverSearchKey = `${trimmedQuery}|${filters.vehicle ?? ""}|${filters.femaleOnly ? "f" : ""}|${filters.date ?? ""}`;
  const serverSearchWanted = trimmedQuery.length >= 2 || filtersActive;
  const isServerSearchCurrent =
    serverSearchWanted && serverSearch.query === serverSearchKey;
  const serverSearchResults = isServerSearchCurrent ? serverSearch.results : [];
  const searchStatus: SearchLoopsStatus | null = isServerSearchCurrent
    ? serverSearch.status
    : null;
  const isSearching =
    serverSearchWanted && Boolean(searchLoops) && serverSearch.query !== serverSearchKey;

  useEffect(() => {
    const q = searchQuery.trim();
    if ((q.length < 2 && !filtersActive) || !searchLoops) return;
    const key = serverSearchKey;
    let cancelled = false;
    // A hung request must not leave the status stuck on "Searching…":
    // after 8s the search for this query is reported as failed (local
    // matches still show) instead of spinning forever.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timeout = setTimeout(() => {
        if (!cancelled) setServerSearch({ query: key, results: [], status: "error" });
      }, 8000);
      (filtersActive ? searchLoops(q, filters) : searchLoops(q))
        .then((res) => {
          if (!cancelled) {
            clearTimeout(timeout);
            setServerSearch({ query: key, results: res.loops, status: res.status });
          }
        })
        .catch(() => {
          if (!cancelled) {
            clearTimeout(timeout);
            setServerSearch({ query: key, results: [], status: "error" });
          }
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (timeout) clearTimeout(timeout);
    };
    // lastLoopsFetchAt: re-run the server search whenever the feed poll
    // lands, so the snapshot cannot drift far from the live feed. Results
    // are also filtered for liveness at render below.
  }, [searchQuery, filters, filtersActive, serverSearchKey, searchLoops, lastLoopsFetchAt]);

  // Empty-state actions (FRESH4 major 9): create-this-ride prefilled
  // from the search, and a private route alert ("notify me") seeded
  // from the query + date filter. Seeded once per query/date so edits
  // in the little form are not overwritten while typing.
  const [alertFrom, setAlertFrom] = useState("VIT-AP Campus");
  const [alertTo, setAlertTo] = useState("");
  const [alertDate, setAlertDate] = useState("");
  const [alertBusy, setAlertBusy] = useState(false);
  const alertSeedRef = React.useRef("");
  useEffect(() => {
    const seed = `${trimmedQuery}|${filters.date ?? ""}`;
    if (alertSeedRef.current === seed) return;
    alertSeedRef.current = seed;
    setAlertFrom("VIT-AP Campus");
    setAlertTo(
      trimmedQuery
        ? matchCommonPlace(trimmedQuery)?.label ?? trimmedQuery
        : ""
    );
    setAlertDate(filters.date ?? getLocalTodayStr());
  }, [trimmedQuery, filters.date]);

  const handleCreateFromSearch = () => {
    const destination =
      alertTo.trim() ||
      (trimmedQuery ? matchCommonPlace(trimmedQuery)?.label ?? trimmedQuery : "");
    setCreatePrefill({
      startPoint: alertFrom.trim() || "VIT-AP Campus",
      destination: destination || undefined,
      travelDate: filters.date ?? (alertDate || undefined),
    });
    handleCreateClick();
  };

  const handleNotifyMe = async () => {
    const fromRaw = alertFrom.trim().replace(/\s+/g, " ");
    const toRaw = alertTo.trim().replace(/\s+/g, " ");
    if (fromRaw.length < 2 || toRaw.length < 2) {
      toast.error("Enter both a starting point and a destination for the alert.");
      return;
    }
    const from = matchCommonPlace(fromRaw)?.label ?? fromRaw;
    const to = matchCommonPlace(toRaw)?.label ?? toRaw;
    if (normalizeRouteText(from) === normalizeRouteText(to)) {
      toast.error("Starting point and destination cannot be the same.");
      return;
    }
    if (!alertDate) {
      toast.error("Pick the date you want to travel.");
      return;
    }
    if (!session?.user?.id || alertBusy) return;
    setAlertBusy(true);
    try {
      const { error } = await supabase.from("route_alerts").insert({
        user_id: session.user.id,
        from_location: from,
        to_location: to,
        travel_date: alertDate,
      });
      if (error) {
        toast.error(
          error.code === "23505"
            ? "You already have an alert for that route and date."
            : "Couldn't save the alert. Please try again."
        );
        return;
      }
      haptic.success();
      toast.success(
        "Route alert set — we'll send a best-effort push if a matching ride is created or edited to match for that date."
      );
    } catch {
      toast.error("Couldn't save the alert. Please try again.");
    } finally {
      setAlertBusy(false);
    }
  };

  // Stale-data indicator: re-check age on a slow tick so a feed that stops
  // refreshing (offline, polls failing) is labelled instead of shown as
  // live. Home polls every 25–30s, so >75s without a successful fetch
  // means at least two missed polls.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(tick);
  }, []);
  const neverFetched = lastLoopsFetchAt == null;
  const isStale =
    Boolean(loopsFetchFailed) ||
    neverFetched ||
    (lastLoopsFetchAt != null && nowMs - lastLoopsFetchAt > 75 * 1000);
  const staleBannerText =
    neverFetched && !loopsFetchFailed
      ? "Showing saved rides — checking for updates…"
      : "Rides may be out of date — pull to refresh.";
  const staleBanner = isStale && activeLoops.length > 0 ? (
    <div
      role="status"
      data-testid="stale-data-banner"
      className={`w-full px-3.5 py-2 rounded-2xl text-[11px] font-bold text-center ${
        isPaper
          ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420]"
          : isDark
          ? "bg-amber-500/15 text-amber-200 border border-amber-500/30"
          : "bg-amber-100 text-amber-900 border border-amber-700/30"
      }`}
    >
      {staleBannerText}
    </div>
  ) : null;

  const handleRefresh = async () => {
    await Promise.all([
      fetchLoops?.(true),
      fetchUserMemberships?.(true),
    ]);
  };

  const handleCreateClick = () => {
    haptic.snap();
    if (profileLoadFailed) {
      toast.error("Couldn't load your profile. Retrying — try Create again in a moment.");
      void fetchProfile?.();
      return;
    }
    if (!isProfileCompleteForRide(profile, session?.user?.email)) {
      setPendingAction({ type: "create" });
      setShowGenderSelect(true);
      return;
    }
    setView("create");
  };

  // Started/active rides stay on Home (they used to vanish: only 'open'
  // was shown even though the feed query fetched them). Rides past expiry
  // or the 2h departure window drop out at render, so a stale cache or
  // search snapshot cannot present them as live.
  const openLoops = activeLoops.filter((l) => isLoopStillLive(l, nowMs));

  const localMatches = openLoops.filter((l) => loopMatchesSearchQuery(l, searchQuery));

  // While searching, union local matches with server results so rides
  // beyond the loaded feed page are found too. The local feed is fresher
  // than the search snapshot, so it wins on id clashes, and server rows
  // that are no longer live are dropped at render.
  const unfilteredFeedLoops =
    searchQuery.trim() || filtersActive
      ? mergeSearchResults(
          localMatches,
          serverSearchResults.filter((l) => isLoopStillLive(l, nowMs))
        )
      : localMatches;
  // Filters apply to the union (local + server results) so a filtered
  // view never shows rides the filter excludes, wherever they came from.
  const feedLoops = applyLoopFilters(unfilteredFeedLoops, filters);

  const myRideIds = new Set([...userJoinedLoops, ...userLoops]);
  const myLiveCount = openLoops.filter((l) => myRideIds.has(l.id)).length;
  // Search/filters run first, then the tab narrows to my rides, so
  // searching inside My Rides only searches my rides.
  const tabLoops =
    homeTab === "my" ? feedLoops.filter((l) => myRideIds.has(l.id)) : feedLoops;

  const isColdLoading = neverFetched && !loopsFetchFailed;
  const searchActive = Boolean(searchQuery.trim());

  const searchStatusLine = searchActive || filtersActive ? (
    <p role="status" data-testid="search-status" className={`text-[11px] font-semibold ${mutedText} px-1`}>
      {searchActive && trimmedQuery.length < 2 && !filtersActive
        ? "Type at least 2 characters to search live rides you can see."
        : isSearching
        ? "Searching live rides you can see…"
        : searchStatus === "error"
        ? "Search failed — showing only rides already loaded. Pull to refresh and try again."
        : !searchLoops
        ? "Showing rides already loaded."
        : searchStatus === "truncated"
        ? "Showing the first 50 matches among live rides you can see — refine your search to see more."
        : "Showing live rides you can see."}
    </p>
  ) : null;

  const searchBar = (
    <div className={`relative w-full min-h-[48px] ${cardBg} rounded-full flex items-center px-3.5 gap-2.5 transition-all ${
      isPaper
        ? "border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420] focus-within:ring-1 focus-within:ring-[#FFC554]"
        : `border ${border} shadow-sm ${
            isDark
              ? "focus-within:border-[#FFC554]/80 focus-within:ring-1 focus-within:ring-[#FFC554]/30"
              : "focus-within:border-[#881337]/80 focus-within:ring-1 focus-within:ring-[#881337]/30"
          }`
    }`}>
      {isPaper ? (
        <HandDrawnSearch size={16} color="#2A2420" className="shrink-0" />
      ) : (
        <Search size={16} className={isDark ? "text-[#FFC554] shrink-0" : "text-[#881337] shrink-0"} />
      )}
      <input
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        aria-label="Search loops"
        placeholder="Search destination, pickup, purpose, or vehicle..."
        className={`flex-1 bg-transparent text-[13px] font-medium outline-none placeholder:text-xs placeholder:font-normal ${
          isDark ? "placeholder:text-zinc-400" : "placeholder:text-zinc-600"
        }`}
      />
      {(searchActive || filtersActive) && (
        <div className="flex items-center gap-1.5 shrink-0">
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
            isPaper
              ? "text-[#2A2420] bg-[#FFC554] border border-[#2A2420]"
              : isDark
              ? "text-[#FFC554] bg-[#FFC554]/10 border border-[#FFC554]/20"
              : "text-[#881337] bg-[#881337]/10 border border-[#881337]/30"
          }`}>
            {/* "shown", not a total: filters/search only cover rides
                already loaded (plus the capped server search), so this
                count must not read as every matching ride. */}
            {tabLoops.length} shown
          </span>
          {searchActive && (
          <button
            onClick={() => {
              triggerHaptic(6);
              setSearchQuery("");
            }}
            aria-label="Clear search"
            className="min-w-[44px] min-h-[44px] -my-2 rounded-full bg-white/10 flex items-center justify-center text-zinc-400 hover:text-white shrink-0 active:scale-90 transition-transform"
          >
            <X size={12} />
          </button>
          )}
        </div>
      )}
    </div>
  );


  const chipClass = (active: boolean) =>
    `shrink-0 min-h-[36px] px-3 rounded-full text-[11px] font-black uppercase tracking-wide active:scale-95 transition-all cursor-pointer ${
      active
        ? isPaper
          ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420]"
          : isDark
          ? "bg-[#FFC554] text-black border border-[#FFC554]"
          : "bg-[#881337] text-white border border-[#881337]"
        : isPaper
        ? "bg-[#FAF8F5] text-[#2A2420] border border-[#2A2420]/40"
        : `${cardBg} border ${border} ${isDark ? "text-zinc-300" : "text-stone-700"}`
    }`;

  const todayStr = getLocalTodayStr();
  const tomorrowStr = getLocalTomorrowStr();
  const filterBar = (
    <div data-testid="home-filters" className="flex items-center gap-1.5 overflow-x-auto pb-0.5 -mx-0.5 px-0.5" role="group" aria-label="Filter rides">
      <button
        type="button"
        aria-pressed={filters.femaleOnly}
        onClick={() => { triggerHaptic(6); setFilters((f) => ({ ...f, femaleOnly: !f.femaleOnly })); }}
        className={chipClass(filters.femaleOnly)}
      >
        Female only
      </button>
      {(
        [
          { value: null, label: "Any date" },
          { value: todayStr, label: "Today" },
          { value: tomorrowStr, label: "Tomorrow" },
        ] as const
      ).map((opt) => (
        <button
          key={opt.label}
          type="button"
          aria-pressed={filters.date === opt.value}
          onClick={() => { triggerHaptic(6); setFilters((f) => ({ ...f, date: opt.value })); }}
          className={chipClass(filters.date === opt.value)}
        >
          {opt.label}
        </button>
      ))}
      <input
        type="date"
        aria-label="Filter by departure date"
        min={todayStr}
        value={filters.date && filters.date !== todayStr && filters.date !== tomorrowStr ? filters.date : ""}
        onChange={(e) => setFilters((f) => ({ ...f, date: e.target.value || null }))}
        className={`shrink-0 min-h-[36px] px-2.5 rounded-full text-[11px] font-bold outline-none ${
          filters.date && filters.date !== todayStr && filters.date !== tomorrowStr
            ? chipClass(true)
            : isPaper
            ? "bg-[#FAF8F5] text-[#2A2420] border border-[#2A2420]/40"
            : `${cardBg} border ${border} ${isDark ? "text-zinc-300 [color-scheme:dark]" : "text-stone-700"}`
        }`}
      />
      {filtersActive && (
        <button
          type="button"
          onClick={() => { triggerHaptic(6); setFilters(EMPTY_LOOP_FILTERS); }}
          className={`shrink-0 min-h-[36px] px-3 rounded-full text-[11px] font-black uppercase tracking-wide underline active:scale-95 cursor-pointer ${isDark ? "text-[#FFC554]" : "text-[#881337]"}`}
        >
          Clear filters
        </button>
      )}
    </div>
  );

  const homeTabs = (
    <div
      role="tablist"
      aria-label="Ride lists"
      className={`flex gap-1 p-1 rounded-full ${
        isPaper
          ? "bg-[#FAF8F5] border-2 border-[#2A2420]"
          : `${cardBg} border ${border}`
      }`}
    >
      {(
        [
          { id: "my", label: "My Rides" },
          { id: "all", label: "All Rides" },
        ] as const
      ).map((tab) => {
        const active = homeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={`home-tab-${tab.id}`}
            onClick={() => { triggerHaptic(6); setHomeTab(tab.id); }}
            className={`flex-1 min-h-[40px] rounded-full text-xs font-black uppercase tracking-wider active:scale-[0.98] transition-all cursor-pointer ${
              active
                ? isPaper
                  ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420]"
                  : isDark
                  ? "bg-[#FFC554] text-black"
                  : "bg-[#881337] text-white"
                : isPaper
                ? "text-[#2A2420]"
                : isDark
                ? "text-zinc-400"
                : "text-stone-600"
            }`}
          >
            {tab.label}
            {tab.id === "my" && myLiveCount > 0 ? ` (${myLiveCount})` : ""}
          </button>
        );
      })}
    </div>
  );

  const myRidesEmpty =
    homeTab === "my" && tabLoops.length === 0 && !searchActive && !filtersActive && !isColdLoading ? (
      <div className="flex flex-col items-center justify-center text-center space-y-3 py-10" data-testid="my-rides-empty">
        <p className="text-sm font-black uppercase tracking-[0.2em]">No rides yet</p>
        <p className={`text-xs ${mutedText} max-w-[260px]`}>
          Rides you host or join will show here. Browse all rides to find one,
          or check your past rides.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setHomeTab("all")}
            className={`min-h-[44px] px-4 rounded-full font-black text-xs uppercase tracking-wider active:scale-95 transition-transform cursor-pointer ${
              isPaper
                ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420]"
                : isDark
                ? "bg-[#FFC554] text-black"
                : "bg-[#881337] text-white"
            }`}
          >
            Browse all rides
          </button>
          <button
            type="button"
            onClick={() => setView("past-loops")}
            className={`min-h-[44px] px-4 rounded-full font-black text-xs uppercase tracking-wider active:scale-95 transition-transform cursor-pointer ${cardBg} border ${border}`}
          >
            Past rides
          </button>
        </div>
      </div>
    ) : null;

  const emergencyPrompt =
    (emergencyContacts?.length ?? 0) === 0 && !emergencyDismissed ? (
      <div
        role="status"
        data-testid="emergency-contact-prompt"
        className={`w-full px-3.5 py-3 rounded-2xl flex items-start gap-2.5 ${
          isPaper
            ? "bg-[#FFF3D6] text-[#2A2420] border-2 border-[#2A2420]"
            : isDark
              ? "bg-red-500/10 text-red-100 border border-red-500/30"
              : "bg-red-50 text-red-950 border border-red-700/30"
        }`}
      >
        <ShieldAlert size={17} strokeWidth={2.5} className="shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-black uppercase tracking-wide">Add an emergency contact</p>
          <p className="text-[11px] font-medium leading-relaxed mt-0.5">
            SOS can only message someone you&apos;ve saved. Add a contact now,
            before you need it. Contacts are saved to your Loop account
            (only you can see them) and cached on this device.
          </p>
          <button
            type="button"
            onClick={() => setShowEmergencyContactModal(true)}
            className="mt-2 min-h-[44px] px-4 rounded-full bg-red-500 text-white text-[11px] font-black uppercase tracking-wider active:scale-95 transition-transform cursor-pointer"
          >
            Add emergency contact
          </button>
        </div>
        <button
          type="button"
          aria-label="Dismiss emergency contact prompt"
          onClick={() => {
            setEmergencyDismissed(true);
            try {
              localStorage.setItem(
                `loop_emergency_prompt_dismissed_${session?.user?.id || ""}`,
                "1"
              );
            } catch { /* dismissal is cosmetic */ }
          }}
          className="min-w-[44px] min-h-[44px] -my-1 -mr-1 rounded-full flex items-center justify-center active:scale-90 transition-transform cursor-pointer shrink-0"
        >
          <X size={14} />
        </button>
      </div>
    ) : null;

  // Safety/trust notices only — drivers and expected fares live under
  // Profile (Trusted Drivers, with its Fares pill), not on Home.
  const homeTop = (
    <>
      <TrustBanner />
      {emergencyPrompt}
    </>
  );

  const loadMoreButton =
    // Server search covers query+filters across all pages; Load More is
    // only the fallback when that search failed.
    hasMoreLoops && !searchActive && (!filtersActive || searchStatus === "error") ? (
      <button
        type="button"
        data-testid="load-more-loops-btn"
        onClick={() => loadMoreLoops()}
        disabled={isLoadingMoreLoops}
        className={`w-full min-h-[44px] rounded-2xl text-xs font-black uppercase tracking-wider active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 ${
          isPaper
            ? "bg-[#FAF8F5] border-2 border-[#2A2420] text-[#2A2420]"
            : `${cardBg} border ${border} ${isDark ? "text-[#FFC554]" : "text-[#881337]"}`
        }`}
      >
        {isLoadingMoreLoops ? "Loading more rides…" : "Load more rides"}
      </button>
    ) : null;

  const feedCards = tabLoops.map((loop, idx) => (
    <LoopCard
      key={loop.id}
      loop={loop}
      index={idx}
      isJoined={userJoinedLoops.includes(loop.id)}
      isHost={userLoops.includes(loop.id)}
      isDark={isDark}
      isPaper={isPaper}
      cardBg={cardBg}
      border={border}
      timeFormatted={formatTime(loop.departure_time)}
      onSelect={() => {
        haptic.tap();
        setSelectedLoop(loop);
        setView("ride-details");
      }}
    />
  ));

  // Search no-matches vs search error are different states: an error must
  // never read as "no rides exist".
  const searchEmptyState =
    tabLoops.length === 0 && (searchActive || filtersActive) && !isSearching && !isColdLoading ? (
      <div className="flex flex-col items-center justify-center py-12 text-center space-y-3">
        <div className={`w-12 h-12 rounded-full ${isPaper ? "bg-[#FAF8F5] border-2 border-[#2A2420] text-[#2A2420]" : isDark ? "bg-white/5 border border-white/10 text-[#FFC554]/70" : "bg-black/5 border border-black/10 text-[#881337]/70"} flex items-center justify-center`}>
          <Search size={22} strokeWidth={1.75} />
        </div>
        <div>
          <p className="text-sm font-bold tracking-tight">
            {searchStatus === "error" ? "Search failed" : "No loops found"}
          </p>
          <p className={`text-xs ${mutedText} mt-1 max-w-[260px]`}>
            {searchActive && searchStatus === "error" ? (
              <>We couldn&apos;t search live rides just now, so this doesn&apos;t mean none exist. Pull to refresh and try again.</>
            ) : searchActive ? (
              <>
                No live rides you can see match{" "}
                <span className={`${isPaper ? "text-[#2A2420]" : isDark ? "text-[#FFC554]" : "text-[#881337]"} font-semibold`}>&quot;{searchQuery}&quot;</span>
                {filtersActive ? " with the current filters" : ""}.
                Try another destination, pickup, purpose, or vehicle (cab, auto, bike…). Host names only match rides already loaded.
              </>
            ) : searchStatus === "error" ? (
              <>We couldn&apos;t search live rides just now, so this doesn&apos;t mean none match the filters. Pull to refresh, load more below, or clear the filters.</>
            ) : (
              <>No live rides you can see match the current filters. Clear the filters, try another date, or start the ride below.</>
            )}
          </p>
        </div>

        {/* No-ride dead end fixed: create this ride (prefilled) or get
            a private route alert for it, seeded from the search. */}
        {searchStatus !== "error" && (
          <div className="w-full max-w-[320px] space-y-2 text-left" data-testid="empty-search-actions">
            <div className="flex gap-2">
              <input
                aria-label="Alert starting point"
                value={alertFrom}
                onChange={(e) => setAlertFrom(e.target.value)}
                placeholder="From"
                maxLength={80}
                className={`flex-1 min-w-0 min-h-[44px] px-3 rounded-xl text-xs font-bold outline-none ${cardBg} border ${border}`}
              />
              <input
                aria-label="Alert destination"
                value={alertTo}
                onChange={(e) => setAlertTo(e.target.value)}
                placeholder="To"
                maxLength={80}
                className={`flex-1 min-w-0 min-h-[44px] px-3 rounded-xl text-xs font-bold outline-none ${cardBg} border ${border}`}
              />
            </div>
            <input
              type="date"
              aria-label="Alert travel date"
              value={alertDate}
              min={getLocalTodayStr()}
              onChange={(e) => setAlertDate(e.target.value)}
              className={`w-full min-h-[44px] px-3 rounded-xl text-xs font-bold outline-none ${cardBg} border ${border} ${isDark ? "[color-scheme:dark]" : ""}`}
            />
            <div className="flex gap-2">
              <button
                type="button"
                data-testid="create-from-search-btn"
                onClick={handleCreateFromSearch}
                className={`flex-1 min-h-[44px] px-3 rounded-full font-black text-xs uppercase tracking-wider active:scale-95 transition-transform cursor-pointer ${
                  isPaper
                    ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420]"
                    : isDark
                      ? "bg-[#FFC554] text-black"
                      : "bg-[#881337] text-white"
                }`}
              >
                Create this ride
              </button>
              <button
                type="button"
                data-testid="notify-me-from-search-btn"
                onClick={() => void handleNotifyMe()}
                disabled={alertBusy}
                className={`flex-1 min-h-[44px] px-3 rounded-full font-black text-xs uppercase tracking-wider active:scale-95 transition-transform cursor-pointer disabled:opacity-50 ${cardBg} border ${border}`}
              >
                {alertBusy ? "Saving…" : "Notify me"}
              </button>
            </div>
            <p className={`text-[11px] font-medium leading-relaxed ${mutedText}`}>
              Notify me saves a private route alert for that date — a
              best-effort push if a matching ride is created. Only you see it.
            </p>
          </div>
        )}

        <div className="flex items-center gap-2">
          {searchActive && (
            <button
              onClick={() => setSearchQuery("")}
              className="min-h-[44px] px-4 rounded-full bg-white/10 hover:bg-white/15 text-xs font-bold tracking-wide active:scale-95 transition-all cursor-pointer"
            >
              Clear Search
            </button>
          )}
          {filtersActive && (
            <button
              onClick={() => setFilters(EMPTY_LOOP_FILTERS)}
              className="min-h-[44px] px-4 rounded-full bg-white/10 hover:bg-white/15 text-xs font-bold tracking-wide active:scale-95 transition-all cursor-pointer"
            >
              Clear Filters
            </button>
          )}
        </div>
      </div>
    ) : null;

  if (openLoops.length === 0) {
    // The loaded page can be empty while more rides exist (e.g. a page of
    // female-only rides filtered out for this viewer): search and Load
    // More must stay reachable instead of a dead-end empty state.
    return (
      <PullToRefresh onRefresh={handleRefresh} isDark={isDark} isPaper={isPaper}>
        <div className="w-full max-w-full overflow-x-hidden flex flex-col space-y-3 px-2 py-4 pb-8">
          {searchBar}
          {homeTabs}
          {filterBar}
          {searchStatusLine}
          {showRouteAlerts && <RouteAlertsPanel />}
          {staleBanner}
          {homeTop}
          {searchActive || filtersActive ? (
            <>
              {searchEmptyState}
              {feedCards}
            </>
          ) : myRidesEmpty ? (
            myRidesEmpty
          ) : isColdLoading ? (
            <div role="status" data-testid="home-loading" className="flex flex-col items-center justify-center min-h-[40vh] text-center space-y-3">
              <p className="text-sm font-black uppercase tracking-[0.2em]">Loading rides…</p>
              <p className={`text-xs ${mutedText} max-w-[240px]`}>Checking for live rides you can see.</p>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center text-center space-y-4 pt-6">
              <div className={`w-14 h-14 rounded-full ${isPaper ? "bg-[#FAF8F5] border-2 border-[#2A2420] text-[#2A2420]" : isDark ? "bg-white/5 border border-white/10 text-[#FFC554]/60" : "bg-black/5 border border-black/10 text-[#881337]/70"} flex items-center justify-center`}>
                <MapPin size={32} strokeWidth={1.5} />
              </div>
              <div>
                <p className="text-sm font-black uppercase tracking-[0.2em]">
                  {loopsFetchFailed && neverFetched ? "Couldn't load rides" : "No Active Loops"}
                </p>
                <p className={`text-xs ${mutedText} mt-1 max-w-[260px] mx-auto`}>
                  {loopsFetchFailed && neverFetched
                    ? "We couldn't check for live rides. Pull to refresh and try again."
                    : hasMoreLoops
                    ? "No rides on this page that you can see — load more to keep looking, or start a new loop."
                    : "Start a new loop or check back soon for active rides."}
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  onClick={handleCreateClick}
                  className={`min-h-[44px] px-5 rounded-full ${
                    isPaper
                      ? "bg-[#FFC554] text-[#2A2420] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
                      : isDark
                      ? "bg-[#FFC554] text-black"
                      : "bg-[#881337] text-white"
                  } font-black text-xs uppercase tracking-wider shadow-md active:scale-95 transition-transform cursor-pointer`}
                >
                  + Create Loop
                </button>
              </div>
          {/* Popular Campus Routes Quick-Start (No timings, full destination names) */}
          <div className="w-full pt-4 text-left">
            <div className="flex items-center justify-between mb-2">
              <p className={`text-[11px] font-black uppercase tracking-wider ${isPaper ? "text-[#2A2420]" : mutedText}`}>
                Popular Campus Routes
              </p>
              <span className={`text-[10px] ${mutedText}`}>One-tap prefill</span>
            </div>
            <div className="grid grid-cols-1 gap-2.5">
              {POPULAR_CAMPUS_ROUTES.map((hub) => (
                <div
                  key={hub.id}
                  className={`p-3 sm:p-3.5 rounded-2xl flex items-center justify-between gap-3 ${
                    isPaper
                      ? "bg-[#FAF8F5] border-2 border-[#2A2420] shadow-[2px_2px_0px_#2A2420]"
                      : `${cardBg} border ${border} shadow-sm`
                  }`}
                >
                  <div className="flex-1 min-w-0 pr-1">
                    <p className={`font-bold text-xs sm:text-[13px] leading-tight break-words ${
                      isPaper ? "text-[#2A2420]" : isDark ? "text-white" : "text-zinc-900"
                    }`}>
                      {hub.name}
                    </p>
                    <p className={`text-[10px] sm:text-[11px] mt-0.5 truncate ${
                      isPaper ? "text-[#57534E]" : isDark ? "text-zinc-400" : "text-zinc-600"
                    }`}>
                      {hub.subtitle}
                    </p>
                  </div>
                  <button
                    data-testid={`transit-hub-${hub.id}-btn`}
                    onClick={() => {
                      haptic.tap();
                      setCreatePrefill({ destination: hub.destination, startPoint: "VIT-AP Campus" });
                      handleCreateClick();
                    }}
                    className={`px-3 min-h-[44px] rounded-xl font-black text-[11px] uppercase tracking-wider shrink-0 active:scale-95 transition-all cursor-pointer ${
                      isPaper
                        ? "bg-[#FFC554] text-[#2A2420] border border-[#2A2420] shadow-[1px_1px_0px_#2A2420]"
                        : isDark
                        ? "bg-[#FFC554] text-black shadow-xs"
                        : "bg-[#881337] text-white shadow-xs"
                    }`}
                  >
                    START RIDE
                  </button>
                </div>
              ))}
            </div>
          </div>
            </div>
          )}
          {loadMoreButton}
        </div>
      </PullToRefresh>
    );
  }

  return (
    <PullToRefresh onRefresh={handleRefresh} isDark={isDark} isPaper={isPaper}>
      <div className="w-full max-w-full overflow-x-hidden space-y-3 pt-1 pb-8">
      {searchBar}
      {homeTabs}
      {filterBar}
      {searchStatusLine}
      {showRouteAlerts && <RouteAlertsPanel />}
      {staleBanner}
      {homeTop}

      {searchEmptyState}
      {myRidesEmpty}
      {feedCards}
      {loadMoreButton}
      </div>
    </PullToRefresh>
  );
}
