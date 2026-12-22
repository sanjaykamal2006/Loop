import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import RouteAlertsPanel from "@/components/sections/RouteAlertsPanel";

const db = vi.hoisted(() => ({
  inserts: [] as { table: string; row: Record<string, unknown> }[],
}));

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => ({
    session: { user: { id: "user-1" } },
    theme: {
      isDark: true,
      isPaper: false,
      border: "border-white/10",
      cardBg: "bg-zinc-900",
      mutedText: "text-zinc-400",
    },
  }),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: vi.fn((table: string) => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "gte", "order"]) {
        chain[method] = vi.fn(() => chain);
      }
      chain.insert = vi.fn((row: Record<string, unknown>) => {
        db.inserts.push({ table, row });
        return Promise.resolve({ error: null });
      });
      chain.then = (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown
      ) =>
        Promise.resolve({ data: [], error: null }).then(
          onFulfilled,
          onRejected
        );
      return chain;
    }),
  },
}));

vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

async function expandPanel() {
  render(<RouteAlertsPanel />);
  fireEvent.click(screen.getByRole("button", { name: /route alerts/i }));
  await waitFor(() =>
    expect(screen.getByLabelText("Alert starting point")).toBeInTheDocument()
  );
}

describe("RouteAlertsPanel", () => {
  beforeEach(() => {
    db.inserts = [];
  });

  it("offers the common-places picker plus free text for both ends", async () => {
    await expandPanel();
    expect(screen.getByLabelText("From common places")).toBeInTheDocument();
    expect(screen.getByLabelText("To common places")).toBeInTheDocument();
    // App sheet, not a native select: 10 common places plus Other.
    expect(document.querySelector("select")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "From common places" }));
    expect(screen.getAllByRole("option")).toHaveLength(11);
    fireEvent.click(screen.getByRole("option", { name: "VIT-AP Campus" }));
    expect(screen.getByLabelText("Alert starting point")).toHaveValue(
      "VIT-AP Campus"
    );
    fireEvent.click(screen.getByRole("button", { name: "To common places" }));
    fireEvent.click(
      screen.getByRole("option", { name: "Vijayawada Railway Station" })
    );
    expect(screen.getByLabelText("Alert destination")).toHaveValue(
      "Vijayawada Railway Station"
    );
  });

  it("stores a typed alias as the canonical place", async () => {
    await expandPanel();
    fireEvent.change(screen.getByLabelText("Alert starting point"), {
      target: { value: "campus" },
    });
    fireEvent.change(screen.getByLabelText("Alert destination"), {
      target: { value: "BZA" },
    });
    const dateInput = document.querySelector('input[type="date"]');
    expect(dateInput).not.toBeNull();
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    fireEvent.change(dateInput as Element, { target: { value: tomorrow } });
    fireEvent.click(screen.getByRole("button", { name: /notify me/i }));
    await waitFor(() => expect(db.inserts).toHaveLength(1));
    expect(db.inserts[0]).toEqual({
      table: "route_alerts",
      row: {
        user_id: "user-1",
        from_location: "VIT-AP Campus",
        to_location: "Vijayawada Railway Station",
        travel_date: tomorrow,
      },
    });
  });

  it("description is one short line; long disclosure is gone (detail lives in the guide)", async () => {
    await expandPanel();
    expect(
      screen.getByText(
        /Private: get a best-effort push if a ride matching your route and date appears\./i
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/aliases like BZA and PNBS/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/at most one push per host/i)).not.toBeInTheDocument();
  });
});
