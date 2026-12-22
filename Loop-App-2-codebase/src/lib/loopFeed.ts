import type { Loop } from "@/lib/types";
import { formatLocation } from "@/lib/locationFormatter";
import { COMMON_PLACES, normalizePlaceText, placeMatchesQuery } from "@/lib/places";
import { routeLegMatches } from "@/lib/reminders";

/** Home-feed page size. The feed previously hard-truncated at 30 rides. */
export const LOOP_FEED_PAGE_SIZE = 30;

/**
 * The only loops columns the client renders (the Loop type). Feed,
 * search, joined-rides and My Rides selects use this instead of "*":
 * the table also carries category / gender_preference / start_time_type
 * / status_changed_at, which no client code reads, and shipping them on
 * every row of every poll is pure egress on the free plan.
 */
export const LOOP_SELECT_COLUMNS =
  "id, creator_id, destination, start_point, departure_time, participants_limit, is_female_only, purpose, expires_at, created_at, status, total_fare, is_driver_offering, vehicle_type";

/** A full page back means there may be another page. */
export function feedHasMore(returnedCount: number, pageSize = LOOP_FEED_PAGE_SIZE): boolean {
  return returnedCount >= pageSize;
}

/**
 * Merge a fetched page into the loaded feed: later pages append, refreshes
 * replace rows by id, result stays sorted by departure time. Realtime
 * inserts between page fetches can shift offsets, so de-duplication by id
 * is required for correctness.
 */
/** Departure order with an id tie-breaker, mirroring the feed query. */
export function compareLoopsByDeparture(a: Loop, b: Loop): number {
  const byTime =
    new Date(a.departure_time || "").getTime() - new Date(b.departure_time || "").getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function mergeLoopPages(existing: Loop[], page: Loop[]): Loop[] {
  const byId = new Map<string, Loop>();
  for (const loop of existing) byId.set(loop.id, loop);
  for (const loop of page) byId.set(loop.id, loop);
  return [...byId.values()].sort(compareLoopsByDeparture);
}

/** Statuses that belong in Chats. Cancelled/ended rides live in My Rides. */
export const ACTIVE_CHAT_STATUSES = ["open", "started", "active", "in_progress"] as const;

/** Live rides shown on Home — started rides must not vanish from the feed. */
export const LIVE_LOOP_STATUSES = ACTIVE_CHAT_STATUSES;

export function isLiveLoop(loop: Loop): boolean {
  // Rows without a status (legacy/cache) are treated as live, matching
  // isActiveChatLoop; only known-dead statuses are hidden.
  return !loop.status || (LIVE_LOOP_STATUSES as readonly string[]).includes(loop.status);
}

export function isActiveChatLoop(loop: Loop): boolean {
  // Rows without a status (legacy/cache) are kept; only known-dead
  // statuses are hidden from Chats.
  return !loop.status || (ACTIVE_CHAT_STATUSES as readonly string[]).includes(loop.status);
}

/**
 * Chat-list source: joined rides must not vanish just because they fell
 * outside the home feed's first page or departed >2h ago. Union the feed's
 * joined rides with the separately fetched joined-ride rows. Cancelled and
 * ended rides are excluded — they belong in My Rides, not Chats.
 */
export function mergeChatLoops(feedLoops: Loop[], joinedLoops: Loop[], joinedIds: string[]): Loop[] {
  const joined = new Set(joinedIds);
  const inChats = (l: Loop) => joined.has(l.id) && isActiveChatLoop(l);
  return mergeLoopPages(feedLoops.filter(inChats), joinedLoops.filter(inChats));
}


/** Server search page size. Hitting it means results may be truncated. */
export const LOOP_SEARCH_LIMIT = 50;

export type SearchLoopsStatus = "ok" | "error" | "truncated";

export interface SearchLoopsResult {
  loops: Loop[];
  status: SearchLoopsStatus;
}

/**
 * Strip PostgREST filter syntax, LIKE wildcards, `*` and quotes so a search
 * term can only ever be a plain substring match.
 */
export function sanitizeSearchTerm(query: string): string {
  return query
    .replace(/[%_,()\\*"'`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Place alias groups come from the fixed common-place list
// (src/lib/places.ts): canonical stored form first, then the short
// forms students actually type (and legacy rows may still store).
// Searching any member searches them all, so "bza" finds
// "Vijayawada Railway Station" and the full name finds a legacy
// "BZA" row; free-text endpoints keep plain substring matching.
const SEARCH_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ...COMMON_PLACES.map((place) => [place.label, ...place.aliases] as const),

  // Vehicle synonyms: students type "cab"/"taxi" for rides stored as
  // vehicle_type "car", "rickshaw" for "auto", etc. Without these,
  // searching "cab" matched nothing even with car rides live.
  ["car", "cab", "taxi"],
  ["auto", "autorickshaw", "rickshaw", "share_auto", "share auto"],
  ["bike", "motorcycle", "motorbike"],
  ["scooter", "scooty", "activa"],
];

/** Canonical vehicle kind for search/filter/display, or null if unset/unknown. */
export function canonicalVehicleType(
  vehicleType?: string | null
): "car" | "bike" | "scooter" | "auto" | null {
  switch ((vehicleType || "").toLowerCase().trim()) {
    case "car":
    case "cab":
    case "taxi":
      return "car";
    case "bike":
    case "motorcycle":
    case "motorbike":
      return "bike";
    case "scooter":
    case "scooty":
    case "activa":
      return "scooter";
    case "auto":
    case "autorickshaw":
    case "rickshaw":
    case "share_auto":
    case "share auto":
      return "auto";
    default:
      return null;
  }
}

/** Human label for a stored vehicle_type; null when the ride has none. */
export function vehicleLabel(vehicleType?: string | null): string | null {
  switch (canonicalVehicleType(vehicleType)) {
    case "car":
      return "Car / Cab";
    case "bike":
      return "Bike";
    case "scooter":
      return "Scooter";
    case "auto":
      return "Auto";
    default:
      return null;
  }
}

/**
 * Human label for a stored purpose. "return" is the internal marker for
 * return rides (host-only badge elsewhere); other values are the host's
 * own words, shown as-is. Empty/"general" carry no information.
 */
export function purposeLabel(purpose?: string | null): string | null {
  const p = (purpose || "").trim();
  if (!p || p.toLowerCase() === "general") return null;
  if (p.toLowerCase() === "return") return "Return ride";
  return p;
}

/**
 * Expand a raw query into the distinct terms to substring-match server-side:
 * the sanitized term, its formatLocation canonical form, and every alias in
 * a group either of those belongs to.
 */
export function expandSearchTerms(query: string): string[] {
  const term = sanitizeSearchTerm(query);
  if (!term) return [];
  const terms = new Set<string>([term]);
  const formatted = sanitizeSearchTerm(formatLocation(term));
  if (formatted) terms.add(formatted);
  // Group membership is punctuation-insensitive so a label like
  // "Secretariat, Velagapudi" matches its sanitized query form.
  const normalized = new Set([...terms].map((t) => normalizePlaceText(t)));
  for (const group of SEARCH_ALIAS_GROUPS) {
    if (group.some((alias) => normalized.has(normalizePlaceText(alias)))) {
      for (const alias of group) {
        const clean = sanitizeSearchTerm(alias);
        if (clean) terms.add(clean);
      }
    }
  }
  return [...terms];
}

/**
 * A ride is still live for display/search purposes: live status, not past
 * expiry, and departed no more than 2 hours ago (the feed window). Rows
 * with unparseable/missing departure are not live — a cached snapshot must
 * not present them as current rides.
 */
export function isLoopStillLive(loop: Loop, nowMs: number = Date.now()): boolean {
  if (!isLiveLoop(loop)) return false;
  const departure = new Date(loop.departure_time || "").getTime();
  if (!Number.isFinite(departure)) return false;
  if (nowMs - departure > 2 * 60 * 60 * 1000) return false;
  if (loop.expires_at) {
    const expires = new Date(loop.expires_at).getTime();
    if (Number.isFinite(expires) && expires < nowMs) return false;
  }
  return true;
}

/**
 * Cold-start cache hygiene: drop rides that have departed/expired/been
 * cancelled since the snapshot was saved, and strip creator reg_no from
 * legacy snapshots (it no longer belongs in the feed payload).
 */
export function filterCachedLoops(loops: Loop[], nowMs: number = Date.now()): Loop[] {
  return loops
    .filter((loop) => isLoopStillLive(loop, nowMs))
    .map((loop) => {
      // Legacy snapshots may carry creator.reg_no; it never belongs in
      // the feed payload (roster RPC is the sole source, 20261133).
      const creator = loop.creator as
        | (Loop["creator"] & { reg_no?: string | null })
        | null
        | undefined;
      if (!creator?.reg_no) return loop;
      const { reg_no: _stripped, ...rest } = creator;
      return { ...loop, creator: rest };
    });
}

/**
 * Union local feed matches with server search results. The local feed is
 * fresher (poll/realtime) than the search snapshot, so on an id clash the
 * local row wins — a ride cancelled/edited since the search must not be
 * resurrected in its stale form.
 */
export function mergeSearchResults(localMatches: Loop[], serverResults: Loop[]): Loop[] {
  return mergeLoopPages(serverResults, localMatches);
}

/**
 * Local (already-loaded feed) search match. Mirrors the server search
 * fields (destination / pickup / purpose / vehicle) plus host name,
 * which only exists locally. Vehicle synonyms match ("cab" finds a
 * "car" ride, "rickshaw" finds "auto"), and multi-word queries match
 * token-by-token so "cab station" finds a car ride to the station.
 */
export function loopMatchesSearchQuery(loop: Loop, rawQuery: string): boolean {
  const q = rawQuery.toLowerCase().trim();
  if (!q) return true;
  const formattedQuery = formatLocation(rawQuery).toLowerCase();
  const expanded = expandSearchTerms(rawQuery).map((t) => t.toLowerCase());

  const fields = [
    loop.destination,
    loop.start_point,
    loop.purpose,
    loop.creator?.display_name,
  ]
    .filter(Boolean)
    .map((v) => (v as string).toLowerCase());

  const fieldMatches = (term: string): boolean => {
    if (!term) return false;
    const termClean = term.replace(/[-_\s]+/g, "");
    return fields.some(
      (f) =>
        f.includes(term) ||
        (termClean.length > 0 && f.replace(/[-_\s]+/g, "").includes(termClean))
    );
  };

  // Whole-query match: substring, canonical location form, any
  // expanded alias/synonym term, or the same common place named by
  // label/alias on either side (legacy free-text endpoints included).
  if (
    placeMatchesQuery(loop.destination, rawQuery) ||
    placeMatchesQuery(loop.start_point, rawQuery)
  )
    return true;
  if (fieldMatches(q) || fieldMatches(formattedQuery)) return true;
  if (expanded.some((t) => fieldMatches(t))) return true;

  const vehicle = canonicalVehicleType(loop.vehicle_type);
  const tokenMatches = (token: string): boolean => {
    if (fieldMatches(token)) return true;
    const tokenVehicle = canonicalVehicleType(token);
    if (tokenVehicle && vehicle === tokenVehicle) return true;
    if (
      (token === "female" || token === "women" || token === "woman" || token === "girl" || token === "girls") &&
      loop.is_female_only
    )
      return true;
    if ((token === "driver" || token === "offer" || token === "offering") && loop.is_driver_offering)
      return true;
    // Alias token (bza, pnbs, cab, ...) expands to terms that may match.
    return expandSearchTerms(token).some((t) => {
      const tl = t.toLowerCase();
      return fieldMatches(tl) || (vehicle !== null && canonicalVehicleType(tl) === vehicle);
    });
  };

  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every(tokenMatches);
}

/** Home feed filters (vehicle / female-only / departure date). */
export interface LoopFeedFilters {
  /** Canonical vehicle kind, or null for any. Rides with no vehicle set
   *  never match a specific vehicle filter. */
  vehicle: "car" | "bike" | "scooter" | "auto" | null;
  femaleOnly: boolean;
  /** Local calendar date (YYYY-MM-DD) the ride departs on, or null. */
  date: string | null;
}

export const EMPTY_LOOP_FILTERS: LoopFeedFilters = {
  vehicle: null,
  femaleOnly: false,
  date: null,
};

export function hasActiveLoopFilters(filters: LoopFeedFilters): boolean {
  return filters.vehicle !== null || filters.femaleOnly || filters.date !== null;
}

function localDateStr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

export function loopMatchesFilters(loop: Loop, filters: LoopFeedFilters): boolean {
  if (filters.vehicle && canonicalVehicleType(loop.vehicle_type) !== filters.vehicle)
    return false;
  if (filters.femaleOnly && !loop.is_female_only) return false;
  if (filters.date && localDateStr(loop.departure_time || "") !== filters.date)
    return false;
  return true;
}

export function applyLoopFilters(loops: Loop[], filters: LoopFeedFilters): Loop[] {
  if (!hasActiveLoopFilters(filters)) return loops;
  return loops.filter((l) => loopMatchesFilters(l, filters));
}

/**
 * Stored vehicle_type spellings for a canonical kind, for server-side
 * filtering: the feed filters must run in the query, not only over the
 * loaded page, or a filtered view falsely reads empty while matching
 * rides sit on later pages (FRESH4 major 9).
 */
export const VEHICLE_TYPE_VARIANTS: Record<
  NonNullable<LoopFeedFilters["vehicle"]>,
  readonly string[]
> = {
  car: ["car", "cab", "taxi"],
  auto: ["auto", "autorickshaw", "rickshaw", "share_auto", "share auto"],
  bike: ["bike", "motorcycle", "motorbike"],
  scooter: ["scooter", "scooty", "activa"],
};

/**
 * [start, end) ISO bounds for a local calendar date (YYYY-MM-DD), for
 * server-side departure filtering in the viewer's timezone. Null when
 * the date string is not a real calendar date.
 */
export function departureDateBounds(
  dateStr: string | null | undefined
): { startIso: string; endIso: string } | null {
  if (!dateStr) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (
    start.getFullYear() !== Number(m[1]) ||
    start.getMonth() !== Number(m[2]) - 1 ||
    start.getDate() !== Number(m[3])
  ) {
    return null;
  }
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

/** How close a departure must be to count as "the same ride" (±2h). */
export const SIMILAR_RIDE_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Existing live rides that already cover the route/time being created,
 * so demand does not fragment into duplicates (FRESH4 major 9). Same
 * route legs (common-place aliases understood, via routeLegMatches) and
 * departure within ±2 hours; the creator's own rides never warn.
 */
export function findSimilarRides(
  loops: Loop[],
  candidate: {
    startPoint: string;
    destination: string;
    departureMs: number;
    creatorId?: string | null;
  },
  nowMs: number = Date.now()
): Loop[] {
  if (!candidate.startPoint.trim() || !candidate.destination.trim()) return [];
  if (!Number.isFinite(candidate.departureMs)) return [];
  return loops
    .filter((loop) => {
      if (candidate.creatorId && loop.creator_id === candidate.creatorId) return false;
      if (!isLoopStillLive(loop, nowMs)) return false;
      const dep = new Date(loop.departure_time || "").getTime();
      if (!Number.isFinite(dep)) return false;
      if (Math.abs(dep - candidate.departureMs) > SIMILAR_RIDE_WINDOW_MS) return false;
      return (
        routeLegMatches(candidate.startPoint, loop.start_point) &&
        routeLegMatches(candidate.destination, loop.destination)
      );
    })
    .sort(compareLoopsByDeparture);
}
