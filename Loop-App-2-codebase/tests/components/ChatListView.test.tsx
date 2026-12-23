import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import ChatListView, { CHAT_LIST_POLL_MS, CHAT_LIST_POLL_JITTER_MS } from "@/components/sections/ChatListView";
import { supabase } from "@/lib/supabase";

const mockUseLoop = vi.fn();

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => mockUseLoop(),
}));

vi.mock("@/components/ui/NativeToast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

const nowIso = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();

const listRows = [
  {
    loop_id: "loop-1",
    content: "Leaving from the main gate now",
    created_at: nowIso(4),
    user_id: "rider-2",
  },
  {
    loop_id: "loop-2",
    content: "Location shared: https://maps.google.com/maps?q=16.5,80.6",
    created_at: nowIso(9),
    user_id: "rider-3",
  },
];

const mockChannel = {
  on: vi.fn().mockReturnThis(),
  subscribe: vi.fn().mockReturnThis(),
};

let listData: any[] = listRows;

vi.mock("@/lib/supabase", () => {
  const createQueryChain = (): any => {
    const chain: any = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      in: vi.fn(() => chain),
      order: vi.fn(() => chain),
      limit: vi.fn(() => Promise.resolve({ data: listData, error: null })),
      upsert: vi.fn(() => Promise.resolve({ data: null, error: null })),
      maybeSingle: vi.fn(() => Promise.resolve({ data: null, error: null })),
      single: vi.fn(() => Promise.resolve({ data: null, error: null })),
      insert: vi.fn(() => chain),
      then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
    };
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(() => createQueryChain()),
      channel: vi.fn(() => mockChannel),
      removeChannel: vi.fn(),
      rpc: vi.fn((fn: string) =>
        Promise.resolve(
          fn === "get_display_profiles"
            ? { data: [
                { id: "rider-2", display_name: "Alex", avatar_url: null, is_student_verified: true },
                { id: "rider-3", display_name: "Priya", avatar_url: null, is_student_verified: true },
              ], error: null }
            : { data: [], error: null }
        )
      ),
    },
  };
});

const makeLoop = (id: string, destination: string, departureTime?: string) => ({
  id,
  creator_id: "host-1",
  start_point: "VIT-AP Main Gate",
  destination,
  departure_time: departureTime ?? new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
  participants_limit: 4,
  member_count: 2,
  status: "open",
});

const baseContext = {
  session: { user: { id: "user-1" } },
  profile: { display_name: "Sanjay", reg_no: "24MIC7130", gender: "male", avatar_url: null },
  theme: {
    isDark: true,
    bg: "bg-black",
    border: "border-white/10",
    cardBg: "bg-zinc-900",
    mutedText: "text-zinc-400",
    text: "text-white",
  },
  chatLoops: [makeLoop("loop-1", "Vijayawada Station"), makeLoop("loop-2", "Amaravati")],
  userJoinedLoops: ["loop-1", "loop-2"],
  unreadLoopIds: ["loop-1"],
  markLoopAsRead: vi.fn(),
  setSelectedLoop: vi.fn(),
  setChatSource: vi.fn(),
  setView: vi.fn(),
  isChatSearchOpen: false,
};

describe("ChatListView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    listData = listRows;
    mockUseLoop.mockReturnValue(baseContext);
  });

  it("shows the empty state when the user has no joined rides", () => {
    mockUseLoop.mockReturnValue({ ...baseContext, userJoinedLoops: [], chatLoops: [] });
    render(<ChatListView />);
    expect(screen.getByText(/no active chats/i)).toBeInTheDocument();
  });

  it("renders a card per joined ride with the latest sender preview", async () => {
    render(<ChatListView />);
    expect(await screen.findByText("Vijayawada Station")).toBeInTheDocument();
    expect(screen.getByText("Amaravati")).toBeInTheDocument();
    // Plain-text preview is prefixed with the sender's first name…
    expect(await screen.findByText("Alex: Leaving from the main gate now")).toBeInTheDocument();
    // …and a location share renders the sender + shared-location form,
    // never the raw maps URL.
    expect(await screen.findByText("Priya: Shared a location")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("maps.google.com");
  });

  it("marks only the unread stub: brighter border, bold preview, pulse dot", async () => {
    const { container } = render(<ChatListView />);
    const cards = container.querySelectorAll('[role="button"]');
    expect(cards).toHaveLength(2);
    expect(cards[0].getAttribute("data-unread")).toBe("true"); // loop-1 unread
    expect(cards[0].className).toContain("border-[#C59B43]/80");
    expect(cards[1].getAttribute("data-unread")).toBeNull(); // loop-2 read
    expect(cards[1].className).not.toContain("border-[#C59B43]/80");
    const unreadPreview = await screen.findByText("Alex: Leaving from the main gate now");
    expect(unreadPreview.closest("p")?.className).toContain("font-bold");
    const readPreview = screen.getByText("Priya: Shared a location");
    expect(readPreview.closest("p")?.className).not.toContain("font-bold");
    expect(container.querySelectorAll("span.animate-pulse")).toHaveLength(1);
  });

  it("renders the tear-off calendar (month band, day, compact time) and destination icon", () => {
    const departure = new Date(2027, 0, 5, 8, 0).toISOString(); // local Jan 5, 8 AM
    mockUseLoop.mockReturnValue({
      ...baseContext,
      chatLoops: [makeLoop("loop-cal", "Vijayawada Railway Station", departure)],
      userJoinedLoops: ["loop-cal"],
      unreadLoopIds: [],
    });
    listData = [];
    const { container } = render(<ChatListView />);
    expect(screen.getByText("JAN")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("8 AM")).toBeInTheDocument();
    expect(container.querySelector('[data-destination-icon="train"]')).not.toBeNull();
  });

  it("picks stub icons by destination: bus, airport, mall, campus, secretariat, flag", () => {
    const loops = [
      makeLoop("i-bus", "Vijayawada Bus Stand (PNBS)"),
      makeLoop("i-air", "Vijayawada Airport"),
      makeLoop("i-mall", "PVP Square Mall, Vijayawada"),
      makeLoop("i-campus", "VIT-AP Campus"),
      makeLoop("i-sec", "AP Secretariat"),
      makeLoop("i-flag", "Mangalagiri"),
    ];
    mockUseLoop.mockReturnValue({
      ...baseContext,
      chatLoops: loops,
      userJoinedLoops: loops.map((l) => l.id),
      unreadLoopIds: [],
    });
    listData = [];
    const { container } = render(<ChatListView />);
    const kinds = [...container.querySelectorAll("[data-destination-icon]")].map((el) =>
      el.getAttribute("data-destination-icon")
    );
    expect(kinds).toEqual(["bus", "airport", "mall", "campus", "secretariat", "flag"]);
  });

  it("prefixes your own latest message with You: and shows No messages yet when empty", async () => {
    mockUseLoop.mockReturnValue({
      ...baseContext,
      chatLoops: [makeLoop("loop-own", "Vijayawada Airport"), makeLoop("loop-empty", "VIT-AP Campus")],
      userJoinedLoops: ["loop-own", "loop-empty"],
      unreadLoopIds: [],
    });
    listData = [
      {
        loop_id: "loop-own",
        content: "Boarding pass ready, see you at departures",
        created_at: nowIso(2),
        user_id: "user-1",
      },
    ];
    render(<ChatListView />);
    expect(
      await screen.findByText("You: Boarding pass ready, see you at departures")
    ).toBeInTheDocument();
    expect(screen.getByText("No messages yet")).toBeInTheDocument();
  });

  it("opens the ride chat, clears the unread blob, and sets the chat source", () => {
    const { container } = render(<ChatListView />);
    const unreadCard = container.querySelectorAll('[role="button"]')[0];
    fireEvent.click(unreadCard);

    expect(baseContext.markLoopAsRead).toHaveBeenCalledWith("loop-1");
    expect(baseContext.setSelectedLoop).toHaveBeenCalledWith(
      expect.objectContaining({ id: "loop-1", destination: "Vijayawada Station" })
    );
    expect(baseContext.setChatSource).toHaveBeenCalledWith("chat-list");
    expect(baseContext.setView).toHaveBeenCalledWith("chat");
  });

  it("opens via keyboard (Enter) without a pointer event", () => {
    const { container } = render(<ChatListView />);
    const unreadCard = container.querySelectorAll('[role="button"]')[0];
    fireEvent.keyDown(unreadCard, { key: "Enter" });

    expect(baseContext.markLoopAsRead).toHaveBeenCalledWith("loop-1");
    expect(baseContext.setView).toHaveBeenCalledWith("chat");
  });

  it("shows the search bar by default, like Home (no header toggle)", () => {
    render(<ChatListView />);
    expect(screen.getByLabelText("Search chats")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Search conversations...")).toBeInTheDocument();
  });

  it("shows the no-match state when a search query filters everything out", () => {
    render(<ChatListView />);
    const input = screen.getByPlaceholderText("Search conversations...");
    fireEvent.change(input, { target: { value: "nonexistent-place-xyz" } });
    expect(screen.getByText("No chats found")).toBeInTheDocument();
  });

  it("never opens a realtime channel (chat-only realtime)", async () => {
    render(<ChatListView />);
    expect(await screen.findByText(/leaving from the main gate now/i)).toBeInTheDocument();
    expect(supabase.channel).not.toHaveBeenCalled();
    expect(CHAT_LIST_POLL_MS + CHAT_LIST_POLL_JITTER_MS).toBe(30_000);
  });

  it("polls previews: a new message shows within one 25-30s tick", async () => {
    vi.useFakeTimers();
    try {
      render(<ChatListView />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText(/leaving from the main gate now/i)).toBeInTheDocument();

      listData = [
        {
          loop_id: "loop-1",
          content: "Reached the gate, come fast",
          created_at: nowIso(0),
          user_id: "rider-2",
        },
        ...listRows,
      ];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(screen.getByText(/reached the gate, come fast/i)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("search matches the sender first name in the preview", async () => {
    render(<ChatListView />);
    expect(await screen.findByText("Alex: Leaving from the main gate now")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Search conversations..."), {
      target: { value: "priya" },
    });
    expect(screen.queryByText("Vijayawada Station")).not.toBeInTheDocument();
    expect(screen.getByText("Amaravati")).toBeInTheDocument();
  });

  it("returns home from the empty state via Explore Campus Rides", () => {
    mockUseLoop.mockReturnValue({ ...baseContext, userJoinedLoops: [], chatLoops: [] });
    render(<ChatListView />);
    fireEvent.click(screen.getByText("Explore Campus Rides"));
    expect(baseContext.setView).toHaveBeenCalledWith("home");
  });
});
