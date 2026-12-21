import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  selectResult: { data: { phone_shared: false } as unknown, error: null as unknown },
  updateResult: { data: [{ phone_shared: true }] as unknown, error: null as unknown },
  updatePayloads: [] as unknown[],
  eqCalls: [] as [string, string][],
  rpcResult: { data: true as unknown, error: null as unknown },
  rpcCalls: [] as [string, unknown][],
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: vi.fn((name: string, args: unknown) => {
      db.rpcCalls.push([name, args]);
      return Promise.resolve(db.rpcResult);
    }),
    from: vi.fn(() => ({
      select: vi.fn(() => {
        const chain: Record<string, unknown> = {};
        chain.eq = vi.fn((col: string, val: string) => {
          db.eqCalls.push([col, val]);
          return chain;
        });
        chain.maybeSingle = vi.fn(() => Promise.resolve(db.selectResult));
        return chain;
      }),
      update: vi.fn((payload: unknown) => {
        db.updatePayloads.push(payload);
        const chain: Record<string, unknown> = {};
        chain.eq = vi.fn((col: string, val: string) => {
          db.eqCalls.push([col, val]);
          return chain;
        });
        chain.select = vi.fn(() => Promise.resolve(db.updateResult));
        return chain;
      }),
    })),
  },
}));

import {
  PHONE_NOT_SHARED_PLACEHOLDER,
  PHONE_PLACEHOLDER,
  fetchOwnPhoneShared,
  isWithinPhoneRevealWindow,
  phonePlaceholderText,
  setOwnPhoneShared,
} from "@/lib/phoneSharing";

const DEPARTURE = "2026-12-22T10:00:00.000Z";
const departureMs = new Date(DEPARTURE).getTime();

describe("phone reveal window / placeholder logic", () => {
  it("window opens exactly 2h before departure, not earlier", () => {
    expect(isWithinPhoneRevealWindow(DEPARTURE, departureMs - 2 * 3600_000 - 1)).toBe(false);
    expect(isWithinPhoneRevealWindow(DEPARTURE, departureMs - 2 * 3600_000)).toBe(true);
    expect(isWithinPhoneRevealWindow(DEPARTURE, departureMs + 3600_000)).toBe(true);
    expect(isWithinPhoneRevealWindow(null)).toBe(false);
    expect(isWithinPhoneRevealWindow("not-a-date")).toBe(false);
  });

  it("no placeholder when the DB returned a number", () => {
    expect(
      phonePlaceholderText({ phone: "9876543210", departureTime: DEPARTURE, viewerShared: false })
    ).toBeNull();
  });

  it("before 2h: honest placeholder even for a sharer", () => {
    expect(
      phonePlaceholderText({
        phone: null,
        departureTime: DEPARTURE,
        viewerShared: true,
        nowMs: departureMs - 3 * 3600_000,
      })
    ).toBe(PHONE_PLACEHOLDER);
    expect(PHONE_PLACEHOLDER).toBe(
      "Numbers appear 2h before departure for members who share"
    );
  });

  it("non-sharer inside the window still gets the consent placeholder", () => {
    for (const viewerShared of [false, null, undefined]) {
      expect(
        phonePlaceholderText({
          phone: "",
          departureTime: DEPARTURE,
          viewerShared,
          nowMs: departureMs - 3600_000,
        })
      ).toBe(PHONE_PLACEHOLDER);
    }
  });

  it("sharer inside the window with no number: member hasn't shared", () => {
    expect(
      phonePlaceholderText({
        phone: null,
        departureTime: DEPARTURE,
        viewerShared: true,
        nowMs: departureMs - 3600_000,
      })
    ).toBe(PHONE_NOT_SHARED_PLACEHOLDER);
  });
});

describe("own-row read/write", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.selectResult = { data: { phone_shared: false }, error: null };
    db.updateResult = { data: [{ phone_shared: true }], error: null };
    db.updatePayloads = [];
    db.eqCalls = [];
    db.rpcResult = { data: true, error: null };
    db.rpcCalls = [];
  });

  it("fetch reads only the caller's own loop_members row, default off", async () => {
    const result = await fetchOwnPhoneShared("loop-1", "user-1");
    expect(result).toEqual({ shared: false, error: null });
    expect(db.eqCalls).toEqual([
      ["loop_id", "loop-1"],
      ["user_id", "user-1"],
    ]);
  });

  it("fetch with no membership row reads as off (consent never given)", async () => {
    db.selectResult = { data: null, error: null };
    const result = await fetchOwnPhoneShared("loop-1", "user-1");
    expect(result).toEqual({ shared: false, error: null });
  });

  it("toggle writes via set_loop_phone_sharing for this ride only", async () => {
    const result = await setOwnPhoneShared("loop-1", "user-1", true);
    expect(result).toEqual({ shared: true, error: null });
    expect(db.rpcCalls).toEqual([
      ["set_loop_phone_sharing", { p_loop_id: "loop-1", p_shared: true }],
    ]);
    expect(db.updatePayloads).toEqual([]);
  });

  it("RPC rejection for a non-member surfaces honestly", async () => {
    db.rpcResult = { data: null, error: { message: "You are not a member of this ride." } };
    const result = await setOwnPhoneShared("loop-1", "user-1", true);
    expect(result.shared).toBeNull();
    expect(result.error).toMatch(/not listed as a member/);
    expect(db.updatePayloads).toEqual([]);
  });

  it("pre-migration RPC absence falls back to the own-row update", async () => {
    db.rpcResult = {
      data: null,
      error: { message: "function set_loop_phone_sharing does not exist" },
    };
    const result = await setOwnPhoneShared("loop-1", "user-1", true);
    expect(result).toEqual({ shared: true, error: null });
    expect(db.updatePayloads).toEqual([{ phone_shared: true }]);
    expect(db.eqCalls).toEqual([
      ["loop_id", "loop-1"],
      ["user_id", "user-1"],
    ]);
  });

  it("0 updated rows on the fallback is a failure, never a silent success", async () => {
    db.rpcResult = { data: null, error: { message: "set_loop_phone_sharing not found" } };
    db.updateResult = { data: [], error: null };
    const result = await setOwnPhoneShared("loop-1", "user-1", true);
    expect(result.shared).toBeNull();
    expect(result.error).toMatch(/not listed as a member/);
  });

  it("DB error surfaces honestly", async () => {
    db.rpcResult = { data: null, error: { message: "rls denied" } };
    const result = await setOwnPhoneShared("loop-1", "user-1", false);
    expect(result.shared).toBeNull();
    expect(result.error).toMatch(/Couldn't update/);
  });
});
