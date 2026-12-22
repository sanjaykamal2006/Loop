import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import SharedDriverDirectory from "@/components/sections/SharedDriverDirectory";

const mockUseLoop = vi.fn();
vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => mockUseLoop(),
}));
vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/haptics", () => ({ triggerHaptic: vi.fn() }));

const calls = {
  rpc: [] as { fn: string; args?: unknown }[],
  upserts: [] as { table: string; payload: unknown; opts: unknown }[],
  inserts: [] as { table: string; payload: unknown }[],
  deletes: [] as { table: string; id: unknown }[],
};
let deleteResult: { data: unknown; error: unknown } = { data: [{ id: "d-1" }], error: null };

let directoryRows: unknown[] = [];
let directoryError: unknown = null;
let addResult: { data: unknown; error: unknown } = {
  data: [{ id: "d-new", created: true }],
  error: null,
};
let voteError: unknown = null;
let voteGate: Promise<void> | null = null;
let directoryGate: Promise<void> | null = null;
let reportError: unknown = null;

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: vi.fn((fn: string, args?: unknown) => {
      calls.rpc.push({ fn, args });
      if (fn === "get_shared_trusted_drivers") {
        const gate = directoryGate;
        directoryGate = null;
        const result = { data: directoryRows, error: directoryError };
        return gate ? gate.then(() => result) : Promise.resolve(result);
      }
      if (fn === "add_shared_trusted_driver") {
        return Promise.resolve(addResult);
      }
      return Promise.resolve({ data: null, error: null });
    }),
    from: vi.fn((table: string) => ({
      upsert: vi.fn((payload: unknown, opts: unknown) => {
        calls.upserts.push({ table, payload, opts });
        const gate = voteGate;
        voteGate = null;
        const result = { data: null, error: voteError };
        return gate ? gate.then(() => result) : Promise.resolve(result);
      }),
      insert: vi.fn((payload: unknown) => {
        calls.inserts.push({ table, payload });
        return Promise.resolve({ data: null, error: reportError });
      }),
      delete: vi.fn(() => ({
        eq: vi.fn((_col: string, id: unknown) => {
          calls.deletes.push({ table, id });
          return { select: vi.fn(() => Promise.resolve(deleteResult)) };
        }),
      })),
    })),
  },
}));

const row = (over: Record<string, unknown>) => ({
  id: "d-1",
  driver_name: "Raju",
  vehicle_type: "auto",
  phone_number: "9876543210",
  phone_normalized: "9876543210",
  added_by: "u2",
  is_mine: false,
  created_at: "2026-12-01T00:00:00Z",
  upvotes: 0,
  downvotes: 0,
  vote_count: 0,
  rating_percent: null,
  my_vote: null,
  ...over,
});

describe("SharedDriverDirectory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.rpc = [];
    calls.upserts = [];
    calls.inserts = [];
    calls.deletes = [];
    deleteResult = { data: [{ id: "d-1" }], error: null };
    directoryRows = [];
    directoryError = null;
    addResult = { data: [{ id: "d-new", created: true }], error: null };
    voteError = null;
    reportError = null;
    voteGate = null;
    directoryGate = null;
    mockUseLoop.mockReturnValue({
      session: { user: { id: "u1" } },
      theme: {
        isDark: true,
        border: "border-white/10",
        cardBg: "bg-zinc-900",
        mutedText: "text-zinc-400",
      },
    });
  });

  it("labels listings self-reported and hides ratings below 5 votes", async () => {
    directoryRows = [
      row({ id: "d-1", driver_name: "Raju", upvotes: 3, vote_count: 4, rating_percent: null }),
      row({
        id: "d-2",
        driver_name: "Laxmi",
        phone_number: "8765432109",
        upvotes: 7,
        downvotes: 2,
        vote_count: 9,
        rating_percent: 78,
      }),
    ];
    render(<SharedDriverDirectory />);

    expect(
      await screen.findByText(/Self-reported by Loop users — not verified by Loop/)
    ).toBeInTheDocument();
    expect(screen.getByText("Raju")).toBeInTheDocument();
    expect(screen.getByText("+91 98765 43210")).toBeInTheDocument();
    // Tap-to-call with the driver's number.
    expect(screen.getByLabelText("Call Raju")).toHaveAttribute(
      "href",
      "tel:+919876543210"
    );
    // 4 votes: no counts shown, even though the payload carries them.
    expect(screen.getByText(/Not enough ratings yet/)).toBeInTheDocument();
    expect(screen.queryByText(/3 of 4/)).not.toBeInTheDocument();
    // 9 votes: X of Y shown.
    expect(screen.getByText(/7 of 9 Loop members recommend/)).toBeInTheDocument();
    expect(screen.getAllByText("Call")).toHaveLength(2);
  });

  it("votes once per student and lets the vote change (upsert)", async () => {
    directoryRows = [row({})];
    render(<SharedDriverDirectory />);
    await screen.findByText("Raju");

    fireEvent.click(screen.getByLabelText("Recommend Raju"));
    await waitFor(() => expect(calls.upserts).toHaveLength(1));
    expect(calls.upserts[0]).toEqual({
      table: "shared_driver_votes",
      payload: { driver_id: "d-1", voter_id: "u1", vote: 1 },
      opts: { onConflict: "driver_id,voter_id" },
    });
    expect(
      await screen.findByText(/Your vote is counted/)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Don't recommend Raju"));
    await waitFor(() => expect(calls.upserts).toHaveLength(2));
    expect(calls.upserts[1].payload).toEqual({
      driver_id: "d-1",
      voter_id: "u1",
      vote: -1,
    });
  });

  it("add-driver form has a phone field, the consent line, and sends name+vehicle+phone", async () => {
    render(<SharedDriverDirectory />);
    await screen.findByText(/No shared drivers yet/);

    fireEvent.click(screen.getByText("Add a driver for everyone"));
    expect(
      screen.getByText(/Only add\s+drivers who agreed to share their number with signed-in Loop members/)
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/9876543210/)).toBeInTheDocument();
    expect(screen.getByText("Phone Number")).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Auto" }));
    fireEvent.change(screen.getByPlaceholderText("Driver's Name"), {
      target: { value: "Raju" },
    });
    fireEvent.change(screen.getByPlaceholderText("9876543210"), {
      target: { value: "+91 98765 43210" },
    });
    fireEvent.click(screen.getByText("Add to Shared Directory"));

    await waitFor(() =>
      expect(
        calls.rpc.some((c) => c.fn === "add_shared_trusted_driver")
      ).toBe(true)
    );
    const add = calls.rpc.find((c) => c.fn === "add_shared_trusted_driver");
    expect(add?.args).toEqual({
      p_driver_name: "Raju",
      p_vehicle_type: "auto",
      p_phone_number: "9876543210",
    });
  });

  it("rejects a phone number in the driver name before any RPC", async () => {
    render(<SharedDriverDirectory />);
    await screen.findByText(/No shared drivers yet/);
    fireEvent.click(screen.getByText("Add a driver for everyone"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Auto" }));
    fireEvent.change(screen.getByPlaceholderText("Driver's Name"), {
      target: { value: "Raju 9876543210" },
    });
    fireEvent.change(screen.getByPlaceholderText("9876543210"), {
      target: { value: "9876543210" },
    });
    fireEvent.click(screen.getByText("Add to Shared Directory"));
    await waitFor(() => {
      expect(
        calls.rpc.some((c) => c.fn === "add_shared_trusted_driver")
      ).toBe(false);
    });
  });

  it("records a report with honest copy", async () => {
    directoryRows = [row({})];
    render(<SharedDriverDirectory />);
    await screen.findByText("Raju");

    fireEvent.click(screen.getByLabelText("Report Raju"));
    expect(
      screen.getByText(/hides the listing from the directory right away/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/no review timeline/i)
    ).toBeInTheDocument();

    fireEvent.change(
      screen.getByPlaceholderText(/Wrong number/),
      { target: { value: "Wrong number" } }
    );
    fireEvent.click(screen.getByText("Send Report"));
    await waitFor(() => expect(calls.inserts).toHaveLength(1));
    expect(calls.inserts[0]).toEqual({
      table: "shared_driver_reports",
      payload: { driver_id: "d-1", reporter_id: "u1", reason: "Wrong number" },
    });
  });

  it("adder sees labelled Delete with confirmation; others see Report instead", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    directoryRows = [
      row({ id: "d-1", driver_name: "Mine", is_mine: true, added_by: "u1" }),
      row({ id: "d-2", driver_name: "Theirs", phone_number: "8765432109" }),
    ];
    render(<SharedDriverDirectory />);
    await screen.findByText("Mine");

    const deleteBtn = screen.getByLabelText("Delete Mine from the shared directory");
    expect(deleteBtn).toHaveTextContent("Delete");
    expect(screen.queryByLabelText(/Delete Theirs/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Report Theirs")).toBeInTheDocument();

    // Cancel keeps the entry and deletes nothing.
    fireEvent.click(deleteBtn);
    expect(
      await screen.findByText(/listing, its phone number and all member votes on it are/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Keep Driver"));
    expect(calls.deletes).toEqual([]);
    expect(screen.getByText("Mine")).toBeInTheDocument();

    // Confirm deletes own entry only.
    fireEvent.click(screen.getByLabelText("Delete Mine from the shared directory"));
    fireEvent.click(await screen.findByText("Yes, Delete Mine"));
    await waitFor(() => expect(calls.deletes).toHaveLength(1));
    expect(calls.deletes[0]).toEqual({ table: "shared_trusted_drivers", id: "d-1" });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Driver removed from the shared directory")
    );
    expect(screen.queryByText("Mine")).not.toBeInTheDocument();
    expect(screen.getByText("Theirs")).toBeInTheDocument();
  });

  it("a zero-row delete is reported honestly, entry stays", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    directoryRows = [row({ id: "d-1", driver_name: "Mine", is_mine: true, added_by: "u1" })];
    deleteResult = { data: [], error: null }; // RLS matched nothing
    render(<SharedDriverDirectory />);
    await screen.findByText("Mine");
    fireEvent.click(screen.getByLabelText("Delete Mine from the shared directory"));
    fireEvent.click(await screen.findByText("Yes, Delete Mine"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/Only the Loop member who added it can remove it/)
      )
    );
    expect(screen.getByText("Mine")).toBeInTheDocument();
  });

  it("cab filter chip matches car entries; chips wrap", async () => {
    directoryRows = [
      row({ id: "d-1", driver_name: "Auto Anna" }),
      row({ id: "d-2", driver_name: "Cab Kumar", vehicle_type: "car", phone_number: "8765432109" }),
    ];
    render(<SharedDriverDirectory />);
    await screen.findByText("Auto Anna");
    expect(screen.getAllByText("Cab").length).toBeGreaterThanOrEqual(2); // badge + filter chip

    const group = screen.getByRole("group", { name: "Filter shared drivers by vehicle type" });
    expect(group.className).toContain("flex-wrap");
    fireEvent.click(screen.getByRole("button", { name: "Cab" }));
    expect(screen.getByText("Cab Kumar")).toBeInTheDocument();
    expect(screen.queryByText("Auto Anna")).not.toBeInTheDocument();
  });

  it("shows an honest load failure, not an empty directory", async () => {
    directoryError = { message: "boom" };
    render(<SharedDriverDirectory />);
    expect(
      await screen.findByText(/Couldn't load the shared directory/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/No shared drivers yet/)).not.toBeInTheDocument();
  });

  it("voting updates in place: no Loading flash, list and scroll container stay mounted", async () => {
    directoryRows = [row({}), row({ id: "d-2", driver_name: "Kiran", phone_number: "8765432109" })];
    render(<SharedDriverDirectory />);
    await screen.findByText("Raju");
    const listBefore = screen.getByText("Raju").closest("div.flex-1");

    let releaseVote!: () => void;
    voteGate = new Promise<void>((r) => { releaseVote = r; });
    let releaseRefresh!: () => void;
    directoryGate = new Promise<void>((r) => { releaseRefresh = r; });

    fireEvent.click(screen.getByLabelText("Recommend Raju"));
    // Optimistic flip while the write is still in flight.
    expect(screen.getByLabelText("Recommend Raju")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Raju")).toBeInTheDocument();
    expect(screen.queryByText(/Loading shared drivers/)).not.toBeInTheDocument();

    releaseVote();
    // Silent refresh in flight: still no Loading flash, same list node.
    await waitFor(() => expect(calls.upserts).toHaveLength(1));
    expect(screen.getByText("Kiran")).toBeInTheDocument();
    expect(screen.queryByText(/Loading shared drivers/)).not.toBeInTheDocument();
    expect(screen.getByText("Raju").closest("div.flex-1")).toBe(listBefore);
    releaseRefresh();
    await waitFor(() =>
      expect(screen.getByLabelText("Recommend Raju")).toHaveAttribute("aria-pressed", "true")
    );
  });

  it("a failed vote rolls the optimistic flip back", async () => {
    const { toast } = await import("@/components/ui/NativeToast");
    directoryRows = [row({})];
    voteError = { message: "boom" };
    render(<SharedDriverDirectory />);
    await screen.findByText("Raju");
    fireEvent.click(screen.getByLabelText("Recommend Raju"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't save your vote. Please try again.")
    );
    expect(screen.getByLabelText("Recommend Raju")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/Your vote is counted/)).not.toBeInTheDocument();
  });
});
