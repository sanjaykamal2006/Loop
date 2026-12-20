import { describe, expect, it } from "vitest";
import { LOOP_FEED_PAGE_SIZE, feedHasMore, mergeChatLoops, mergeLoopPages } from "@/lib/loopFeed";
import type { Loop } from "@/lib/types";

const loop = (id: string, departure: string, extra: Partial<Loop> = {}): Loop =>
  ({ id, departure_time: departure, ...extra }) as Loop;

describe("feed pagination", () => {
  it("reports more pages only on a full page", () => {
    expect(feedHasMore(LOOP_FEED_PAGE_SIZE)).toBe(true);
    expect(feedHasMore(LOOP_FEED_PAGE_SIZE - 1)).toBe(false);
    expect(feedHasMore(0)).toBe(false);
  });

  it("merges pages sorted by departure, de-duplicated by id", () => {
    const page1 = [loop("a", "2026-12-21T09:00:00Z"), loop("b", "2026-12-21T10:00:00Z")];
    // Realtime insert shifted offsets: b appears again, updated.
    const page2 = [loop("b", "2026-12-21T10:00:00Z", { destination: "New" }), loop("c", "2026-12-21T08:00:00Z")];
    const merged = mergeLoopPages(page1, page2);
    expect(merged.map((l) => l.id)).toEqual(["c", "a", "b"]);
    expect(merged.find((l) => l.id === "b")?.destination).toBe("New");
  });

  it("keeps joined chats beyond the feed page / departure window", () => {
    const feed = [loop("feed-only", "2026-12-21T09:00:00Z"), loop("joined-in-feed", "2026-12-21T10:00:00Z")];
    const joinedFetched = [
      loop("joined-in-feed", "2026-12-21T10:00:00Z"),
      loop("joined-old", "2026-12-20T06:00:00Z"), // departed >2h ago, not in feed
      loop("not-joined", "2026-12-21T11:00:00Z"),
    ];
    const chats = mergeChatLoops(feed, joinedFetched, ["joined-in-feed", "joined-old"]);
    expect(chats.map((l) => l.id)).toEqual(["joined-old", "joined-in-feed"]);
  });

  it("hides cancelled/ended joined rides from Chats (they stay in Past Loops)", () => {
    const joinedFetched = [
      loop("live", "2026-12-21T10:00:00Z", { status: "open" }),
      loop("started", "2026-12-21T09:00:00Z", { status: "in_progress" }),
      loop("cancelled", "2026-12-21T08:00:00Z", { status: "cancelled" }),
      loop("ended", "2026-12-21T07:00:00Z", { status: "ended" }),
    ];
    const chats = mergeChatLoops([], joinedFetched, ["live", "started", "cancelled", "ended"]);
    expect(chats.map((l) => l.id)).toEqual(["started", "live"]);
  });
});
