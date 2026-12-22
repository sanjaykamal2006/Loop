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
  sendLocalNotification: vi.fn(),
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
  sendLocalNotification: mocks.sendLocalNotification,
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

import { useLoopDirectory } from "@/lib/hooks/useLoopDirectory";

const session = { user: { id: "user-1", email: "a@b.c" } } as unknown as Session;
const profile = { display_name: "Test", theme: "dark", gender: "male" } as Profile;

let loopsResponse: { data: unknown[]; error: unknown };
let profilesResponse: { data: unknown; error: unknown };
let channelHandlers: ((payload: any) => void)[];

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
const stableSetSelectedLoopState = vi.fn();
const stableSetChatSource = vi.fn();
const stableSetUnreadLoopIds = vi.fn();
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
      setSelectedLoopState: stableSetSelectedLoopState,
      setChatSource: stableSetChatSource,
      setUnreadLoopIds: stableSetUnreadLoopIds,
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
    channelHandlers = [];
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
    const channel: any = {
      on: vi.fn((_event: string, _filter: unknown, handler: (payload: any) => void) => {
        channelHandlers.push(handler);
        return channel;
      }),
      subscribe: vi.fn(() => channel),
    };
    mocks.channel.mockReturnValue(channel);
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

  it("removes cancelled loops from the realtime UPDATE stream", async () => {
    loopsResponse = {
      data: [makeLoop({ id: "future" }), makeLoop({ id: "second" })],
      error: null,
    };
    const { result } = renderDirectory();

    await waitFor(() => expect(result.current.activeLoops).toHaveLength(2));

    const updateHandler = channelHandlers[1];
    act(() => {
      updateHandler({ new: { id: "future", status: "cancelled" } });
    });

    expect(result.current.activeLoops.map((loop) => loop.id)).toEqual(["second"]);
  });

  it("badges unread when a message lands in one of my rides while elsewhere", async () => {
    membership.joined = ["loop-x"];
    membership.joinedRef.current = ["loop-x"];
    profilesResponse = { data: { display_name: "Asha" }, error: null };

    const { result } = renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());

    const messagesHandler = channelHandlers[5]; // messages INSERT handler (last registered)
    await act(async () => {
      await messagesHandler({
        new: {
          id: "m-1",
          loop_id: "loop-x",
          user_id: "sender-9",
          content: "bus leaves in 5",
          created_at: new Date().toISOString(),
        },
      });
    });

    expect(stableSetUnreadLoopIds).toHaveBeenCalledTimes(1);
    const updater = stableSetUnreadLoopIds.mock.calls.at(-1)![0] as (prev: string[]) => string[];
    expect(typeof updater).toBe("function");
    expect(updater(["existing"])).toEqual(["existing", "loop-x"]);
    // Lock-screen safe: generic text only — no sender name, no message body.
    expect(mocks.sendLocalNotification).toHaveBeenCalledWith(
      "New message in your ride chat",
      expect.objectContaining({ body: "Open LOOP to read it.", tag: "loop-msg-loop-x" }),
      "user-1"
    );
    const notifArgs = JSON.stringify(mocks.sendLocalNotification.mock.calls);
    expect(notifArgs).not.toContain("Asha");
    expect(notifArgs).not.toContain("bus leaves in 5");
  });

  it("does not badge the chat the user is currently viewing", async () => {
    membership.joined = ["loop-x"];
    membership.joinedRef.current = ["loop-x"];

    renderDirectory({
      view: "chat",
      selectedLoop: makeLoop({ id: "loop-x" }) as any,
    });
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());

    const messagesHandler = channelHandlers[5];
    await act(async () => {
      await messagesHandler({
        new: {
          id: "m-2",
          loop_id: "loop-x",
          user_id: "sender-9",
          content: "hi",
          created_at: new Date().toISOString(),
        },
      });
    });

    expect(stableSetUnreadLoopIds).not.toHaveBeenCalled();
    expect(mocks.sendLocalNotification).not.toHaveBeenCalled();
  });

  it("ignores own messages and messages for rides the user is not in", async () => {
    membership.joined = ["loop-mine"];
    membership.joinedRef.current = ["loop-mine"];
    renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());

    const messagesHandler = channelHandlers[5];
    await act(async () => {
      await messagesHandler({
        new: {
          id: "m-3",
          loop_id: "loop-mine",
          user_id: "user-1",
          content: "my own message",
          created_at: new Date().toISOString(),
        },
      });
      await messagesHandler({
        new: {
          id: "m-4",
          loop_id: "not-a-member",
          user_id: "someone-else",
          content: "stray event",
          created_at: new Date().toISOString(),
        },
      });
    });

    expect(stableSetUnreadLoopIds).not.toHaveBeenCalled();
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

  it("coalesces a burst of realtime ride INSERTs into one batched enrichment", async () => {
    const { result } = renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());
    mocks.from.mockClear();
    mocks.rpc.mockClear();

    const insertHandler = channelHandlers[0];
    act(() => {
      for (const id of ["burst-1", "burst-2", "burst-3"]) {
        insertHandler({ new: makeLoop({ id, creator_id: `host-${id}` }) });
      }
      // Duplicate event for the same ride dedupes by id.
      insertHandler({ new: makeLoop({ id: "burst-1", creator_id: "host-burst-1" }) });
    });

    // Nothing queries immediately: no select-by-id, no per-ride RPCs.
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(result.current.activeLoops).toHaveLength(0);

    // One delayed flush enriches the whole burst: exactly the two
    // display RPCs, once each, however many rides landed.
    await waitFor(
      () => expect(result.current.activeLoops).toHaveLength(3),
      { timeout: 4000 }
    );
    expect(mocks.from).not.toHaveBeenCalled();
    const rpcNames = mocks.rpc.mock.calls.map((c: unknown[]) => c[0]);
    expect(rpcNames.sort()).toEqual([
      "get_display_profiles",
      "get_loop_member_counts",
    ]);
    const countsCall = mocks.rpc.mock.calls.find(
      (c: unknown[]) => c[0] === "get_loop_member_counts"
    )!;
    expect(
      (countsCall[1] as { p_loop_ids: string[] }).p_loop_ids.sort()
    ).toEqual(["burst-1", "burst-2", "burst-3"]);
    expect(result.current.activeLoops[0].creator?.display_name).toBe("Host");
  });

  it("a ride cancelled while its INSERT flush is pending never appears", async () => {
    const { result } = renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());
    mocks.rpc.mockClear();

    act(() => {
      channelHandlers[0]({ new: makeLoop({ id: "doomed", creator_id: "host-x" }) });
      channelHandlers[1]({ new: { id: "doomed", status: "cancelled" } });
    });

    // Past the max flush delay (800ms + 1200ms jitter).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2300));
    });
    expect(result.current.activeLoops.map((l) => l.id)).not.toContain("doomed");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("drops the INSERT flush while hidden and refreshes on return", async () => {
    const { result } = renderDirectory();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());
    mocks.from.mockClear();
    mocks.rpc.mockClear();

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });
    try {
      act(() => {
        channelHandlers[0]({
          new: makeLoop({ id: "hidden-ride", creator_id: "host-y" }),
        });
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 2300));
      });
      // No queries for a screen nobody is looking at.
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(result.current.activeLoops).toHaveLength(0);
    } finally {
      delete (document as unknown as Record<string, unknown>).hidden;
    }

    // Returning to the tab force-refreshes the feed, ride included.
    loopsResponse = {
      data: [makeLoop({ id: "hidden-ride", creator_id: "host-y" })],
      error: null,
    };
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() =>
      expect(result.current.activeLoops.map((l) => l.id)).toContain("hidden-ride")
    );
  });
});
