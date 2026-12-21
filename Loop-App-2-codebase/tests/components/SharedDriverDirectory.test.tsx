import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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
};

let directoryRows: unknown[] = [];
let directoryError: unknown = null;
let addResult: { data: unknown; error: unknown } = {
  data: [{ id: "d-new", created: true }],
  error: null,
};
let voteError: unknown = null;
let reportError: unknown = null;

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: vi.fn((fn: string, args?: unknown) => {
      calls.rpc.push({ fn, args });
      if (fn === "get_shared_trusted_drivers") {
        return Promise.resolve({ data: directoryRows, error: directoryError });
      }
      if (fn === "add_shared_trusted_driver") {
        return Promise.resolve(addResult);
      }
      return Promise.resolve({ data: null, error: null });
    }),
    from: vi.fn((table: string) => ({
      upsert: vi.fn((payload: unknown, opts: unknown) => {
        calls.upserts.push({ table, payload, opts });
        return Promise.resolve({ data: null, error: voteError });
      }),
      insert: vi.fn((payload: unknown) => {
        calls.inserts.push({ table, payload });
        return Promise.resolve({ data: null, error: reportError });
      }),
    })),
  },
}));

const row = (over: Record<string, unknown>) => ({
  id: "d-1",
  driver_name: "Raju",
  vehicle_type: "auto",
  plate_number: "AP39AB1234",
  plate_normalized: "AP39AB1234",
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
    directoryRows = [];
    directoryError = null;
    addResult = { data: [{ id: "d-new", created: true }], error: null };
    voteError = null;
    reportError = null;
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
        plate_number: "AP39CD5678",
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
    expect(screen.getByText("AP39AB1234")).toBeInTheDocument();
    // 4 votes: no counts shown, even though the payload carries them.
    expect(screen.getByText(/Not enough ratings yet/)).toBeInTheDocument();
    expect(screen.queryByText(/3 of 4/)).not.toBeInTheDocument();
    // 9 votes: X of Y shown.
    expect(screen.getByText(/7 of 9 students recommend/)).toBeInTheDocument();
    // No phone numbers / call links in the directory.
    expect(screen.queryByText(/Call/)).not.toBeInTheDocument();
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

  it("add-driver form has no phone field and sends name+vehicle+plate only", async () => {
    render(<SharedDriverDirectory />);
    await screen.findByText(/No shared drivers yet/);

    fireEvent.click(screen.getByText("Add a driver for everyone"));
    expect(
      screen.getByText(/Phone numbers are not\s+published — there is no phone field/)
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/9876543210/)).not.toBeInTheDocument();
    expect(screen.queryByText("Phone Number")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Auto"));
    fireEvent.change(screen.getByPlaceholderText("Driver's Name"), {
      target: { value: "Raju" },
    });
    fireEvent.change(screen.getByPlaceholderText("AP39AB1234"), {
      target: { value: "ap39ab1234" },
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
      p_plate_number: "AP39AB1234",
    });
    expect(JSON.stringify(add?.args)).not.toMatch(/phone/i);
  });

  it("rejects a phone number in the driver name before any RPC", async () => {
    render(<SharedDriverDirectory />);
    await screen.findByText(/No shared drivers yet/);
    fireEvent.click(screen.getByText("Add a driver for everyone"));
    fireEvent.click(screen.getByText("Auto"));
    fireEvent.change(screen.getByPlaceholderText("Driver's Name"), {
      target: { value: "Raju 9876543210" },
    });
    fireEvent.change(screen.getByPlaceholderText("AP39AB1234"), {
      target: { value: "AP39AB1234" },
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
      screen.getByText(/records your report for review/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/not removed automatically/)
    ).toBeInTheDocument();

    fireEvent.change(
      screen.getByPlaceholderText(/Wrong plate/),
      { target: { value: "Wrong plate" } }
    );
    fireEvent.click(screen.getByText("Send Report"));
    await waitFor(() => expect(calls.inserts).toHaveLength(1));
    expect(calls.inserts[0]).toEqual({
      table: "shared_driver_reports",
      payload: { driver_id: "d-1", reporter_id: "u1", reason: "Wrong plate" },
    });
  });

  it("shows an honest load failure, not an empty directory", async () => {
    directoryError = { message: "boom" };
    render(<SharedDriverDirectory />);
    expect(
      await screen.findByText(/Couldn't load the shared directory/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/No shared drivers yet/)).not.toBeInTheDocument();
  });
});
