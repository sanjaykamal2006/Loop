import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import ProfileQuickActionsCard from "@/components/profile/ProfileQuickActionsCard";

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => ({
    session: { user: { id: "u1" } },
    theme: {
      isDark: true,
      isPaper: false,
      border: "border-white/10",
      cardBg: "bg-zinc-900",
      mutedText: "text-zinc-400",
      modalBackdrop: "bg-black/60",
    },
  }),
}));
vi.mock("@/lib/haptics", () => ({ triggerHaptic: vi.fn() }));
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: vi.fn(async () => ({ data: [], error: null })), from: vi.fn() },
}));

function renderCard(onExportData = vi.fn(async () => {})) {
  render(
    <ProfileQuickActionsCard
      onNavigate={vi.fn()}
      notifEnabled={false}
      onToggleNotifications={vi.fn(async () => {})}
      onTestAlert={vi.fn(async () => {})}
      onExportData={onExportData}
      cardBg="bg-zinc-900"
      border="border-white/10"
      mutedText="text-zinc-400"
      isDark
    />
  );
  return onExportData;
}

describe("ProfileQuickActionsCard (settings)", () => {
  it("download asks for confirmation before anything downloads", () => {
    const onExportData = renderCard();
    fireEvent.click(screen.getByRole("button", { name: /Download my data/i }));
    // Confirmation first: no download yet.
    expect(onExportData).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("Download your data?")).toBeInTheDocument();

    // Cancel: still no download, dialog closes.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onExportData).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Confirm: download starts exactly once.
    fireEvent.click(screen.getByRole("button", { name: /Download my data/i }));
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(onExportData).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("guide is reachable from settings", () => {
    renderCard();
    fireEvent.click(
      screen.getByRole("button", { name: /open the user guide/i })
    );
    expect(
      screen.getByRole("dialog", { name: /how loop works/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/Split rides, save money/i)).toBeInTheDocument();
  });
  it("guide and download are the first two settings rows, in that order", () => {
    renderCard();
    const section = screen.getByRole("region", { name: /profile settings/i });
    const rows = Array.from(section.children);
    expect(rows[0]).toHaveTextContent("How Loop works");
    expect(rows[1]).toHaveTextContent("Download my data");
    expect(rows[2]).toHaveTextContent("My Rides");
  });

  it("each feature row keeps its own icon colour (not one accent)", () => {
    renderCard();
    const html = document.body.innerHTML;
    for (const cls of [
      "text-fuchsia-400", // guide
      "text-purple-400", // my rides
      "text-blue-400", // trusted drivers
      "text-amber-400", // expected fares
      "text-rose-400", // blocked people
      "text-teal-400", // download
    ]) {
      expect(html).toContain(cls);
    }
  });
});
