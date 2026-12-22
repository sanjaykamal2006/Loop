import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import ExpectedFaresModal from "@/components/sections/ExpectedFaresModal";

const mockUseLoop = vi.fn();

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => mockUseLoop(),
}));
vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/haptics", () => ({ triggerHaptic: vi.fn() }));

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), inserts: [] as any[], deletes: [] as string[] }));
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }));

const rpcRows = [
  {
    id: "f-1", user_id: "u1", from_location: "Campus", to_location: "Vijayawada Station",
    expected_fare: 50, vehicle_type: "auto", created_at: "2026-10-01T00:00:00Z",
    display_name: "Sanjay", avatar_url: null,
  },
  {
    id: "f-2", user_id: "u2", from_location: "Campus", to_location: "Amaravati",
    expected_fare: 90, vehicle_type: "bike", created_at: "2026-10-02T00:00:00Z",
    display_name: "Priya", avatar_url: null,
  },
];

const insertData = {
  id: "f-new", user_id: "u1", from_location: "Campus", to_location: "Amaravati",
  expected_fare: 60, vehicle_type: "bike", created_at: "2026-10-20T00:00:00Z",
  profiles: { display_name: "Sanjay", avatar_url: null },
};

const baseContext = {
  session: { user: { id: "u1" } },
  theme: {
    isDark: true, bg: "bg-black", border: "border-white/10",
    cardBg: "bg-zinc-900", mutedText: "text-zinc-400", text: "text-white",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserts = [];
  mocks.deletes = [];
  mocks.rpc.mockResolvedValue({ data: rpcRows, error: null });
  mocks.from.mockImplementation(() => {
    const q: any = {
      select: vi.fn(() => q),
      eq: vi.fn(() => q),
      order: vi.fn(() => q),
      // Own-fares direct read (owner-only policy) resolves with u1's row.
      then: (resolve: any) =>
        Promise.resolve({
          data: [
            {
              id: "f-1", user_id: "u1", from_location: "Campus",
              to_location: "Vijayawada Station", expected_fare: 50,
              vehicle_type: "auto", created_at: "2026-10-01T00:00:00Z",
            },
          ],
          error: null,
        }).then(resolve),
      insert: vi.fn((row: any) => { mocks.inserts.push(row); return q; }),
      single: vi.fn(() => Promise.resolve({ data: insertData, error: null })),
      delete: vi.fn(() => ({
        eq: vi.fn((_col: string, id: string) => {
          mocks.deletes.push(id);
          return Promise.resolve({ data: null, error: null });
        }),
      })),
    };
    return q;
  });
  mockUseLoop.mockReturnValue(baseContext);
});

describe("ExpectedFaresModal", () => {
  it("renders nothing while closed", () => {
    const { container } = render(<ExpectedFaresModal isOpen={false} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("loads the community fare board via the SECURITY DEFINER RPC", async () => {
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);

    expect(await screen.findByText("Vijayawada Station")).toBeInTheDocument();
    expect(screen.getByText("Amaravati")).toBeInTheDocument();
    expect(screen.getByText("₹50")).toBeInTheDocument();
    expect(screen.getByText("₹90")).toBeInTheDocument();
    // Owner entries are deletable; other members' entries are not.
    expect(screen.getByText("By You")).toBeInTheDocument();
    expect(screen.getByText("By Priya")).toBeInTheDocument();
    expect(screen.getAllByLabelText(/Delete fare to/)).toHaveLength(1);
    // Owner entries are editable; other members' entries are not.
    expect(screen.getAllByLabelText(/Edit fare to/)).toHaveLength(1);
    expect(screen.getByText("Your fares")).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith("get_expected_fares");
  });

  it("toasts a load failure when the RPC errors", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    mocks.rpc.mockRejectedValue({ message: "RPC down" });

    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to load expected fares");
    });
  });

  it("validates the add-fare form before writing anything", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    await screen.findByText("Vijayawada Station");

    const fromCallsAfterLoad = mocks.from.mock.calls.length;
    fireEvent.click(screen.getByText("+ Add Expected Fare"));
    // No destination → error
    fireEvent.click(screen.getByText("Save Expected Fare"));
    expect(toast.error).toHaveBeenCalledWith("Please enter a destination");

    // Destination but invalid amount → error
    fireEvent.change(screen.getByPlaceholderText("e.g. Railway Station / Airport"), { target: { value: "Amaravati" } });
    fireEvent.click(screen.getByText("Save Expected Fare"));
    expect(toast.error).toHaveBeenCalledWith("Please enter a valid fare amount");

    // Validation stopped the write: no new table call beyond the load.
    expect(mocks.from.mock.calls.length).toBe(fromCallsAfterLoad);
  });

  it("creates a fare entry, prepends it, and returns to the list", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    await screen.findByText("Vijayawada Station");

    fireEvent.click(screen.getByText("+ Add Expected Fare"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Bike" }));
    fireEvent.change(screen.getByPlaceholderText("e.g. Railway Station / Airport"), { target: { value: "Amaravati" } });
    fireEvent.change(screen.getByPlaceholderText("e.g. 150 (standard rate)"), { target: { value: "60" } });
    fireEvent.click(screen.getByText("Save Expected Fare"));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Expected fare added!");
    });
    expect(mocks.from).toHaveBeenCalledWith("expected_fares");
    expect(await screen.findByText("₹60")).toBeInTheDocument();
  });

  it("removes an owned fare entry", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    await screen.findByText("Vijayawada Station");

    fireEvent.click(screen.getByLabelText(/Delete fare to/));
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Fare entry removed");
    });
    expect(screen.queryByText("₹50")).not.toBeInTheDocument();
    expect(screen.getByText("₹90")).toBeInTheDocument();
  });

  it("filters the board with the search box when enough rows exist", async () => {
    // Search input appears only for >2 rows.
    mocks.rpc.mockResolvedValue({
      data: [
        ...rpcRows,
        { id: "f-3", user_id: "u3", from_location: "Campus", to_location: "KL University", expected_fare: 120, vehicle_type: "cab", created_at: "2026-10-03T00:00:00Z", display_name: "Ram", avatar_url: null },
      ],
      error: null,
    });
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    const search = await screen.findByPlaceholderText("Search route (e.g. Station, Airport)...");
    fireEvent.change(search, { target: { value: "university" } });
    expect(screen.getByText("KL University")).toBeInTheDocument();
    expect(screen.queryByText("Amaravati")).not.toBeInTheDocument();
  });

  it("own fares stay visible/deletable when outside the board window, with truncation note", async () => {
    // Board window full of other people's newer fares; own fare absent.
    mocks.rpc.mockResolvedValue({
      data: Array.from({ length: 200 }, (_, i) => ({
        id: `other-${i}`, user_id: `u${i + 10}`, from_location: "Campus",
        to_location: `Place ${i}`, expected_fare: 10 + i, vehicle_type: "auto",
        created_at: "2026-10-05T00:00:00Z", display_name: "Other", avatar_url: null,
      })),
      error: null,
    });
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    expect(await screen.findByText("Your fares")).toBeInTheDocument();
    expect(screen.getByText("Vijayawada Station")).toBeInTheDocument();
    expect(screen.getByLabelText(/Delete fare to/)).toBeInTheDocument();
    expect(screen.getByText(/newest 200 community fares/i)).toBeInTheDocument();
  });

  it("empty board is honest: member-posted, not official rates", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    mocks.from.mockImplementation(() => {
      const q: any = {
        select: vi.fn(() => q), eq: vi.fn(() => q), order: vi.fn(() => q),
        then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return q;
    });
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    expect(await screen.findByText("No fares posted yet")).toBeInTheDocument();
    expect(screen.getByText(/tap the button above to add the first one/)).toBeInTheDocument();
  });

  it("search with no match says so instead of claiming an empty board", async () => {
    mocks.rpc.mockResolvedValue({
      data: [
        ...rpcRows,
        { id: "f-3", user_id: "u3", from_location: "Campus", to_location: "KL University", expected_fare: 120, vehicle_type: "cab", created_at: "2026-10-03T00:00:00Z", display_name: "Ram", avatar_url: null },
      ],
      error: null,
    });
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    const search = await screen.findByPlaceholderText("Search route (e.g. Station, Airport)...");
    fireEvent.change(search, { target: { value: "zzzz" } });
    expect(await screen.findByText(/No fares match/)).toBeInTheDocument();
    expect(screen.queryByText("No fares posted yet")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Clear search"));
    expect(await screen.findByText("KL University")).toBeInTheDocument();
  });

  it("load failure offers retry instead of an empty board", async () => {
    mocks.rpc.mockRejectedValue({ message: "RPC down" });
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    expect(await screen.findByText(/Couldn't load fares/)).toBeInTheDocument();
    expect(screen.queryByText("No fares posted yet")).not.toBeInTheDocument();
    mocks.rpc.mockResolvedValue({ data: rpcRows, error: null });
    fireEvent.click(screen.getByText("Retry"));
    expect(await screen.findByText("Vijayawada Station")).toBeInTheDocument();
  });

  it("rejects an over-cap fare amount client-side", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    await screen.findByText("Vijayawada Station");
    fireEvent.click(screen.getByText("+ Add Expected Fare"));
    fireEvent.change(screen.getByPlaceholderText("e.g. Railway Station / Airport"), {
      target: { value: "Amaravati" },
    });
    fireEvent.change(screen.getByPlaceholderText("e.g. 150 (standard rate)"), {
      target: { value: "100001" },
    });
    fireEvent.click(screen.getByText("Save Expected Fare"));
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/maximum/i));
  });

  it("edits an owned fare: prefilled form, same validation, insert-new + delete-old", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    await screen.findByText("Vijayawada Station");

    fireEvent.click(screen.getByLabelText(/Edit fare to Vijayawada Station/));
    expect(screen.getByText("Edit Expected Fare")).toBeInTheDocument();
    // Prefilled from the entry.
    expect(screen.getByPlaceholderText("e.g. Railway Station / Airport")).toHaveValue("Vijayawada Station");
    expect(screen.getByPlaceholderText("e.g. 150 (standard rate)")).toHaveValue(50);

    // Same validation as add: blank destination writes nothing.
    fireEvent.change(screen.getByPlaceholderText("e.g. Railway Station / Airport"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Save Changes"));
    expect(toast.error).toHaveBeenCalledWith("Please enter a destination");
    expect(mocks.inserts).toHaveLength(0);

    fireEvent.change(screen.getByPlaceholderText("e.g. Railway Station / Airport"), { target: { value: "Amaravati" } });
    fireEvent.change(screen.getByPlaceholderText("e.g. 150 (standard rate)"), { target: { value: "60" } });
    fireEvent.click(screen.getByText("Save Changes"));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Expected fare updated!");
    });
    expect(mocks.inserts).toEqual([
      expect.objectContaining({
        user_id: "u1", from_location: "Campus", to_location: "Amaravati",
        expected_fare: 60, vehicle_type: "auto",
      }),
    ]);
    // Old entry removed after the new one saved (no UPDATE policy).
    expect(mocks.deletes).toEqual(["f-1"]);
    expect(await screen.findByText("₹60")).toBeInTheDocument();
    expect(screen.queryByText("₹50")).not.toBeInTheDocument();
  });

  it("cancel on the edit form writes nothing and returns to the list", async () => {
    render(<ExpectedFaresModal isOpen onClose={vi.fn()} />);
    await screen.findByText("Vijayawada Station");
    fireEvent.click(screen.getByLabelText(/Edit fare to Vijayawada Station/));
    fireEvent.change(screen.getByPlaceholderText("e.g. 150 (standard rate)"), { target: { value: "999" } });
    fireEvent.click(screen.getByText("Cancel"));
    expect(await screen.findByText("Your fares")).toBeInTheDocument();
    expect(mocks.inserts).toHaveLength(0);
    expect(mocks.deletes).toHaveLength(0);
    expect(screen.getByText("₹50")).toBeInTheDocument();
  });
});
