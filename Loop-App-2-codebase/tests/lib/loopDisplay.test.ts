import { describe, it, expect, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => mocks.rpc(...args),
    from: (...args: unknown[]) => mocks.from(...args),
  },
}));

import {
  fetchDisplayProfiles,
  fetchLoopMemberCounts,
  fetchLoopRoster,
  enrichLoopsWithDisplay,
  clearLoopDisplayCache,
} from "@/lib/loopDisplay";

function tableChain(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn(() => chain);
  chain.in = vi.fn(() => Promise.resolve({ data: rows, error: null }));
  chain.eq = vi.fn(() => Promise.resolve({ data: rows, error: null }));
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  clearLoopDisplayCache();
});

describe("fetchDisplayProfiles", () => {
  it("uses the display RPC and dedupes ids", async () => {
    mocks.rpc.mockResolvedValue({
      data: [{ id: "u1", display_name: "Host", avatar_url: "u1-1.webp", is_student_verified: true }],
      error: null,
    });
    const result = await fetchDisplayProfiles(["u1", "u1", null, undefined]);
    expect(mocks.rpc).toHaveBeenCalledWith("get_display_profiles", { p_ids: ["u1"] });
    expect(result.get("u1")?.display_name).toBe("Host");
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("never falls back to a direct profiles read (self-only, 20261133)", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "function does not exist" } });
    const result = await fetchDisplayProfiles(["u1"]);
    expect(result.get("u1")).toBeUndefined();
    expect(mocks.from).not.toHaveBeenCalled();
  });
});

describe("fetchLoopMemberCounts / enrichLoopsWithDisplay", () => {
  it("merges creator display fields and counts into loop rows", async () => {
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "get_display_profiles") {
        return {
          data: [{ id: "host1", display_name: "Host One", avatar_url: "h.webp", is_student_verified: true }],
          error: null,
        };
      }
      return { data: [{ loop_id: "loop1", member_count: 3 }], error: null };
    });

    const [enriched] = await enrichLoopsWithDisplay([
      { id: "loop1", creator_id: "host1", destination: "Station" },
    ]);
    expect(enriched.creator).toEqual({ display_name: "Host One", avatar_url: "h.webp", is_student_verified: true });
    expect(enriched.member_count).toBe(3);
  });

  it("degrades to no counts when the counts RPC fails (no table fallback)", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "missing" } });
    const counts = await fetchLoopMemberCounts(["loop1"]);
    expect(counts.get("loop1")).toBeUndefined();
    expect(mocks.from).not.toHaveBeenCalled();
  });
});

describe("fetchLoopRoster", () => {
  it("maps RPC rows, keeping sensitive fields null for display-only viewers", async () => {
    mocks.rpc.mockResolvedValue({
      data: [
        {
          user_id: "host1",
          display_name: "Host",
          avatar_url: "h.webp",
          is_student_verified: true,
          reg_no: null,
          gender: null,
          bio: null,
          joined_at: "2026-12-21T00:00:00Z",
        },
      ],
      error: null,
    });
    const roster = await fetchLoopRoster("loop1");
    expect(mocks.rpc).toHaveBeenCalledWith("get_loop_roster", { p_loop_id: "loop1" });
    expect(roster?.[0].profiles?.display_name).toBe("Host");
    expect(roster?.[0].profiles?.reg_no).toBeNull();
  });

  it("returns null on hard failure so callers keep their cached roster", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const chain = tableChain([]);
    chain.eq = vi.fn(() => Promise.resolve({ data: null, error: { message: "boom" } }));
    mocks.from.mockReturnValue(chain);
    expect(await fetchLoopRoster("loop1")).toBeNull();
  });
});

describe("display cache + in-flight dedupe (cold-open squeeze)", () => {
  it("overlapping enrichments share RPCs; only unseen ids are fetched", async () => {
    mocks.rpc.mockImplementation(async (name: string, args: { p_ids?: string[]; p_loop_ids?: string[] }) => {
      if (name === "get_display_profiles") {
        return {
          data: (args.p_ids ?? []).map((id) => ({
            id, display_name: id, avatar_url: null, is_student_verified: true,
          })),
          error: null,
        };
      }
      return {
        data: (args.p_loop_ids ?? []).map((id) => ({ loop_id: id, member_count: 2 })),
        error: null,
      };
    });

    // Feed enrich + joined-rides enrich racing over the same rides,
    // as on cold open: one RPC per kind, not two.
    const rows = [{ id: "l1", creator_id: "u1" }, { id: "l2", creator_id: "u2" }];
    await Promise.all([enrichLoopsWithDisplay(rows), enrichLoopsWithDisplay(rows)]);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);

    // A later enrich with one new ride fetches only that ride/creator.
    await enrichLoopsWithDisplay([...rows, { id: "l3", creator_id: "u3" }]);
    const profileCalls = mocks.rpc.mock.calls.filter((c) => c[0] === "get_display_profiles");
    const countCalls = mocks.rpc.mock.calls.filter((c) => c[0] === "get_loop_member_counts");
    expect(profileCalls.at(-1)?.[1]).toEqual({ p_ids: ["u3"] });
    expect(countCalls.at(-1)?.[1]).toEqual({ p_loop_ids: ["l3"] });
  });

  it("does not cache RPC failures (next call retries)", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    expect((await fetchDisplayProfiles(["u9"])).get("u9")).toBeUndefined();
    mocks.rpc.mockResolvedValueOnce({
      data: [{ id: "u9", display_name: "Nine", avatar_url: null, is_student_verified: false }],
      error: null,
    });
    expect((await fetchDisplayProfiles(["u9"])).get("u9")?.display_name).toBe("Nine");
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
});
