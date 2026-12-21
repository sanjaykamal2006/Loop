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

  it("falls back to a profiles read when the RPC is missing (pre-migration)", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "function does not exist" } });
    mocks.from.mockReturnValue(
      tableChain([{ id: "u1", display_name: "Host", avatar_url: null, is_student_verified: null }])
    );
    const result = await fetchDisplayProfiles(["u1"]);
    expect(result.get("u1")?.display_name).toBe("Host");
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
    expect(enriched.creator).toEqual({ display_name: "Host One", avatar_url: "h.webp" });
    expect(enriched.member_count).toBe(3);
  });

  it("counts fallback rows when the counts RPC is missing", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "missing" } });
    mocks.from.mockReturnValue(tableChain([{ loop_id: "loop1" }, { loop_id: "loop1" }]));
    const counts = await fetchLoopMemberCounts(["loop1"]);
    expect(counts.get("loop1")).toBe(2);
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
