import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import type { Loop } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  sendLocalNotification: vi.fn(async () => true),
}));

vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: mocks.toastError, info: mocks.toastInfo, success: vi.fn() },
}));

vi.mock("@/lib/supabase", () => ({
  supabase: { from: mocks.from, rpc: mocks.rpc },
}));

vi.mock("@/lib/notifications", () => ({
  sendLocalNotification: mocks.sendLocalNotification,
}));

vi.mock("@/lib/hooks/useAuthSession", () => ({
  useAuthSession: () => ({
    profile: { display_name: "Test", theme: "dark" },
    profileRef: { current: { display_name: "Test", theme: "dark" } },
    isProfileLoaded: true,
    fetchProfile: vi.fn(),
    updateProfile: vi.fn(async () => true),
    theme: { isDark: true, bg: "bg-black", text: "text-white" },
    themeTransition: null,
    toggleTheme: vi.fn(),
    handleSignOut: vi.fn(),
  }),
}));

vi.mock("@/lib/hooks/useLoopDirectory", () => ({
  useLoopDirectory: () => ({
    activeLoops: [],
    userJoinedLoops: [],
    userLoops: [],
    isJoining: false,
    isDeleting: false,
    showGenderSelect: false,
    setShowGenderSelect: vi.fn(),
    pendingAction: null,
    setPendingAction: vi.fn(),
    fetchLoops: vi.fn(async () => {}),
    fetchUserMemberships: vi.fn(async () => {}),
    registerCreatedLoop: vi.fn(),
    joinLoop: vi.fn(async () => {}),
    deleteLoop: vi.fn(async () => {}),
    leaveLoop: vi.fn(async () => {}),
  }),
}));

vi.mock("@/lib/hooks/useEmergencySos", () => ({
  useEmergencySos: () => ({
    emergencyContact: null,
    emergencyContacts: [],
    saveEmergencyContact: vi.fn(),
    saveEmergencyContacts: vi.fn(),
    showSosModal: false,
    setShowSosModal: vi.fn(),
    showEmergencyContactModal: false,
    setShowEmergencyContactModal: vi.fn(),
    triggerSos: vi.fn(),
  }),
}));

import { LoopProvider, useLoop } from "@/lib/LoopContext";

const session = { user: { id: "user-1", email: "a@b.c" } } as unknown as Session;

function Probe() {
  const ctx = useLoop();
  return (
    <div>
      <span data-testid="view">{ctx.view}</span>
      <span data-testid="selected">{ctx.selectedLoop?.id || "none"}</span>
      <span data-testid="unread">{ctx.unreadLoopIds.join(",")}</span>
      <span data-testid="time">{ctx.formatTime("2026-01-01T10:30:00.000Z")}</span>
      <span data-testid="terms">{String(ctx.showTermsModal)}</span>
      <span data-testid="search">{String(ctx.isMessageSearchOpen)}</span>
      <button onClick={() => ctx.setView("create")}>view</button>
      <button onClick={() => ctx.setView("profile")}>go-profile</button>
      <button onClick={() => ctx.setView("home")}>go-home</button>
      <button
        onClick={() => {
          ctx.setSelectedLoop({ id: "123e4567-e89b-12d3-a456-426614174000" } as Loop);
          ctx.setView("ride-details");
        }}
      >
        go-ride
      </button>
      <button onClick={() => ctx.setView("chat")}>go-chat</button>
      <button onClick={() => ctx.setSelectedLoop({ id: "loop-1" } as Loop)}>select</button>
      <button onClick={() => ctx.setShowTermsModal(true)}>terms</button>
      <button onClick={() => ctx.toggleMessageSearch()}>search</button>
      <button onClick={() => ctx.markLoopAsRead("loop-1")}>read</button>
      <button onClick={() => void ctx.reconcileUnread({ notifyNew: true })}>
        reconcile-notify
      </button>
    </div>
  );
}

describe("LoopContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    mocks.rpc.mockImplementation(() =>
      Promise.resolve({ data: null, error: null })
    );
    mocks.from.mockImplementation(() => {
      const q: any = {
        select: vi.fn(() => q),
        eq: vi.fn(() => q),
        single: vi.fn(() => Promise.resolve({ data: null, error: null })),
        maybeSingle: vi.fn(() => Promise.resolve({ data: null, error: null })),
        in: vi.fn(() => Promise.resolve({ data: [], error: null })),
        upsert: vi.fn(() => Promise.resolve({ data: null, error: null })),
      };
      return q;
    });
    sessionStorage.clear();
  });

  it("throws when useLoop is used outside the provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow("useLoop must be used within LoopProvider");
    spy.mockRestore();
  });

  it("updates navigation state and browser history", () => {
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );

    fireEvent.click(screen.getByText("view"));
    expect(screen.getByTestId("view").textContent).toBe("create");
    expect(window.history.state).toMatchObject({ view: "create" });
  });

  it("persists and clears the selected loop", () => {
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );

    fireEvent.click(screen.getByText("select"));
    expect(screen.getByTestId("selected").textContent).toBe("loop-1");
    expect(localStorage.getItem("loop_selected_loop")).toContain("loop-1");
  });

  it("toggles modal and search state", () => {
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );

    fireEvent.click(screen.getByText("terms"));
    fireEvent.click(screen.getByText("search"));
    expect(screen.getByTestId("terms").textContent).toBe("true");
    expect(screen.getByTestId("search").textContent).toBe("true");
  });

  it("formats times and marks loops read", () => {
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );

    expect(screen.getByTestId("time").textContent).toMatch(/\d{1,2}:\d{2}\s?(AM|PM)/i);
    fireEvent.click(screen.getByText("read"));
    expect(screen.getByTestId("unread").textContent).toBe("");
  });

  it("opens a valid deep-linked loop", async () => {
    window.history.replaceState({}, "", "/?loop=123e4567-e89b-12d3-a456-426614174000");
    mocks.from.mockImplementation(() => {
      const q: any = {
        select: vi.fn(() => q),
        eq: vi.fn(() => q),
        maybeSingle: vi.fn(() =>
          Promise.resolve({
            data: {
              id: "123e4567-e89b-12d3-a456-426614174000",
              status: "open",
              creator_id: "other",
              departure_time: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
              created_at: new Date().toISOString(),
              expires_at: null,
              is_female_only: false,
              loop_members: [{ count: 2 }],
            },
            error: null,
          })
        ),
        in: vi.fn(() => Promise.resolve({ data: [], error: null })),
        upsert: vi.fn(() => Promise.resolve({ data: null, error: null })),
      };
      return q;
    });

    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("ride-details");
    });
    expect(screen.getByTestId("selected").textContent).toBe("123e4567-e89b-12d3-a456-426614174000");
    // Opening ride details (deep link) must NOT write a read mark — badges
    // clear only when the chat itself is entered.
    expect(mocks.from).not.toHaveBeenCalledWith("chat_read_state");
  });

  it("selecting a ride (details) does not clear its unread badge; markLoopAsRead does", () => {
    localStorage.setItem(
      "loop_unread_loopids",
      JSON.stringify({ __owner: "user-1", v: ["loop-1"], savedAt: Date.now() })
    );
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    expect(screen.getByTestId("unread").textContent).toBe("loop-1");
    fireEvent.click(screen.getByText("select"));
    expect(screen.getByTestId("selected").textContent).toBe("loop-1");
    expect(screen.getByTestId("unread").textContent).toBe("loop-1");
    fireEvent.click(screen.getByText("read"));
    expect(screen.getByTestId("unread").textContent).toBe("");
    // Server-timestamp mark-read RPC (20261120), never a client-clock
    // upsert into chat_read_state.
    expect(mocks.rpc).toHaveBeenCalledWith("mark_chat_read", {
      p_loop_id: "loop-1",
    });
    expect(mocks.from).not.toHaveBeenCalledWith("chat_read_state");
  });

  const RIDE_ID = "123e4567-e89b-12d3-a456-426614174000";

  function mockLoopRow(row: Record<string, unknown> | null, error: unknown = null) {
    mocks.from.mockImplementation((table: string) => {
      const q: any = {
        select: vi.fn(() => q),
        eq: vi.fn(() => q),
        in: vi.fn(() => Promise.resolve({ data: [], error: null })),
        maybeSingle: vi.fn(() =>
          Promise.resolve(
            table === "loops" ? { data: row, error } : { data: null, error: null }
          )
        ),
        upsert: vi.fn(() => Promise.resolve({ data: null, error: null })),
      };
      return q;
    });
  }

  it("invite link to a cancelled ride shows the honest dead state, not the ride", async () => {
    window.history.replaceState({}, "", `/?loop=${RIDE_ID}`);
    mockLoopRow({
      id: RIDE_ID,
      status: "cancelled",
      creator_id: "other",
      departure_time: new Date(Date.now() + 3600_000).toISOString(),
      expires_at: new Date(Date.now() + 6 * 3600_000).toISOString(),
      is_female_only: false,
    });
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => expect(mocks.toastInfo).toHaveBeenCalled());
    expect(mocks.toastInfo.mock.calls[0][0]).toMatch(/cancelled by the host/);
    expect(screen.getByTestId("view").textContent).toBe("home");
  });

  it("invite link to a nonexistent ride says not found", async () => {
    window.history.replaceState({}, "", `/?loop=${RIDE_ID}`);
    mockLoopRow(null);
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.toastError.mock.calls[0][0]).toMatch(/couldn't find that ride/);
    expect(screen.getByTestId("view").textContent).toBe("home");
  });

  it("malformed invite id is rejected without a DB lookup", async () => {
    window.history.replaceState({}, "", "/?loop=not-a-uuid");
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.toastError.mock.calls[0][0]).toMatch(/isn't valid/);
    expect(mocks.from).not.toHaveBeenCalledWith("loops");
    expect(screen.getByTestId("view").textContent).toBe("home");
  });

  it("lands on the invited ride after login via the remembered pending id", async () => {
    // Invite opened logged out; auth redirected through the bare origin,
    // so only the sessionStorage handoff remains.
    sessionStorage.setItem("loop_pending_ride_id", RIDE_ID);
    window.history.replaceState({}, "", "/");
    mockLoopRow({
      id: RIDE_ID,
      status: "open",
      creator_id: "other",
      departure_time: new Date(Date.now() + 3600_000).toISOString(),
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 6 * 3600_000).toISOString(),
      is_female_only: false,
    });
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("ride-details");
    });
    expect(screen.getByTestId("selected").textContent).toBe(RIDE_ID);
    expect(sessionStorage.getItem("loop_pending_ride_id")).toBeNull();
  });

  it("pushes a per-screen URL on navigation and browser back returns", async () => {
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    fireEvent.click(screen.getByText("go-profile"));
    expect(screen.getByTestId("view").textContent).toBe("profile");
    expect(window.location.pathname).toBe("/profile");

    // Tapping the same screen again must not stack a duplicate entry.
    const lengthAfterProfile = window.history.length;
    fireEvent.click(screen.getByText("go-profile"));
    expect(window.history.length).toBe(lengthAfterProfile);

    fireEvent.click(screen.getByText("view"));
    expect(window.location.pathname).toBe("/create");

    window.history.back();
    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("profile");
    });
    expect(window.location.pathname).toBe("/profile");

    window.history.back();
    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("home");
    });
    expect(window.location.pathname).toBe("/");
  });

  it("selecting a ride then navigating in the same tick builds the ride URL", () => {
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    fireEvent.click(screen.getByText("go-ride"));
    expect(screen.getByTestId("view").textContent).toBe("ride-details");
    expect(window.location.pathname).toBe(`/ride/${RIDE_ID}`);

    fireEvent.click(screen.getByText("go-chat"));
    expect(screen.getByTestId("view").textContent).toBe("chat");
    expect(window.location.pathname).toBe(`/ride/${RIDE_ID}/chat`);
  });

  it("opens the screen named by a deep link on load", async () => {
    window.history.replaceState({}, "", "/profile/drivers");
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("trusted-vehicles");
    });
    expect(window.location.pathname).toBe("/profile/drivers");
  });

  it("opens ride chat from a /ride/<uuid>/chat deep link", async () => {
    window.history.replaceState({}, "", `/ride/${RIDE_ID}/chat`);
    mockLoopRow({
      id: RIDE_ID,
      status: "open",
      creator_id: "other",
      departure_time: new Date(Date.now() + 3600_000).toISOString(),
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 6 * 3600_000).toISOString(),
      is_female_only: false,
    });
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("chat");
    });
    expect(screen.getByTestId("selected").textContent).toBe(RIDE_ID);
    expect(window.location.pathname).toBe(`/ride/${RIDE_ID}/chat`);
  });

  it("canonicalizes a legacy /?loop= share link to /ride/<uuid>", async () => {
    window.history.replaceState({}, "", `/?loop=${RIDE_ID}`);
    mockLoopRow({
      id: RIDE_ID,
      status: "open",
      creator_id: "other",
      departure_time: new Date(Date.now() + 3600_000).toISOString(),
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 6 * 3600_000).toISOString(),
      is_female_only: false,
    });
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("ride-details");
    });
    expect(window.location.pathname).toBe(`/ride/${RIDE_ID}`);
    expect(window.location.search).toBe("");
  });

  it("refreshing an in-app archived ride reopens it instead of the invite gate", async () => {
    window.history.replaceState(
      { view: "ride-details", rideId: RIDE_ID, inApp: true },
      "",
      `/ride/${RIDE_ID}`
    );
    mockLoopRow({
      id: RIDE_ID,
      status: "cancelled",
      creator_id: "other",
      departure_time: new Date(Date.now() - 3600_000).toISOString(),
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 6 * 3600_000).toISOString(),
      is_female_only: false,
    });
    render(
      <LoopProvider session={session}>
        <Probe />
      </LoopProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("view").textContent).toBe("ride-details");
    });
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });

  it("push tap message opens the exact ride while the app is already open", async () => {
    const swTarget = new EventTarget();
    Object.defineProperty(navigator, "serviceWorker", {
      value: swTarget,
      configurable: true,
    });
    try {
      window.history.replaceState({}, "", "/profile");
      mockLoopRow({
        id: RIDE_ID,
        status: "cancelled",
        creator_id: "other",
        departure_time: new Date(Date.now() + 3600_000).toISOString(),
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 6 * 3600_000).toISOString(),
        is_female_only: false,
      });
      render(
        <LoopProvider session={session}>
          <Probe />
        </LoopProvider>
      );
      expect(screen.getByTestId("view").textContent).toBe("profile");
      // Cancel push: lands on the cancelled ride itself, no dead-link bounce.
      swTarget.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: "LOOP_NOTIFICATION_NAVIGATE",
            url: `${window.location.origin}/?loop=${RIDE_ID}`,
          },
        })
      );
      await waitFor(() => {
        expect(screen.getByTestId("view").textContent).toBe("ride-details");
      });
      expect(screen.getByTestId("selected").textContent).toBe(RIDE_ID);
      expect(window.location.pathname).toBe(`/ride/${RIDE_ID}`);
      // Cross-origin / unknown targets are ignored.
      swTarget.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "LOOP_NOTIFICATION_NAVIGATE", url: "https://evil.example/" },
        })
      );
      expect(screen.getByTestId("view").textContent).toBe("ride-details");
    } finally {
      // @ts-expect-error test cleanup of the stubbed serviceWorker
      delete navigator.serviceWorker;
    }
  });
  it("unread poll alerts only for newly unread rides, generic copy only", async () => {
    let serverUnread: { loop_id: string }[] = [{ loop_id: "loop-old" }];
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === "get_unread_loop_ids"
          ? { data: serverUnread, error: null }
          : { data: null, error: null }
      )
    );
    const realNow = Date.now;
    let nowOffset = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + nowOffset);
    try {
      render(
        <LoopProvider session={session}>
          <Probe />
        </LoopProvider>
      );
      // First reconcile: baseline only — pre-existing unread must
      // not alert on app open.
      fireEvent.click(screen.getByText("reconcile-notify"));
      await waitFor(() =>
        expect(screen.getByTestId("unread").textContent).toBe("loop-old")
      );
      expect(mocks.sendLocalNotification).not.toHaveBeenCalled();

      // Throttle: an immediate second reconcile does not re-query.
      const rpcCalls = mocks.rpc.mock.calls.length;
      fireEvent.click(screen.getByText("reconcile-notify"));
      expect(mocks.rpc.mock.calls.length).toBe(rpcCalls);

      // A message lands in another ride; next poll tick alerts once,
      // with no sender name and no message text.
      serverUnread = [{ loop_id: "loop-old" }, { loop_id: "loop-new" }];
      nowOffset += 30_000;
      fireEvent.click(screen.getByText("reconcile-notify"));
      await waitFor(() =>
        expect(mocks.sendLocalNotification).toHaveBeenCalledTimes(1)
      );
      expect(mocks.sendLocalNotification).toHaveBeenCalledWith(
        "New message in your ride chat",
        expect.objectContaining({
          body: "Open LOOP to read it.",
          tag: "loop-msg-loop-new",
        }),
        "user-1"
      );
      expect(screen.getByTestId("unread").textContent).toBe("loop-old,loop-new");

      // Same set again: no repeat alert.
      nowOffset += 30_000;
      fireEvent.click(screen.getByText("reconcile-notify"));
      await waitFor(() =>
        expect(
          mocks.rpc.mock.calls.filter((c: unknown[]) => c[0] === "get_unread_loop_ids")
            .length
        ).toBe(3)
      );
      expect(mocks.sendLocalNotification).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
