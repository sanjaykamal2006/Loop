import type { Loop } from "@/lib/types";
import { formatLocation } from "@/lib/locationFormatter";

/** Home-feed page size. The feed previously hard-truncated at 30 rides. */
export const LOOP_FEED_PAGE_SIZE = 30;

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

/** Statuses that belong in Chats. Cancelled/ended rides live in Past Loops. */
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
 * ended rides are excluded — they belong in Past Loops, not Chats.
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

// Campus alias groups: canonical stored form first, then the short forms
// students actually type (and legacy rows may still store). Searching any
// member searches them all, so "bza" finds "Vijayawada Railway Station"
// and the full name finds a legacy "BZA" row.
const SEARCH_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ["Vijayawada Railway Station", "bza", "vja station", "vijayawada station"],
  ["Vijayawada Bus Stand", "pnbs", "bus stand", "bus station", "vja bus stand"],
  ["Airport", "gannavaram", "vga", "vijayawada airport"],
  ["Guntur Railway Station", "gnt station", "guntur station"],
  ["VIT-AP Campus", "vit-ap", "vitap", "vit ap"],
  ["Vijayawada", "vja"],
  ["Guntur", "gnt"],
  ["Hyderabad", "hyd"],
];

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
  const lower = new Set([...terms].map((t) => t.toLowerCase()));
  for (const group of SEARCH_ALIAS_GROUPS) {
    if (group.some((alias) => lower.has(alias.toLowerCase()))) {
      for (const alias of group) terms.add(alias);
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
    .map((loop) =>
      loop.creator?.reg_no
        ? { ...loop, creator: { ...loop.creator, reg_no: undefined } }
        : loop
    );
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
