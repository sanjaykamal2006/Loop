import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import { useChatRoom } from "@/components/chat/useChatRoom";
import type { Loop, Profile } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
  getChannels: vi.fn(() => [] as unknown[]),
  realtimeDisconnect: vi.fn(async () => "ok"),
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: mocks.from,
    channel: mocks.channel,
    removeChannel: mocks.removeChannel,
    getChannels: mocks.getChannels,
    realtime: { disconnect: mocks.realtimeDisconnect },
    rpc: mocks.rpc,
  },
}));

vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

// Per-target canned responses; tests mutate these between awaits.
let messagesResponse: { data: unknown; error: unknown };
let insertSingleResponse: { data: unknown; error: unknown };
let updateResult: { data: unknown; error: unknown };
let deleteResult: { data: unknown; error: unknown };
let orFilters: string[] = [];

const PAGE = 25;

function makeMsgRows(n: number, prefix = "db") {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${i}`,
    loop_id: "loop-1",
    user_id: i % 2 === 0 ? "u1" : "u2",
    content: `msg ${prefix}-${i}`,
    // Supabase replies newest-first (DESC by created_at); the hook reverses
    // into chronological order, so i=0 must be the newest row.
    created_at: new Date(Date.now() - (i + 1) * 60000).toISOString(),
    edited_at: null,
    reactions: {},
    profiles: { display_name: i % 2 === 0 ? "Sanjay" : "Alex", avatar_url: null },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();

  messagesResponse = { data: makeMsgRows(2, "init"), error: null };
  insertSingleResponse = { data: null, error: null };
  updateResult = { data: null, error: null };
  deleteResult = { data: null, error: null };
  orFilters = [];

  mocks.rpc.mockResolvedValue({ data: [], error: null });
  mocks.removeChannel.mockResolvedValue("ok");
  mocks.getChannels.mockReturnValue([]);
  mocks.realtimeDisconnect.mockResolvedValue("ok");

  const channel: any = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  mocks.channel.mockReturnValue(channel);

  mocks.from.mockImplementation((table: string) => {
    const q: any = {
      select: vi.fn(() => q),
      eq: vi.fn(() => q),
      in: vi.fn(() => q),
      lt: vi.fn(() => q),
      or: vi.fn((filter: string) => { orFilters.push(filter); return q; }),
      order: vi.fn(() => q),
      update: vi.fn(() => q),
      delete: vi.fn(() => q),
      insert: vi.fn(() => q),
      limit: vi.fn(() => {
        if (table === "messages") return Promise.resolve(messagesResponse);
        return Promise.resolve({ data: [], error: null });
      }),
      single: vi.fn(() =>
        table === "loops"
          ? Promise.resolve({ data: { id: "loop-9", status: "open" }, error: null })
          : Promise.resolve(insertSingleResponse)
      ),
      maybeSingle: vi.fn(() => Promise.resolve({ data: null, error: null })),
      then: (resolve: any, reject: any) => {
        if (table === "loop_members") return Promise.resolve({ data: [{ user_id: "u1" }], error: null }).then(resolve, reject);
        if (table === "profiles") return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        if (table === "emergency_contacts") return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        return Promise.resolve({ data: [], error: null }).then(resolve, reject);
      },
    };
    if (table === "messages") {
      q.update = vi.fn(() => ({
        eq: vi.fn(() => ({
          select: vi.fn(() => Promise.resolve(updateResult)),
        })),
      }));
      q.delete = vi.fn(() => ({
        eq: vi.fn(() => ({
          select: vi.fn(() => Promise.resolve(deleteResult)),
        })),
      }));
      q.insert = vi.fn(() => q); // terminates at select().single() below
    }
    return q;
  });
});

afterEach(() => {
  delete (navigator as any).geolocation;
  delete (navigator as any).share;
  vi.restoreAllMocks();
});

const session = { user: { id: "u1" } } as unknown as Session;

const profile: Profile = {
  display_name: "Sanjay",
  avatar_url: null,
  reg_no: "24MIC7130",
  gender: "male",
  bio: "",
  phone_number: "9123456780",
  is_student_verified: true,
  theme: "dark",
} as unknown as Profile;

const selectedLoop: Loop = {
  id: "loop-1",
  creator_id: "u2",
  start_point: "VIT-AP Main Gate",
  destination: "Vijayawada Station",
  departure_time: new Date(Date.now() + 3600000).toISOString(),
  participants_limit: 4,
  member_count: 2,
  status: "open",
} as unknown as Loop;

// Stable identities across re-renders: fresh array literals would give
// useChatRoster's useCallback a new identity per render and re-run the mount
// effect forever.
const joinedLoops = ["loop-1"];
const createdLoops: string[] = [];
const activeLoopsList = [selectedLoop];
const stableSetView = vi.fn();
const stableSetSelectedLoop = vi.fn();

function renderRoom(overrides: Record<string, unknown> = {}) {
  return renderHook(() =>
    useChatRoom({
      session,
      selectedLoop,
      setSelectedLoop: stableSetSelectedLoop,
      profile,
      userJoinedLoops: joinedLoops,
      userLoops: createdLoops,
      activeLoops: activeLoopsList,
      setView: stableSetView,
      ...overrides,
    })
  );
}

describe("useChatRoom", () => {
  it("fetches messages and members on mount and exposes them", async () => {
    const { result } = renderRoom();

    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    expect(mocks.from).toHaveBeenCalledWith("messages");
    expect(mocks.from).toHaveBeenCalledWith("loop_members");
    // Per-user localStorage cache is populated (scoped key, never the raw id).
    expect(localStorage.getItem("loop_messages_u1_loop-1")).toContain("init-1");
  });

  it("starts empty and skips fetches when no loop is selected", () => {
    const { result } = renderRoom({ selectedLoop: null });

    expect(result.current.messages).toEqual([]);
    expect(mocks.from).not.toHaveBeenCalledWith("messages");
  });

  it("skips the insert entirely for empty input", async () => {
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      result.current.handleInputChange({ target: { value: "   " } } as React.ChangeEvent<HTMLInputElement>);
      await result.current.sendMessage();
    });

    // Guard path: the draft is never cleared and no write leaves the client.
    expect(result.current.newMessage).toBe("   ");
    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0"]);
  });

  it("loadMoreMessages dedupes by id when the page overlaps loaded messages", async () => {
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.loadMoreMessages();
    });

    // Same canned fixture ids merge into the loaded set — no duplicates.
    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0"]);
    expect(result.current.isLoadingMore).toBe(false);
    // Keyset cursor on (created_at, id), not a bare created_at <.
    expect(orFilters.at(-1)).toContain("created_at.lt.");
    expect(orFilters.at(-1)).toContain("id.lt.init-1");
  });

  it("loadMoreMessages failure toasts and keeps hasMoreMessages", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    messagesResponse = { data: makeMsgRows(PAGE, "page"), error: null };
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(PAGE));
    expect(result.current.hasMoreMessages).toBe(true);

    messagesResponse = { data: null, error: { message: "boom" } };
    await act(async () => {
      await result.current.loadMoreMessages();
    });

    expect(toast.error).toHaveBeenCalledWith("Couldn't load older messages. Please try again.");
    expect(result.current.hasMoreMessages).toBe(true);
    expect(result.current.messages).toHaveLength(PAGE);
  });

  it("edit that updates 0 rows reports failure and keeps original text", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    updateResult = { data: [], error: null };
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      result.current.setEditingMsgId("init-0");
      result.current.setEditingContent("edited text");
    });
    await act(async () => {
      await result.current.saveEditMessage();
    });

    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Failed to edit message"));
    expect(result.current.messages.find((m) => m.id === "init-0")?.content).toBe("msg init-0");
    expect(result.current.editingMsgId).toBe("init-0");
  });

  it("cancelled ride chat is read-only and send is blocked honestly", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    const cancelled = { ...selectedLoop, status: "cancelled" } as Loop;
    const { result } = renderRoom({ selectedLoop: cancelled });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(result.current.chatReadOnly).toContain("cancelled");

    await act(async () => {
      result.current.handleInputChange({ target: { value: "hello?" } } as React.ChangeEvent<HTMLInputElement>);
    });
    await act(async () => {
      await result.current.sendMessage();
    });
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("chat is closed"));
    expect(result.current.messages).toHaveLength(2);
  });

  it("sends a text message: optimistic row is swapped for the DB row", async () => {
    insertSingleResponse = {
      data: { id: "db-real", loop_id: "loop-1", user_id: "u1", content: "hello", created_at: "2026-10-20T09:00:00Z", reactions: {} },
      error: null,
    };
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      result.current.handleInputChange({ target: { value: "hello" } } as React.ChangeEvent<HTMLInputElement>);
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0", "db-real"]);
    expect(result.current.messages.at(-1)?.content).toBe("hello");
    expect(result.current.newMessage).toBe(""); // input cleared
    expect(localStorage.getItem("loop_messages_u1_loop-1")).toContain("db-real");
  });

  it("restores the draft and toasts the server error when the insert fails", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    insertSingleResponse = { data: null, error: { message: "Too many messages" } };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      result.current.handleInputChange({ target: { value: "draft text" } } as React.ChangeEvent<HTMLInputElement>);
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(toast.error).toHaveBeenCalledWith("Too many messages");
    expect(result.current.newMessage).toBe("draft text"); // draft restored
    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0"]); // optimistic removed
  });

  it("shares a location via the shared writer and settles the DB row", async () => {
    insertSingleResponse = {
      data: { id: "db-loc", loop_id: "loop-1", user_id: "u1", content: "Location shared: https://maps.google.com/maps?q=16.5,80.6", created_at: "2026-10-20T09:05:00Z", reactions: {} },
      error: null,
    };
    (navigator as any).geolocation = {
      getCurrentPosition: (ok: (p: { coords: { latitude: number; longitude: number } }) => void) =>
        ok({ coords: { latitude: 16.5, longitude: 80.6 } }),
    };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.handleShareLocation();
    });

    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0", "db-loc"]);
    expect(result.current.messages.at(-1)?.content).toContain("maps.google.com");
    expect(result.current.isSharingLocation).toBe(false);
  });

  it("surfaces a non-denied geolocation failure as a friendly toast", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    (navigator as any).geolocation = {
      getCurrentPosition: (_ok: unknown, fail: (e: { code: number; message: string }) => void) =>
        fail({ code: 2, message: "Position unavailable" }),
    };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.handleShareLocation();
    });

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't get your location. Check GPS is on and try again."
    );
    expect(result.current.locationDenied).toBe(false);
    expect(result.current.messages).toHaveLength(2);
  });

  it("denied location raises the help banner state, and Retry re-asks and shares", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    insertSingleResponse = {
      data: { id: "db-loc2", loop_id: "loop-1", user_id: "u1", content: "Location shared: https://maps.google.com/maps?q=16.5,80.6", created_at: "2026-10-20T09:05:00Z", reactions: {} },
      error: null,
    };
    let calls = 0;
    (navigator as any).geolocation = {
      getCurrentPosition: (
        ok: (p: { coords: { latitude: number; longitude: number } }) => void,
        fail: (e: { code: number; message: string }) => void
      ) => {
        calls += 1;
        // First press: browser has location blocked for the site.
        // Retry (after the user allows it in settings): succeeds.
        if (calls === 1) fail({ code: 1, message: "User denied Geolocation" });
        else ok({ coords: { latitude: 16.5, longitude: 80.6 } });
      },
    };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.handleShareLocation();
    });

    // No raw browser error toast; banner state instead.
    expect(result.current.locationDenied).toBe(true);
    expect(result.current.isSharingLocation).toBe(false);
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringContaining("User denied")
    );
    expect(result.current.messages).toHaveLength(2);

    // Pressing again (banner Retry / share icon) re-asks fresh.
    await act(async () => {
      await result.current.handleShareLocation();
    });

    expect(calls).toBe(2);
    expect(result.current.locationDenied).toBe(false);
    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0", "db-loc2"]);
    expect(result.current.isSharingLocation).toBe(false);
  });

  it("toasts an explanation when geolocation is unsupported", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    (navigator as any).geolocation = undefined;

    const { result } = renderRoom();
    await act(async () => {
      await result.current.handleShareLocation();
    });

    expect(toast.error).toHaveBeenCalledWith("Geolocation is not supported by your browser");
  });

  it("skips the save when no message is being edited", async () => {
    updateResult = { data: null, error: null };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.saveEditMessage(); // editingMsgId is null → guard
    });

    expect(result.current.messages.find((m) => m.id === "init-0")?.content).toBe("msg init-0");
  });

  it("saves an edit and clears the editing state", async () => {
    updateResult = { data: [{ id: "init-0" }], error: null };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      result.current.setEditingMsgId("init-0");
      result.current.setEditingContent("edited text");
    });
    await act(async () => {
      await result.current.saveEditMessage();
    });

    const edited = result.current.messages.find((m) => m.id === "init-0");
    expect(edited?.content).toBe("edited text");
    expect(edited?.edited_at).toBeTruthy();
    expect(result.current.editingMsgId).toBeNull();
  });

  it("deletes a message after the DB confirms a deleted row", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    deleteResult = { data: [{ id: "init-0" }], error: null };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.deleteMessage("init-0");
    });

    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1"]);
    expect(toast.success).toHaveBeenCalledWith("Message deleted");
  });

  it("keeps the message visible with an error toast when nothing was deleted", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    deleteResult = { data: [], error: null };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.deleteMessage("init-1");
    });

    expect(result.current.messages).toHaveLength(2);
    expect(toast.error).toHaveBeenCalledWith("Failed to delete message");
  });

  it("loads an older page when more history exists", async () => {
    messagesResponse = { data: makeMsgRows(PAGE, "page"), error: null };

    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(PAGE));
    expect(result.current.hasMoreMessages).toBe(true);

    messagesResponse = { data: makeMsgRows(3, "older").map((m) => ({ ...m, created_at: "2026-09-01T00:00:00Z" })), error: null };
    await act(async () => {
      await result.current.loadMoreMessages();
    });

    expect(result.current.messages).toHaveLength(PAGE + 3);
    expect(result.current.messages[0].id).toMatch(/^older-/); // older page prepended
    expect(result.current.isLoadingMore).toBe(false);
  });

  it("shares the ride via the native share sheet when available", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    (navigator as any).share = share;

    const { result } = renderRoom();
    await act(async () => {
      result.current.handleShare();
    });

    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0].text).toContain("VIT-AP Main Gate -> Vijayawada Station");
    // Invite link to this exact ride, not the bare homepage.
    expect(share.mock.calls[0][0].url).toContain("/?loop=");
    expect(share.mock.calls[0][0].text).toContain("/?loop=");
  });

  it("falls back to the clipboard with a confirmation toast", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    const writeText = vi.fn();
    delete (navigator as any).share;
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const { result } = renderRoom();
    await act(async () => {
      result.current.handleShare();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    // The copied text is the invite link to this exact ride.
    expect(writeText.mock.calls[0][0]).toMatch(/\/\?loop=[^\s]+$/);
    expect(toast.success).toHaveBeenCalledWith(
      "Ride link copied — signed-in eligible Loop members who open it land on this ride."
    );
    delete (navigator as any).clipboard;
  });

  it("after a message lands, fires the generic chat push with only the loopId", async () => {
    insertSingleResponse = {
      data: { id: "db-real", loop_id: "loop-1", user_id: "u1", content: "secret meetup spot", created_at: "2026-10-20T09:00:00Z", reactions: {} },
      error: null,
    };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    const authedSession = { user: { id: "u1" }, access_token: "token-1" } as unknown as Session;
    const { result } = renderRoom({ session: authedSession });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      result.current.handleInputChange({ target: { value: "secret meetup spot" } } as React.ChangeEvent<HTMLInputElement>);
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0", "db-real"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/push/notify-chat");
    // Only the ride is named: no message text, no sender, no recipients.
    expect(JSON.parse(init.body)).toEqual({ loopId: "loop-1" });
    expect(init.body).not.toContain("secret");
    vi.unstubAllGlobals();
  });

  it("chat push failure never blocks or undoes sending the message", async () => {
    insertSingleResponse = {
      data: { id: "db-real", loop_id: "loop-1", user_id: "u1", content: "hello", created_at: "2026-10-20T09:00:00Z", reactions: {} },
      error: null,
    };
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("push down")));
    const authedSession = { user: { id: "u1" }, access_token: "token-1" } as unknown as Session;
    const { result } = renderRoom({ session: authedSession });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      result.current.handleInputChange({ target: { value: "hello" } } as React.ChangeEvent<HTMLInputElement>);
    });
    await act(async () => {
      await result.current.sendMessage();
    });

    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1", "init-0", "db-real"]);
    expect(result.current.newMessage).toBe("");
    vi.unstubAllGlobals();
  });

  it("refetch reconciles a deleted message out of state and localStorage cache", async () => {
    const handlers: Array<(payload: unknown) => void> = [];
    mocks.channel.mockImplementation(() => {
      const ch: any = {
        on: vi.fn((_e: string, _f: unknown, cb: (payload: unknown) => void) => {
          handlers.push(cb);
          return ch;
        }),
        subscribe: vi.fn().mockReturnThis(),
      };
      return ch;
    });
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(localStorage.getItem("loop_messages_u1_loop-1")).toContain("init-1");

    // init-1 deleted on the server; the next refetch returns only init-0.
    // The reconcile refetch is coalesced/delayed (1.2-2s), not instant.
    messagesResponse = { data: makeMsgRows(1, "init"), error: null };
    await act(async () => {
      handlers[0]({ eventType: "UPDATE", new: {}, old: {} });
    });
    await waitFor(
      () => expect(result.current.messages.map((m) => m.id)).toEqual(["init-0"]),
      { timeout: 4000 }
    );
    expect(localStorage.getItem("loop_messages_u1_loop-1")).not.toContain("init-1");
  });

  it("realtime DELETE purges a location pin live from state and cache", async () => {
    const handlers: Array<(payload: unknown) => void> = [];
    mocks.channel.mockImplementation(() => {
      const ch: any = {
        on: vi.fn((_e: string, _f: unknown, cb: (payload: unknown) => void) => {
          handlers.push(cb);
          return ch;
        }),
        subscribe: vi.fn().mockReturnThis(),
      };
      return ch;
    });
    messagesResponse = {
      data: [
        {
          id: "pin-1", loop_id: "loop-1", user_id: "u2",
          content: "Location shared: https://maps.google.com/maps?q=16.5,80.6",
          created_at: new Date(Date.now() - 60000).toISOString(),
          edited_at: null, reactions: {}, profiles: { display_name: "Alex" },
        },
        {
          id: "keep-1", loop_id: "loop-1", user_id: "u1", content: "see you there",
          created_at: new Date(Date.now() - 120000).toISOString(),
          edited_at: null, reactions: {}, profiles: { display_name: "Sanjay" },
        },
      ],
      error: null,
    };
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(localStorage.getItem("loop_messages_u1_loop-1")).toContain("pin-1");

    messagesResponse = {
      data: [
        {
          id: "keep-1", loop_id: "loop-1", user_id: "u1", content: "see you there",
          created_at: new Date(Date.now() - 120000).toISOString(),
          edited_at: null, reactions: {}, profiles: { display_name: "Sanjay" },
        },
      ],
      error: null,
    };
    await act(async () => {
      handlers[0]({ eventType: "DELETE", new: {}, old: { id: "pin-1" } });
    });
    await waitFor(() =>
      expect(result.current.messages.map((m) => m.id)).toEqual(["keep-1"])
    );
    expect(localStorage.getItem("loop_messages_u1_loop-1")).not.toContain("pin-1");
    expect(localStorage.getItem("loop_messages_u1_loop-1")).not.toContain("maps.google.com");
  });

  it("own delete purges the localStorage cache, not just state", async () => {
    deleteResult = { data: [{ id: "init-0" }], error: null };
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(localStorage.getItem("loop_messages_u1_loop-1")).toContain("init-0");
    await act(async () => {
      await result.current.deleteMessage("init-0");
    });
    expect(result.current.messages.map((m) => m.id)).toEqual(["init-1"]);
    expect(localStorage.getItem("loop_messages_u1_loop-1")).not.toContain("init-0");
  });

  it("fallback poll only queries while realtime is disconnected", async () => {
    // Free-plan squeeze: realtime delivers messages live, so the
    // fallback must cost 0 queries/min while subscribed, resume
    // within ~60s when the socket drops, and refresh immediately on
    // disconnect / reconnect / return-to-tab.
    let statusCb: ((status: string) => void) | null = null;
    mocks.channel.mockImplementation(() => {
      const ch: any = {
        on: vi.fn().mockReturnThis(),
        subscribe: vi.fn((cb: (status: string) => void) => {
          statusCb = cb;
          return ch;
        }),
      };
      return ch;
    });
    const messageQueries = () =>
      mocks.from.mock.calls.filter((c: unknown[]) => c[0] === "messages").length;

    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    try {
      renderRoom();
      await act(async () => {});
      const baseline = messageQueries();
      expect(baseline).toBeGreaterThan(0);
      expect(statusCb).not.toBeNull();

      // Subscribed: 10 idle minutes, zero fallback queries.
      act(() => statusCb!("SUBSCRIBED"));
      await act(async () => {
        vi.advanceTimersByTime(600_000);
      });
      expect(messageQueries()).toBe(baseline);

      // Socket drops: immediate refresh, then jittered ~60s polls.
      act(() => statusCb!("CHANNEL_ERROR"));
      expect(messageQueries()).toBeGreaterThan(baseline);
      const afterDrop = messageQueries();
      await act(async () => {
        vi.advanceTimersByTime(75_000); // 60s + max 15s jitter
      });
      expect(messageQueries()).toBeGreaterThan(afterDrop);
      const afterPoll = messageQueries();

      // Reconnect: one catch-up refresh, then polling stops again.
      act(() => statusCb!("SUBSCRIBED"));
      expect(messageQueries()).toBeGreaterThan(afterPoll);
      const afterReconnect = messageQueries();
      await act(async () => {
        vi.advanceTimersByTime(600_000);
      });
      expect(messageQueries()).toBe(afterReconnect);

      // Hidden: disconnect refresh and polls are suppressed entirely;
      // returning to the tab refreshes once, then polling resumes
      // because the channel is still down.
      visibility = "hidden";
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      act(() => statusCb!("CHANNEL_ERROR"));
      await act(async () => {
        vi.advanceTimersByTime(600_000);
      });
      expect(messageQueries()).toBe(afterReconnect);

      visibility = "visible";
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(messageQueries()).toBeGreaterThan(afterReconnect);
      const afterReturn = messageQueries();
      await act(async () => {
        vi.advanceTimersByTime(75_000);
      });
      expect(messageQueries()).toBeGreaterThan(afterReturn);
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
      vi.useRealTimers();
    }
  });

  it("applies realtime message payloads instantly and coalesces the reconcile refetch", async () => {
    const handlers: Array<(payload: unknown) => void> = [];
    mocks.channel.mockImplementation(() => {
      const ch: any = {
        on: vi.fn((_e: string, _f: unknown, cb: (payload: unknown) => void) => {
          handlers.push(cb);
          return ch;
        }),
        subscribe: vi.fn().mockReturnThis(),
      };
      return ch;
    });
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    const messageQueries = () =>
      mocks.from.mock.calls.filter((c: unknown[]) => c[0] === "messages").length;
    const baseline = messageQueries();

    const now = Date.now();
    const burstRows = Array.from({ length: 5 }, (_, i) => ({
      id: `rt-${i}`,
      loop_id: "loop-1",
      user_id: "u2",
      content: `live ${i}`,
      created_at: new Date(now + i * 1000).toISOString(),
      edited_at: null,
      reactions: {},
    }));
    act(() => {
      for (const row of burstRows) {
        handlers[0]({ eventType: "INSERT", new: row, old: {} });
      }
      // Duplicate echo dedupes; an edit applies from its payload too.
      handlers[0]({ eventType: "INSERT", new: burstRows[0], old: {} });
      handlers[0]({
        eventType: "UPDATE",
        new: {
          id: "init-0",
          loop_id: "loop-1",
          user_id: "u1",
          content: "edited live",
          created_at: result.current.messages[1].created_at,
          edited_at: new Date(now).toISOString(),
          reactions: {},
        },
        old: {},
      });
    });

    // Painted immediately from payloads, zero queries for 7 events.
    expect(result.current.messages.map((m) => m.id)).toEqual([
      "init-1",
      "init-0",
      "rt-0",
      "rt-1",
      "rt-2",
      "rt-3",
      "rt-4",
    ]);
    expect(
      result.current.messages.find((m) => m.id === "init-0")?.content
    ).toBe("edited live");
    // Sender name came from the loaded roster/earlier messages.
    expect(
      result.current.messages.find((m) => m.id === "rt-0")?.profiles
        ?.display_name
    ).toBe("Alex");
    expect(messageQueries()).toBe(baseline);

    // Server truth for the reconcile fetch (newest first).
    messagesResponse = {
      data: [
        ...[...burstRows].reverse(),
        {
          id: "init-0", loop_id: "loop-1", user_id: "u1",
          content: "edited live",
          created_at: result.current.messages[1].created_at,
          edited_at: new Date(now).toISOString(), reactions: {},
          profiles: { display_name: "Sanjay", avatar_url: null },
        },
        {
          id: "init-1", loop_id: "loop-1", user_id: "u2",
          content: "msg init-1",
          created_at: result.current.messages[0].created_at,
          edited_at: null, reactions: {},
          profiles: { display_name: "Alex", avatar_url: null },
        },
      ],
      error: null,
    };

    // Exactly one delayed reconcile for the whole burst.
    await waitFor(() => expect(messageQueries()).toBe(baseline + 1), {
      timeout: 4000,
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(messageQueries()).toBe(baseline + 1);
    expect(result.current.messages.map((m) => m.id)).toEqual([
      "init-1",
      "init-0",
      "rt-0",
      "rt-1",
      "rt-2",
      "rt-3",
      "rt-4",
    ]);
  });

  it("coalesces a burst of loop_members events into one roster refresh", async () => {
    const handlers: Array<(payload: unknown) => void> = [];
    mocks.channel.mockImplementation(() => {
      const ch: any = {
        on: vi.fn((_e: string, _f: unknown, cb: (payload: unknown) => void) => {
          handlers.push(cb);
          return ch;
        }),
        subscribe: vi.fn().mockReturnThis(),
      };
      return ch;
    });
    const { result } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    const rosterQueries = () =>
      mocks.rpc.mock.calls.filter((c: unknown[]) => c[0] === "get_loop_roster")
        .length;
    const baseline = rosterQueries();

    act(() => {
      for (let i = 0; i < 4; i++) {
        handlers[1]({ eventType: "INSERT", new: {}, old: {} });
      }
    });
    expect(rosterQueries()).toBe(baseline);

    await waitFor(() => expect(rosterQueries()).toBe(baseline + 1), {
      timeout: 4000,
    });
  });
  // --- Chat-only realtime: socket lives only inside the chat room ---

  it("leaving the chat removes the channel AND disconnects the socket", async () => {
    const { result, unmount } = renderRoom();
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(mocks.channel).toHaveBeenCalledWith("chat-room-loop-1");

    unmount();
    await waitFor(() => expect(mocks.realtimeDisconnect).toHaveBeenCalledTimes(1));
    expect(mocks.removeChannel).toHaveBeenCalledTimes(1);
  });

  it("switching straight to another chat does not disconnect the new room", async () => {
    const otherLoop = { ...selectedLoop, id: "loop-2" } as Loop;
    const { result, rerender } = renderHook(
      ({ loop }: { loop: Loop }) =>
        useChatRoom({
          session,
          selectedLoop: loop,
          setSelectedLoop: stableSetSelectedLoop,
          profile,
          userJoinedLoops: joinedLoops,
          userLoops: createdLoops,
          activeLoops: activeLoopsList,
          setView: stableSetView,
        }),
      { initialProps: { loop: selectedLoop } }
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    // The new room's channel exists by the time the old removal resolves.
    mocks.getChannels.mockReturnValue([{ topic: "realtime:chat-room-loop-2" }]);
    rerender({ loop: otherLoop });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mocks.removeChannel).toHaveBeenCalledTimes(1);
    expect(mocks.realtimeDisconnect).not.toHaveBeenCalled();
  });

  it("send settling after a ride switch never poisons the other ride (FRESH5 B3)", async () => {
    const otherLoop = { ...selectedLoop, id: "loop-2" } as Loop;
    const { result, rerender } = renderHook(
      ({ loop }: { loop: Loop }) =>
        useChatRoom({
          session,
          selectedLoop: loop,
          setSelectedLoop: stableSetSelectedLoop,
          profile,
          userJoinedLoops: joinedLoops,
          userLoops: createdLoops,
          activeLoops: activeLoopsList,
          setView: stableSetView,
        }),
      { initialProps: { loop: selectedLoop } }
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    // Hold the insert open, type + send in loop-1, then switch rides.
    let resolveInsert: (v: unknown) => void = () => {};
    insertSingleResponse = new Promise((resolve) => {
      resolveInsert = resolve;
    }) as unknown as { data: unknown; error: unknown };
    await act(async () => {
      result.current.handleInputChange({
        target: { value: "hello loop one" },
      } as React.ChangeEvent<HTMLInputElement>);
    });
    let sendPromise: Promise<void> = Promise.resolve();
    act(() => {
      sendPromise = result.current.sendMessage();
    });
    // Draft typed in loop-2 must stay loop-2's.
    messagesResponse = {
      data: makeMsgRows(1, "other").map((m) => ({ ...m, loop_id: "loop-2" })),
      error: null,
    };
    rerender({ loop: otherLoop });
    await waitFor(() =>
      expect(result.current.messages.every((m) => m.loop_id === "loop-2")).toBe(true)
    );
    await act(async () => {
      result.current.handleInputChange({
        target: { value: "draft for loop two" },
      } as React.ChangeEvent<HTMLInputElement>);
    });

    // The loop-1 insert finally lands.
    await act(async () => {
      resolveInsert({
        data: {
          id: "db-real-1",
          loop_id: "loop-1",
          user_id: "u1",
          content: "hello loop one",
          created_at: new Date().toISOString(),
          reactions: {},
        },
        error: null,
      });
      await sendPromise;
    });

    // Screen still shows only loop-2, composer keeps loop-2's draft,
    // and loop-1's cache holds loop-1 messages (not loop-2's).
    expect(result.current.messages.every((m) => m.loop_id === "loop-2")).toBe(true);
    expect(result.current.newMessage).toBe("draft for loop two");
    const loop1Cache = JSON.parse(
      localStorage.getItem("loop_messages_u1_loop-1") || "[]"
    );
    expect(loop1Cache.length).toBeGreaterThan(0);
    expect(loop1Cache.every((m: { loop_id: string }) => m.loop_id === "loop-1")).toBe(true);
    expect(
      loop1Cache.some((m: { content: string }) => m.content === "hello loop one")
    ).toBe(true);
  });

  it("disconnects even when the unsubscribe ack never arrives", async () => {
    vi.useFakeTimers();
    try {
      mocks.removeChannel.mockReturnValue(new Promise(() => {}));
      const { unmount } = renderRoom();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      unmount();
      expect(mocks.realtimeDisconnect).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(mocks.realtimeDisconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
