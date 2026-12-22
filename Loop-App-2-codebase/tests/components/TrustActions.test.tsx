import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import TrustActions from "@/components/sections/TrustActions";
import RouteSelectorCard from "@/components/create/RouteSelectorCard";

const db = vi.hoisted(() => ({
  blockedIds: [] as string[],
  inserts: [] as { table: string; row: Record<string, unknown> }[],
  deletes: [] as { table: string; row: Record<string, unknown> }[],
  rpcs: [] as { fn: string; args: Record<string, unknown> }[],
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: { getSession: vi.fn(() => Promise.resolve({ data: { session: null } })) },
    rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
      db.rpcs.push({ fn, args });
      if (fn === "submit_report") return Promise.resolve({ data: "report-1", error: null });
      if (fn === "undo_report") return Promise.resolve({ data: true, error: null });
      return Promise.resolve({ data: null, error: null });
    }),
    from: vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() =>
          Promise.resolve({
            data: db.blockedIds.map((blocked_id) => ({ blocked_id })),
            error: null,
          })
        ),
      })),
      insert: vi.fn((row: Record<string, unknown>) => {
        db.inserts.push({ table, row });
        return Promise.resolve({ error: null });
      }),
      delete: vi.fn(() => ({
        match: vi.fn((row: Record<string, unknown>) => {
          db.deletes.push({ table, row });
          return Promise.resolve({ error: null });
        }),
      })),
    })),
  },
}));

vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

function renderTrust() {
  return render(
    <TrustActions
      currentUserId="me"
      targetUserId="them"
      targetName="Rider One"
      loopId="loop-1"
      departureTime={new Date(Date.now() - 3 * 3600000).toISOString()}
      isDark
      mutedText="text-zinc-400"
    />
  );
}

describe("TrustActions", () => {
  beforeEach(() => {
    db.blockedIds = [];
    db.inserts = [];
    db.deletes = [];
    db.rpcs = [];
  });

  it("sends a categorized report with honest copy and no promise", async () => {
    renderTrust();
    fireEvent.click(screen.getByRole("button", { name: /report/i }));
    expect(screen.getByText(/only co-riders who actually took the ride/i)).toBeInTheDocument();
    expect(screen.getByText(/5 different co-riders/i)).toBeInTheDocument();
    expect(screen.getByText(/at least 3 different rides/i)).toBeInTheDocument();
    expect(screen.getByText(/2 hours after departure/i)).toBeInTheDocument();
    expect(screen.getByText(/doesn't guarantee action/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /unsafe behaviour/i }));
    fireEvent.change(screen.getByLabelText(/report note/i), {
      target: { value: "  Drove dangerously  " },
    });
    fireEvent.click(screen.getByRole("button", { name: /send report/i }));
    await waitFor(() =>
      expect(db.rpcs.some((r) => r.fn === "submit_report")).toBe(true)
    );
    expect(db.rpcs.find((r) => r.fn === "submit_report")?.args).toEqual({
      p_reported_id: "them",
      p_category: "unsafe",
      p_note: "Drove dangerously",
      p_loop_id: "loop-1",
    });
    // Undo is offered after sending.
    fireEvent.click(await screen.findByRole("button", { name: /undo report/i }));
    await waitFor(() =>
      expect(db.rpcs.some((r) => r.fn === "undo_report")).toBe(true)
    );
  });

  it("blocks only after confirming, with mutual-effect copy", async () => {
    renderTrust();
    const blockBtn = await screen.findByRole("button", { name: /^block$/i });
    await waitFor(() => expect(blockBtn).not.toBeDisabled());
    fireEvent.click(blockBtn);
    expect(screen.getByText(/won't be notified/i)).toBeInTheDocument();
    expect(db.inserts).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /block rider one/i }));
    await waitFor(() => expect(db.inserts).toHaveLength(1));
    expect(db.inserts[0]).toEqual({
      table: "user_blocks",
      row: { blocker_id: "me", blocked_id: "them" },
    });
    expect(await screen.findByRole("button", { name: /unblock/i })).toBeInTheDocument();
  });

  it("shows blocked state and unblocks", async () => {
    db.blockedIds = ["them"];
    renderTrust();
    expect(await screen.findByText(/you've blocked rider one/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /unblock/i }));
    await waitFor(() => expect(db.deletes).toHaveLength(1));
    expect(db.deletes[0]).toEqual({
      table: "user_blocks",
      row: { blocker_id: "me", blocked_id: "them" },
    });
  });
});

describe("RouteSelectorCard common-place picker", () => {
  it("picks canonical places from the sheet and keeps Other as free text", () => {
    const setStartPoint = vi.fn();
    const setDest = vi.fn();
    const { rerender } = render(
      <RouteSelectorCard
        startPoint=""
        setStartPoint={setStartPoint}
        dest="Vijayawada Airport"
        setDest={setDest}
        onSwap={vi.fn()}
        cardBg="bg-zinc-900"
        border="border-white/10"
        isDark
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /starting point common places/i }));
    fireEvent.click(screen.getByRole("option", { name: "VIT-AP Campus" }));
    expect(setStartPoint).toHaveBeenCalledWith("VIT-AP Campus");
    // Destination already holds a canonical place: sheet marks it selected.
    fireEvent.click(screen.getByRole("button", { name: /destination common places/i }));
    expect(screen.getByRole("option", { name: /Vijayawada Airport/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    // Other clears the picked place and leaves the free-text input.
    fireEvent.click(screen.getByRole("option", { name: /Other/ }));
    expect(setDest).toHaveBeenCalledWith("");
    rerender(
      <RouteSelectorCard
        startPoint="Hostel D"
        setStartPoint={setStartPoint}
        dest=""
        setDest={setDest}
        onSwap={vi.fn()}
        cardBg="bg-zinc-900"
        border="border-white/10"
        isDark
      />
    );
    expect(screen.getByPlaceholderText("Where from?")).toHaveValue("Hostel D");
  });

  it("swap button in the notch of the one outer route box fires onSwap", () => {
    const onSwap = vi.fn();
    render(
      <RouteSelectorCard
        startPoint="VIT-AP Campus"
        setStartPoint={vi.fn()}
        dest="Vijayawada Airport"
        setDest={vi.fn()}
        onSwap={onSwap}
        cardBg="bg-zinc-900"
        border="border-white/10"
        isDark
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: /swap starting point and destination/i })
    );
    expect(onSwap).toHaveBeenCalledTimes(1);
    // Both endpoints keep their own Common pill.
    expect(
      screen.getByRole("button", { name: /starting point common places/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /destination common places/i })
    ).toBeInTheDocument();
  });
});
