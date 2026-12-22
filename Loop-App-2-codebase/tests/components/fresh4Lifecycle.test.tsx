import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import TrustBanner, { TRUST_BANNER_POLL_MS, TRUST_BANNER_POLL_JITTER_MS } from "@/components/sections/TrustBanner";
import { fetchMyNotifications, fetchMyTrustStatus } from "@/lib/trust";
import BottomNav, { WAITLIST_BADGE_POLL_MS, WAITLIST_BADGE_POLL_JITTER_MS } from "@/components/sections/BottomNav";
import HomeView from "@/components/sections/HomeView";

const mockUseLoop = vi.fn();
vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => mockUseLoop(),
}));

const db = vi.hoisted(() => ({
  offeredRows: [] as { id: string }[],
  alertInsert: vi.fn(async () => ({ error: null })),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => ({
            gt: vi.fn(async () => ({
              data: table === "ride_waitlist" ? db.offeredRows : [],
              error: null,
            })),
          })),
          gte: vi.fn(() => ({
            order: vi.fn(async () => ({ data: [], error: null })),
          })),
        })),
      })),
      insert: db.alertInsert,
    })),
    rpc: vi.fn(async () => ({ data: [], error: null })),
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null } })),
    },
  },
}));

const trust = vi.hoisted(() => ({
  notifications: [] as unknown[],
  dispatch: vi.fn(async () => {}),
}));

vi.mock("@/lib/trust", () => ({
  fetchMyTrustStatus: vi.fn(async () => null),
  fetchMyWarnings: vi.fn(async () => []),
  fetchMyNotifications: vi.fn(async () => trust.notifications),
  dispatchNotificationPushes: trust.dispatch,
  acknowledgeWarning: vi.fn(async () => true),
  markNotificationsRead: vi.fn(async () => {}),
}));

const theme = {
  isDark: true,
  isPaper: false,
  border: "border-white/10",
  cardBg: "bg-zinc-900",
  mutedText: "text-zinc-400",
};

const session = {
  access_token: "token",
  user: { id: "user-1", email: "sanjay.24mic7130@vitapstudent.ac.in" },
};

beforeEach(() => {
  vi.clearAllMocks();
  db.offeredRows = [];
  trust.notifications = [];
});

describe("TrustBanner waitlist offer (FRESH4 major 3)", () => {
  it("shows a live countdown for a held seat", async () => {
    trust.notifications = [
      {
        id: "n-1",
        kind: "waitlist_offer",
        loop_id: "loop-9",
        payload: {
          offer_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        },
        read_at: null,
        created_at: new Date().toISOString(),
      },
    ];
    mockUseLoop.mockReturnValue({
      session,
      theme,
      setView: vi.fn(),
      setSelectedLoop: vi.fn(),
      activeLoops: [],
    });
    render(<TrustBanner />);
    const countdown = await screen.findByTestId("waitlist-offer-countdown");
    expect(countdown.textContent).toMatch(/^(9|10):\d{2}$/);
    expect(screen.getByText(/held for you/i)).toBeInTheDocument();
  });
});

describe("BottomNav (FRESH4 majors 3 + 10)", () => {
  const base = {
    view: "profile",
    setView: vi.fn(),
    theme,
    session,
    profileLoadFailed: false,
    fetchProfile: vi.fn(async () => {}),
    setShowGenderSelect: vi.fn(),
    setPendingAction: vi.fn(),
    unreadLoopIds: [],
  };

  it("badges Home with the live waitlist-offer count", async () => {
    db.offeredRows = [{ id: "w-1" }, { id: "w-2" }];
    mockUseLoop.mockReturnValue({
      ...base,
      profile: { display_name: "Sanjay", reg_no: "24MIC7130", gender: "male" },
    });
    render(<BottomNav />);
    const badge = await screen.findByTestId("waitlist-offer-badge");
    expect(badge.textContent).toBe("2");
    expect(
      screen.getByRole("button", { name: /2 waitlist seat offers/i })
    ).toBeInTheDocument();
  });

  it("faculty profile with only a name can create (no reg-no/gender gate)", () => {
    const setView = vi.fn();
    mockUseLoop.mockReturnValue({
      ...base,
      setView,
      session: { access_token: "t", user: { id: "prof-1", email: "rao@vitap.ac.in" } },
      profile: { display_name: "Prof Rao", reg_no: "", gender: null },
    });
    render(<BottomNav />);
    fireEvent.click(screen.getByText("Create").closest("button")!);
    expect(setView).toHaveBeenCalledWith("create");
    expect(base.setShowGenderSelect).not.toHaveBeenCalled();
  });

  it("profile fetch failure retries instead of opening the gate modal", () => {
    const fetchProfile = vi.fn(async () => {});
    mockUseLoop.mockReturnValue({
      ...base,
      profileLoadFailed: true,
      fetchProfile,
      profile: { display_name: "", reg_no: "", gender: null },
    });
    render(<BottomNav />);
    fireEvent.click(screen.getByText("Create").closest("button")!);
    expect(fetchProfile).toHaveBeenCalled();
    expect(base.setShowGenderSelect).not.toHaveBeenCalled();
  });
});

describe("HomeView empty search (FRESH4 major 9)", () => {
  const homeContext = {
    activeLoops: [],
    userJoinedLoops: [],
    userLoops: [],
    setSelectedLoop: vi.fn(),
    setView: vi.fn(),
    formatTime: vi.fn(() => "10:30 AM"),
    profile: { display_name: "Sanjay", reg_no: "24MIC7130", gender: "male" },
    setShowGenderSelect: vi.fn(),
    setPendingAction: vi.fn(),
    setCreatePrefill: vi.fn(),
    fetchLoops: vi.fn(async () => {}),
    searchLoops: vi.fn(async () => ({ loops: [], status: "ok" as const })),
    hasMoreLoops: false,
    isLoadingMoreLoops: false,
    loadMoreLoops: vi.fn(),
    lastLoopsFetchAt: Date.now(),
    loopsFetchFailed: false,
    fetchUserMemberships: vi.fn(async () => {}),
    emergencyContacts: [{ name: "Mom", phone: "9999999999" }],
    setShowEmergencyContactModal: vi.fn(),
    session,
    profileLoadFailed: false,
    fetchProfile: vi.fn(async () => {}),
    theme,
  };

  it("offers create-this-ride prefilled and notify-me from the query", async () => {
    mockUseLoop.mockReturnValue(homeContext);
    render(<HomeView />);
    fireEvent.change(screen.getByPlaceholderText(/Search destination/i), {
      target: { value: "Tenali" },
    });

    const createBtn = await screen.findByTestId("create-from-search-btn");
    expect(screen.getByLabelText("Alert destination")).toHaveValue("Tenali");

    fireEvent.click(screen.getByTestId("notify-me-from-search-btn"));
    await waitFor(() => expect(db.alertInsert).toHaveBeenCalled());
    expect(db.alertInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: "user-1",
        from_location: "VIT-AP Campus",
        to_location: "Tenali",
      })
    );

    fireEvent.click(createBtn);
    expect(homeContext.setCreatePrefill).toHaveBeenCalledWith(
      expect.objectContaining({
        startPoint: "VIT-AP Campus",
        destination: "Tenali",
      })
    );
    expect(homeContext.setView).toHaveBeenCalledWith("create");
  });

  it("date filter searches server-side with the filters", async () => {
    const searchLoops = vi.fn(async () => ({ loops: [], status: "ok" as const }));
    mockUseLoop.mockReturnValue({ ...homeContext, searchLoops });
    render(<HomeView />);
    fireEvent.click(screen.getByRole("button", { name: "Tomorrow" }));
    await waitFor(() =>
      expect(searchLoops).toHaveBeenCalledWith(
        "",
        expect.objectContaining({ date: expect.any(String) })
      )
    );
  });
});

describe("chat-only realtime poll cadences", () => {
  it("waitlist badge and banner notifications surface within 30s worst case", () => {
    expect(WAITLIST_BADGE_POLL_MS + WAITLIST_BADGE_POLL_JITTER_MS).toBe(30_000);
    expect(TRUST_BANNER_POLL_MS + TRUST_BANNER_POLL_JITTER_MS).toBe(30_000);
  });

  it("TrustBanner polls notifications fast, trust status slow", async () => {
    vi.useFakeTimers();
    try {
      mockUseLoop.mockReturnValue({
        session,
        theme,
        setView: vi.fn(),
        setSelectedLoop: vi.fn(),
        activeLoops: [],
      });
      render(<TrustBanner />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const notifAtMount = vi.mocked(fetchMyNotifications).mock.calls.length;
      const trustAtMount = vi.mocked(fetchMyTrustStatus).mock.calls.length;
      expect(notifAtMount).toBe(1);
      expect(trustAtMount).toBe(1);

      // 30s: at least one more notifications check (20-30s cadence),
      // no extra trust-status query (2min cadence).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(vi.mocked(fetchMyNotifications).mock.calls.length).toBeGreaterThan(notifAtMount);
      expect(vi.mocked(fetchMyTrustStatus).mock.calls.length).toBe(trustAtMount);
    } finally {
      vi.useRealTimers();
    }
  });

  it("BottomNav badge does not poll inside chat / ride-details", async () => {
    vi.useFakeTimers();
    try {
      const { supabase } = await import("@/lib/supabase");
      mockUseLoop.mockReturnValue({
        view: "chat",
        setView: vi.fn(),
        theme,
        session,
        profileLoadFailed: false,
        fetchProfile: vi.fn(async () => {}),
        setShowGenderSelect: vi.fn(),
        setPendingAction: vi.fn(),
        unreadLoopIds: [],
        profile: { display_name: "Sanjay", reg_no: "24MIC7130", gender: "male" },
      });
      render(<BottomNav />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(supabase.from).not.toHaveBeenCalledWith("ride_waitlist");
    } finally {
      vi.useRealTimers();
    }
  });
});
