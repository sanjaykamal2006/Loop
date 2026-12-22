import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import type { Profile } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
  registerServiceWorker: vi.fn(),
  preloadAvatars: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: mocks.from,
    rpc: mocks.rpc,
    channel: mocks.channel,
    removeChannel: mocks.removeChannel,
  },
}));
vi.mock("@/lib/notifications", () => ({
  registerServiceWorker: mocks.registerServiceWorker,
}));
vi.mock("@/lib/imageOptimization", () => ({ preloadAvatars: mocks.preloadAvatars }));
const membership = vi.hoisted(() => {
  const state = {
    userLoops: [] as string[],
    joined: [] as string[],
    userLoopsRef: { current: [] as string[] },
    joinedRef: { current: [] as string[] },
    setUserLoops: (...args: unknown[]) => {
      void args;
    },
    setUserJoinedLoops: (...args: unknown[]) => {
      void args;
    },
    fetchUserMemberships: async () => {},
    joinLoop: async () => {},
    deleteLoop: async () => {},
    leaveLoop: async () => {},
  };
  state.setUserLoops = (updater: unknown) => {
    state.userLoops =
      typeof updater === "function"
        ? (updater as (prev: string[]) => string[])(state.userLoops)
        : (updater as string[]);
    state.userLoopsRef.current = state.userLoops;
  };
  state.setUserJoinedLoops = (updater: unknown) => {
    state.joined =
      typeof updater === "function"
        ? (updater as (prev: string[]) => string[])(state.joined)
        : (updater as string[]);
    state.joinedRef.current = state.joined;
  };
  return state;
});

vi.mock("@/lib/hooks/useLoopMemberships", () => ({
  useLoopMemberships: () => ({
    userJoinedLoops: membership.joined,
    setUserJoinedLoops: membership.setUserJoinedLoops,
    userLoops: membership.userLoops,
    setUserLoops: membership.setUserLoops,
    isJoining: false,
    isDeleting: false,
    fetchUserMemberships: membership.fetchUserMemberships,
    joinLoop: membership.joinLoop,
    deleteLoop: membership.deleteLoop,
    leaveLoop: membership.leaveLoop,
    userJoinedLoopsRef: membership.joinedRef,
    userLoopsRef: membership.userLoopsRef,
  }),
}));

import {
  useLoopDirectory,
  DIRECTORY_POLL_MS,
  DIRECTORY_POLL_JITTER_MS,
  UNREAD_POLL_MS,
} from "@/lib/hooks/useLoopDirectory";

const session = { user: { id: "user-1", email: "a@b.c" } } as unknown as Session;
const profile = { display_name: "Test", theme: "dark", gender: "male" } as Profile;

let loopsResponse: { data: unknown[]; error: unknown };
let profilesResponse: { data: unknown; error: unknown };

let lastQuery: any = null;
function makeQuery() {
  const q: any = {};
  q.select = vi.fn(() => q);
  q.or = vi.fn(() => q);
  q.in = vi.fn(() => q);
  q.gte = vi.fn(() => q);
  q.order = vi.fn(() => q);
  q.limit = vi.fn(() => q);
  q.range = vi.fn(() => q);
  q.eq = vi.fn(() => q);
  q.single = vi.fn(() => Promise.resolve(loopsResponse));
  q.maybeSingle = vi.fn(() => Promise.resolve(profilesResponse));
  q.then = (resolve: any, reject: any) => Promise.resolve(loopsResponse).then(resolve, reject);
  lastQuery = q;
  return q;
}

function makeLoop(overrides: Record<string, unknown>) {
  return {
    id: "loop",
    status: "open",
    creator_id: "other",
    departure_time: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    created_at: new Date().toISOString(),
    expires_at: null,
    is_female_only: false,
    loop_members: [{ count: 0 }],
    creator: { display_name: "Host", avatar_url: "https://x/avatar.png", reg_no: "23BCE1" },
    ...overrides,
  };
}

const stableProfileRef = { current: profile };
const stableFetchProfile = vi.fn(async () => {});
const stableSetView = vi.fn();
const stableSetSelectedLoop = vi.fn();
const stableSetChatSource = vi.fn();
const stableReconcileUnread = vi.fn(async () => {});

function renderDirectory(overrides: Record<string, unknown> = {}) {
  return renderHook(() =>
    useLoopDirectory({
      session,
      profile,
      profileRef: stableProfileRef,
      fetchProfile: stableFetchProfile,
      view: "home",
      setView: stableSetView,
      selectedLoop: null,
      setSelectedLoop: stableSetSelectedLoop,
      setChatSource: stableSetChatSource,
      reconcileUnread: stableReconcileUnread,
      ...overrides,
    })
  );
}

describe("useLoopDirectory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    loopsResponse = { data: [], error: null };
    profilesResponse = { data: null, error: null };
    membership.userLoops = [];
    membership.joined = [];
    mocks.from.mockImplementation(makeQuery);
    // Display-field RPCs (20261119): derive creator display + seat counts
    // from the mocked loop rows, like the real definer functions would.
    mocks.rpc.mockImplementation(async (name: string, args: any) => {
      const rows = (loopsResponse.data || []) as any[];
      if (name === "get_display_profiles") {
        return {
          data: (args.p_ids as string[]).map((id) => ({
            id,
            display_name: "Host",
            avatar_url: "https://x/avatar.png",
            is_student_verified: true,
          })),
          error: null,
        };
      }
      if (name === "get_loop_member_counts") {
        return {
          data: (args.p_loop_ids as string[]).map((loopId) => ({
            loop_id: loopId,
            member_count:
              rows.find((r) => r.id === loopId)?.loop_members?.[0]?.count ?? 0,
          })),
          error: null,
        };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    });
  });

  it("fetches, filters, formats, and caches active loops", async () => {
    loopsResponse = {
      data: [
        makeLoop({ id: "future", loop_members: [{ count: 3 }] }),
        makeLoop({
          id: "old",
          departure_time: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
        }),
        makeLoop({ id: "female", is_female_only: true }),
        makeLoop({
          id: "expired",
          expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
        }),
        makeLoop({ id: "mine", creator_id: "user-1", is_female_only: true }),
      ],
      error: null,
    };

    const { result } = renderDirectory();

    await waitFor(() => {
      expect(result.current.activeLoops.map((loop) => loop.id)).toEqual(["future", "mine"]);
    });
    expect(result.current.activeLoops[0].member_count).toBe(3);
    // Creator reg_no is not part of the feed payload anymore.
    expect((result.current.activeLoops[0].creator as unknown as {reg_no?:string} | undefined)?.reg_no).toBeUndefined();
    expect(lastQuery.select).toHaveBeenCalledWith(
      expect.not.stringContaining("reg_no")
    );
    expect(localStorage.getItem("loop_active_loops_cache")).toContain("future");
    expect(mocks.preloadAvatars).toHaveBeenCalled();
  });

  it("registers a newly created loop, persists memberships, and selects it", async () => {
    const setSelectedLoop = vi.fn();
    const { result } = renderDirectory({ setSelectedLoop });

    await waitFor(() => expect(mocks.from).toHaveBeenCalled());

    act(() => {
      result.current.registerCreatedLoop(
        makeLoop({ id: "created", creator_id: "user-1" }) as any
      );
    });

    expect(result.current.activeLoops.some((loop) => loop.id === "created")).toBe(true);
    expect(setSelectedLoop).toHaveBeenCalledWith(expect.objectContaining({ id: "created" }));
    expect(localStorage.getItem("loop_created_loops_user-1")).toContain("created");
    expect(localStorage.getItem("loop_joined_loops_user-1")).toContain("created");
  });

  it("skips redundant fetches inside the 15-second window unless forced", async () => {
    loopsResponse = { data: [makeLoop({ id: "one" })], error: null };
    const { result } = renderDirectory();
    await waitFor(() => expect(result.current.activeLoops).toHaveLength(1));

    const callsBefore = mocks.from.mock.calls.length;
    await act(async () => {
      await result.current.fetchLoops();
    });
    expect(mocks.from).toHaveBeenCalledTimes(callsBefore);

    await act(async () => {
      await result.current.fetchLoops(true);
    });
    expect(mocks.from.mock.calls.length).toBe(callsBefore + 1);
  });

  it("enters CreateView once profile is complete after a pending create", async () => {
    const { result } = renderDirectory({
      profile: { ...profile, reg_no: "22BCE1" } as Profile,
    });
    act(() => {
      result.current.setPendingAction({ type: "create" });
    });
    expect(stableSetView).toHaveBeenCalledWith("create");
  });

  it("reconciles unread with the server once memberships resolve", async () => {
    renderDirectory();
    await waitFor(() => expect(stableReconcileUnread).toHaveBeenCalled());
  });

  it("searchLoops returns ok status and expands campus aliases server-side", async () => {
    loopsResponse = { data: [makeLoop({ id: "hit" })], error: null };
    const { result } = renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());

    let res: Awaited<ReturnType<typeof result.current.searchLoops>> | undefined;
    await act(async () => {
      res = await result.current.searchLoops('bza*"');
    });
    expect(res?.status).toBe("ok");
    expect(res?.loops.map((l) => l.id)).toEqual(["hit"]);
    const orFilter = lastQuery.or.mock.calls.at(-1)[0] as string;
    expect(orFilter).toContain("destination.ilike.%Vijayawada Railway Station%");
    expect(orFilter).toContain("start_point.ilike.%bza%");
    expect(orFilter).not.toContain("*");
    expect(orFilter).not.toContain('"');
    expect(lastQuery.select).toHaveBeenCalledWith(expect.not.stringContaining("reg_no"));
    expect(lastQuery.limit).toHaveBeenCalledWith(50);
  });

  it("searchLoops reports truncated when the 50-row limit is hit", async () => {
    loopsResponse = {
      data: Array.from({ length: 50 }, (_, i) => makeLoop({ id: `hit-${i}` })),
      error: null,
    };
    const { result } = renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());
    let res: Awaited<ReturnType<typeof result.current.searchLoops>> | undefined;
    await act(async () => {
      res = await result.current.searchLoops("vijayawada");
    });
    expect(res?.status).toBe("truncated");
    expect(res?.loops).toHaveLength(50);
  });

  it("searchLoops reports error distinctly from no matches", async () => {
    loopsResponse = { data: [], error: { message: "boom" } };
    const { result } = renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());
    let res: Awaited<ReturnType<typeof result.current.searchLoops>> | undefined;
    await act(async () => {
      res = await result.current.searchLoops("vijayawada");
    });
    expect(res).toEqual({ loops: [], status: "error" });
  });

  it("cold-start cache drops departed/cancelled rides and legacy reg_no", async () => {
    const cached = [
      makeLoop({ id: "still-live" }),
      makeLoop({
        id: "departed",
        departure_time: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      }),
      makeLoop({ id: "cancelled", status: "cancelled" }),
    ];
    localStorage.setItem(
      "loop_active_loops_cache",
      JSON.stringify({ __owner: "user-1", v: cached, savedAt: Date.now() - 3600000 })
    );
    // Feed fetch hangs/fails so only the cache is on screen.
    loopsResponse = { data: [], error: { message: "offline" } };
    const { result } = renderDirectory();
    expect(result.current.activeLoops.map((l) => l.id)).toEqual(["still-live"]);
    expect((result.current.activeLoops[0].creator as unknown as {reg_no?:string} | undefined)?.reg_no).toBeUndefined();
    expect(result.current.loopsCacheSavedAt).toBeLessThan(Date.now());
    expect(result.current.lastLoopsFetchAt).toBeNull();
  });

  // --- Chat-only realtime: no channel here, tiered polling instead ---

  it("never opens a realtime channel, on any view", async () => {
    for (const view of ["home", "chat-list", "ride-details", "profile", "chat"] as const) {
      const { unmount } = renderDirectory({ view });
      await waitFor(() => expect(mocks.from).toHaveBeenCalled());
      unmount();
    }
    expect(mocks.channel).not.toHaveBeenCalled();
    expect(mocks.removeChannel).not.toHaveBeenCalled();
  });

  it("poll cadences keep worst-case delay at 30s", () => {
    expect(DIRECTORY_POLL_MS + DIRECTORY_POLL_JITTER_MS).toBe(30_000);
    expect(UNREAD_POLL_MS).toBe(25_000);
  });

  it("home feed polls at 25-30s and picks up new/cancelled rides", async () => {
    vi.useFakeTimers();
    try {
      loopsResponse = { data: [makeLoop({ id: "first" })], error: null };
      const { result } = renderDirectory();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.activeLoops.map((l) => l.id)).toEqual(["first"]);

      // Another student creates a ride; "first" is cancelled. The
      // next feed poll (25s + up to 5s jitter) reconciles both.
      loopsResponse = { data: [makeLoop({ id: "second" })], error: null };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(result.current.activeLoops.map((l) => l.id)).toEqual(["second"]);
      // Unread poll ticked too, with the local-alert flag on.
      expect(stableReconcileUnread).toHaveBeenCalledWith({ notifyNew: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("feed does not fast-poll inside a chat room; entering Home refreshes", async () => {
    vi.useFakeTimers();
    try {
      loopsResponse = { data: [makeLoop({ id: "first" })], error: null };
      const { result, rerender } = renderHook(
        ({ view }: { view: string }) =>
          useLoopDirectory({
            session,
            profile,
            profileRef: stableProfileRef,
            fetchProfile: stableFetchProfile,
            view: view as never,
            setView: stableSetView,
            selectedLoop: null,
            setSelectedLoop: stableSetSelectedLoop,
            setChatSource: stableSetChatSource,
            reconcileUnread: stableReconcileUnread,
          }),
        { initialProps: { view: "chat" } }
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const callsAfterMount = mocks.from.mock.calls.length;
      loopsResponse = { data: [makeLoop({ id: "second" })], error: null };
      // A minute inside the chat: no feed queries at all.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(mocks.from.mock.calls.length).toBe(callsAfterMount);
      expect(result.current.activeLoops.map((l) => l.id)).toEqual(["first"]);

      // Leaving the chat for Home refreshes immediately (stale > 15s).
      await act(async () => {
        rerender({ view: "home" });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.activeLoops.map((l) => l.id)).toEqual(["second"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hidden tab polls nothing; returning force-refreshes feed + unread", async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => visibility === "hidden",
    });
    try {
      loopsResponse = { data: [makeLoop({ id: "first" })], error: null };
      const { result } = renderDirectory();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.activeLoops).toHaveLength(1);

      visibility = "hidden";
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const callsBeforeHide = mocks.from.mock.calls.length;
      loopsResponse = { data: [makeLoop({ id: "second" })], error: null };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300_000);
      });
      expect(mocks.from.mock.calls.length).toBe(callsBeforeHide);
      expect(result.current.activeLoops.map((l) => l.id)).toEqual(["first"]);

      visibility = "visible";
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.activeLoops.map((l) => l.id)).toEqual(["second"]);
      // Return refresh must not raise the local message alert.
      expect(stableReconcileUnread).toHaveBeenLastCalledWith();
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
      delete (document as unknown as Record<string, unknown>).hidden;
      vi.useRealTimers();
    }
  });
});
