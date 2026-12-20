import type { Loop } from "@/lib/types";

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
export function mergeLoopPages(existing: Loop[], page: Loop[]): Loop[] {
  const byId = new Map<string, Loop>();
  for (const loop of existing) byId.set(loop.id, loop);
  for (const loop of page) byId.set(loop.id, loop);
  return [...byId.values()].sort(
    (a, b) => new Date(a.departure_time || "").getTime() - new Date(b.departure_time || "").getTime()
  );
}

/**
 * Chat-list source: joined rides must not vanish just because they fell
 * outside the home feed's first page or departed >2h ago. Union the feed's
 * joined rides with the separately fetched joined-ride rows.
 */
export function mergeChatLoops(feedLoops: Loop[], joinedLoops: Loop[], joinedIds: string[]): Loop[] {
  const joined = new Set(joinedIds);
  return mergeLoopPages(
    feedLoops.filter((l) => joined.has(l.id)),
    joinedLoops.filter((l) => joined.has(l.id))
  );
}
