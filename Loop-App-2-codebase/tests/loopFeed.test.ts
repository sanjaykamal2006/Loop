import { describe, expect, it } from "vitest";
import {
  LOOP_FEED_PAGE_SIZE,
  compareLoopsByDeparture,
  expandSearchTerms,
  feedHasMore,
  filterCachedLoops,
  isLiveLoop,
  isLoopStillLive,
  mergeChatLoops,
  mergeLoopPages,
  mergeSearchResults,
  sanitizeSearchTerm,
  applyLoopFilters,
  canonicalVehicleType,
  loopMatchesSearchQuery,
  purposeLabel,
  vehicleLabel,
  EMPTY_LOOP_FILTERS,
} from "@/lib/loopFeed";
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

  it("hides cancelled/ended joined rides from Chats (they stay in My Rides)", () => {
    const joinedFetched = [
      loop("live", "2026-12-21T10:00:00Z", { status: "open" }),
      loop("started", "2026-12-21T09:00:00Z", { status: "in_progress" }),
      loop("cancelled", "2026-12-21T08:00:00Z", { status: "cancelled" }),
      loop("ended", "2026-12-21T07:00:00Z", { status: "ended" }),
    ];
    const chats = mergeChatLoops([], joinedFetched, ["live", "started", "cancelled", "ended"]);
    expect(chats.map((l) => l.id)).toEqual(["started", "live"]);
  });

  it("breaks departure-time ties by id, matching the feed query order", () => {
    const t = "2026-12-21T10:00:00Z";
    const merged = mergeLoopPages([loop("b", t)], [loop("a", t), loop("c", t)]);
    expect(merged.map((l) => l.id)).toEqual(["a", "b", "c"]);
    expect(compareLoopsByDeparture(loop("a", t), loop("b", t))).toBeLessThan(0);
  });

  it("treats started/active/in_progress as live for Home", () => {
    const t = "2026-12-21T10:00:00Z";
    for (const status of ["open", "started", "active", "in_progress"] as const) {
      expect(isLiveLoop(loop("x", t, { status }))).toBe(true);
    }
    for (const status of ["cancelled", "ended"] as const) {
      expect(isLiveLoop(loop("x", t, { status }))).toBe(false);
    }
  });
});


describe("search term sanitizing and alias expansion", () => {
  it("strips PostgREST syntax, wildcards, * and quotes", () => {
    expect(sanitizeSearchTerm('bza*,("x")%_')).toBe("bza x");
    expect(sanitizeSearchTerm("  vijayawada   station ")).toBe("vijayawada station");
    expect(sanitizeSearchTerm("it's")).toBe("it s");
  });

  it("expands campus aliases both ways", () => {
    const bza = expandSearchTerms("bza");
    expect(bza).toContain("Vijayawada Railway Station");
    expect(bza).toContain("bza");
    const full = expandSearchTerms("Vijayawada Railway Station");
    expect(full).toContain("bza");
    expect(expandSearchTerms("pnbs")).toContain("Vijayawada Bus Stand");
    expect(expandSearchTerms("gannavaram")).toContain("Airport");
    expect(expandSearchTerms("vitap")).toContain("VIT-AP Campus");
    expect(expandSearchTerms("tenali")).toEqual(["tenali", "Tenali"]);
  });
});

describe("liveness filtering for cache and search snapshots", () => {
  const now = Date.parse("2026-12-21T10:00:00Z");
  const at = (iso: string, extra: Partial<Loop> = {}) => loop("x", iso, extra);

  it("keeps live rides inside the departure window", () => {
    expect(isLoopStillLive(at("2026-12-21T11:00:00Z", { status: "open" }), now)).toBe(true);
    expect(isLoopStillLive(at("2026-12-21T09:00:00Z", { status: "started" }), now)).toBe(true);
  });

  it("drops departed, expired, cancelled and undated rides", () => {
    expect(isLoopStillLive(at("2026-12-21T07:00:00Z", { status: "open" }), now)).toBe(false);
    expect(
      isLoopStillLive(
        at("2026-12-21T11:00:00Z", { status: "open", expires_at: "2026-12-21T09:00:00Z" }),
        now
      )
    ).toBe(false);
    expect(isLoopStillLive(at("2026-12-21T11:00:00Z", { status: "cancelled" }), now)).toBe(false);
    expect(isLoopStillLive(at("", { status: "open" }), now)).toBe(false);
  });

  it("filters cached rides and strips legacy creator reg_no", () => {
    const cached = [
      loop("live", "2026-12-21T11:00:00Z", {
        status: "open",
        creator: { display_name: "Host", reg_no: "23BCE1" } as never,
      }),
      loop("gone", "2026-12-20T11:00:00Z", { status: "open" }),
    ];
    const filtered = filterCachedLoops(cached, now);
    expect(filtered.map((l) => l.id)).toEqual(["live"]);
    expect((filtered[0].creator as unknown as {reg_no?:string} | undefined)?.reg_no).toBeUndefined();
    expect(filtered[0].creator?.display_name).toBe("Host");
  });

  it("local feed wins over the server search snapshot on id clash", () => {
    const local = [loop("a", "2026-12-21T11:00:00Z", { destination: "New Dest", member_count: 3 })];
    const server = [
      loop("a", "2026-12-21T11:00:00Z", { destination: "Old Dest", member_count: 1 }),
      loop("b", "2026-12-21T12:00:00Z"),
    ];
    const merged = mergeSearchResults(local, server);
    expect(merged.map((l) => l.id)).toEqual(["a", "b"]);
    expect(merged[0].destination).toBe("New Dest");
    expect(merged[0].member_count).toBe(3);
  });
});


describe("vehicle synonyms, search matching and filters", () => {
  const t = new Date(Date.now() + 3600000).toISOString();
  const carRide = loop("car1", t, {
    destination: "Vijayawada Railway Station",
    start_point: "Campus Gate",
    vehicle_type: "car",
    purpose: "Train",
    total_fare: 300,
  } as Partial<Loop>);
  const autoRide = loop("auto1", t, {
    destination: "Guntur",
    start_point: "Campus Gate",
    vehicle_type: "auto",
    is_female_only: true,
  } as Partial<Loop>);

  it("expands cab/taxi to car and rickshaw to auto for server search", () => {
    expect(expandSearchTerms("cab")).toContain("car");
    expect(expandSearchTerms("taxi")).toContain("car");
    expect(expandSearchTerms("rickshaw")).toContain("auto");
    expect(expandSearchTerms("car")).toContain("cab");
  });

  it("canonicalizes legacy vehicle values", () => {
    expect(canonicalVehicleType("cab")).toBe("car");
    expect(canonicalVehicleType("share_auto")).toBe("auto");
    expect(canonicalVehicleType(null)).toBeNull();
    expect(vehicleLabel("cab")).toBe("Car / Cab");
    expect(purposeLabel("return")).toBe("Return ride");
    expect(purposeLabel("general")).toBeNull();
    expect(purposeLabel("Exam")).toBe("Exam");
  });

  it("local search: cab matches car ride, not auto ride; multi-token works", () => {
    expect(loopMatchesSearchQuery(carRide, "cab")).toBe(true);
    expect(loopMatchesSearchQuery(autoRide, "cab")).toBe(false);
    expect(loopMatchesSearchQuery(autoRide, "rickshaw")).toBe(true);
    expect(loopMatchesSearchQuery(carRide, "cab station")).toBe(true);
    expect(loopMatchesSearchQuery(carRide, "train")).toBe(true);
    expect(loopMatchesSearchQuery(autoRide, "female")).toBe(true);
    expect(loopMatchesSearchQuery(carRide, "female")).toBe(false);
  });

  it("filters by vehicle, female-only and date; unset vehicle never matches", () => {
    const noVehicle = loop("nv", t, { destination: "X" } as Partial<Loop>);
    const all = [carRide, autoRide, noVehicle];
    expect(applyLoopFilters(all, { ...EMPTY_LOOP_FILTERS, vehicle: "car" }).map((l) => l.id)).toEqual(["car1"]);
    expect(applyLoopFilters(all, { ...EMPTY_LOOP_FILTERS, femaleOnly: true }).map((l) => l.id)).toEqual(["auto1"]);
    const d = new Date(t);
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect(applyLoopFilters(all, { ...EMPTY_LOOP_FILTERS, date: dateStr })).toHaveLength(3);
    expect(applyLoopFilters(all, { ...EMPTY_LOOP_FILTERS, date: "2999-01-01" })).toHaveLength(0);
    expect(applyLoopFilters(all, EMPTY_LOOP_FILTERS)).toBe(all);
  });
});
