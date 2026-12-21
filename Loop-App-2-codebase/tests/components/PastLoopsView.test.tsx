import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import PastLoopsView from "@/components/sections/PastLoopsView";

const mockUseLoop = vi.fn();

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => mockUseLoop(),
}));

vi.mock("@/lib/haptics", () => ({ triggerHaptic: vi.fn() }));

vi.mock("@/lib/supabase", () => ({ supabase: {
  from: vi.fn(() => { const q: any = { select: vi.fn(() => q), eq: vi.fn(() => q), in: vi.fn(() => q),
    then: (resolve: any, reject: any) => Promise.resolve({ data: [], error: null }).then(resolve, reject) }; return q; }),
  rpc: vi.fn(() => Promise.resolve({ data: [], error: null })) } }));
vi.mock("@/lib/loopDisplay", () => ({ enrichLoopsWithDisplay: vi.fn((loops: unknown[]) => Promise.resolve(loops)) }));

const interactions = {
  setView: vi.fn(),
  setSelectedLoop: vi.fn(),
  setChatSource: vi.fn(),
  formatTime: vi.fn(() => "10:15 AM"),
};

const baseContext = {
  session: { user: { id: "u1" } },
  theme: {
    isDark: true,
    bg: "bg-black",
    border: "border-white/10",
    cardBg: "bg-zinc-900",
    mutedText: "text-zinc-400",
    text: "text-white",
  },
};

function makePastLoop(overrides: Record<string, unknown> = {}) {
  return {
    id: "past-1",
    creator_id: "u1",
    start_point: "VIT-AP Gate",
    destination: "Vijayawada Station",
    departure_time: new Date("2026-10-05T10:00:00Z").toISOString(),
    created_at: new Date("2026-10-05T09:00:00Z").toISOString(),
    participants_limit: 4,
    status: "ended",
    ...overrides,
  };
}

describe("PastLoopsView (My Rides)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // clearAllMocks does not remove implementations: a per-test
    // supabase.from mockImplementation (future/past rows) would leak
    // into later tests and break the empty state under any test
    // order. Restore the default empty-table behaviour every test.
    const mod = await import("@/lib/supabase");
    const fromMock = (mod as any).supabase.from as ReturnType<typeof vi.fn>;
    fromMock.mockImplementation(() => {
      const q: any = { select: vi.fn(() => q), eq: vi.fn(() => q), in: vi.fn(() => q),
        then: (resolve: any, reject: any) => Promise.resolve({ data: [], error: null }).then(resolve, reject) };
      return q;
    });
    const rpcMock = (mod as any).supabase.rpc as ReturnType<typeof vi.fn>;
    rpcMock.mockImplementation(() => Promise.resolve({ data: [], error: null }));
    localStorage.clear();
    mockUseLoop.mockReturnValue({ ...baseContext, setView: interactions.setView, setSelectedLoop: interactions.setSelectedLoop, setChatSource: interactions.setChatSource, formatTime: interactions.formatTime });
  });

  it("shows the empty state with an Explore shortcut when no history exists", async () => {
    render(<PastLoopsView />);
    expect(await screen.findByText("My Rides")).toBeInTheDocument();
    expect(await screen.findByText("No upcoming rides")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Find rides"));
    expect(interactions.setView).toHaveBeenCalledWith("home");
  });

  it("renders ended and cancelled rides with status badges and selects on click", async () => {
    const created = makePastLoop({ id: "created-1", status: "ended" });
    const membered = makePastLoop({ id: "membered-1", status: "cancelled", destination: "Amaravati" });

    // Prime the two parallel queries the view fires on mount.
    const mod = await import("@/lib/supabase");
    const fromMock = (mod as any).supabase.from as ReturnType<typeof vi.fn>;
    fromMock.mockImplementation((table: string) => {
      const q: any = {
        select: vi.fn(() => q),
        eq: vi.fn(() => q),
        in: vi.fn(() => q),
        or: vi.fn(() => q),
        order: vi.fn(() => q),
        then: (resolve: any, reject: any) => {
          const payload =
            table === "loops"
              ? { data: [created], error: null }
              : table === "ride_waitlist"
                ? { data: [], error: null }
                : { data: [{ loop_id: "membered-1", loops: membered }], error: null };
          return Promise.resolve(payload).then(resolve, reject);
        },
      };
      return q;
    });

    render(<PastLoopsView />);

    fireEvent.click(await screen.findByRole("tab", { name: /past/i }));
    expect(await screen.findByText("Vijayawada Station")).toBeInTheDocument();
    expect(screen.getByText("Amaravati")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();

    // Click the completed card → ride-details navigation.
    const card = screen.getByText("Vijayawada Station").closest("div[class*='cursor-pointer']");
    fireEvent.click(card as HTMLElement);
    await waitFor(() => {
      expect(interactions.setSelectedLoop).toHaveBeenCalledWith(expect.objectContaining({ id: "created-1" }));
      expect(interactions.setView).toHaveBeenCalledWith("ride-details");
    });
  });

  it("upcoming tab shows future rides first", async () => {
    const future = makePastLoop({ id: "future-1", status: "open",
      departure_time: new Date(Date.now() + 86400000).toISOString(),
      expires_at: new Date(Date.now() + 90000000).toISOString() });
    const mod = await import("@/lib/supabase");
    const fromMock = (mod as any).supabase.from as ReturnType<typeof vi.fn>;
    fromMock.mockImplementation((table: string) => {
      const q: any = { select: vi.fn(() => q), eq: vi.fn(() => q), in: vi.fn(() => q),
        then: (resolve: any, reject: any) => Promise.resolve(
          table === "loops" ? { data: [future], error: null } : { data: [], error: null }
        ).then(resolve, reject) };
      return q;
    });
    render(<PastLoopsView />);
    expect(await screen.findByText("Vijayawada Station")).toBeInTheDocument();
    expect(screen.getByText("My Rides")).toBeInTheDocument();
    expect(screen.queryByText("No upcoming rides")).not.toBeInTheDocument();
  });

  it("cards are keyboard-operable and chat opens read-only chat directly", async () => {
    const created = makePastLoop({ id: "created-1", status: "cancelled" });
    const mod = await import("@/lib/supabase");
    const fromMock = (mod as any).supabase.from as ReturnType<typeof vi.fn>;
    fromMock.mockImplementation((table: string) => {
      const q: any = {
        select: vi.fn(() => q),
        eq: vi.fn(() => q),
        in: vi.fn(() => q),
        or: vi.fn(() => q),
        order: vi.fn(() => q),
        then: (resolve: any, reject: any) =>
          Promise.resolve(
            table === "loops" ? { data: [created], error: null } : { data: [], error: null }
          ).then(resolve, reject),
      };
      return q;
    });

    render(<PastLoopsView />);
    fireEvent.click(await screen.findByRole("tab", { name: /past/i }));
    const card = await screen.findByRole("button", { name: /ride to vijayawada station\. view details/i });
    fireEvent.keyDown(card, { key: "Enter" });
    expect(interactions.setView).toHaveBeenCalledWith("ride-details");

    fireEvent.click(screen.getByRole("button", { name: /view read-only chat/i }));
    expect(interactions.setSelectedLoop).toHaveBeenCalledWith(expect.objectContaining({ id: "created-1" }));
    expect(interactions.setView).toHaveBeenCalledWith("chat");
  });
});
