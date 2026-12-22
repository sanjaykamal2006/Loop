import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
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

function renderCard() {
  render(
    <ProfileQuickActionsCard
      onNavigate={vi.fn()}
      notifEnabled={false}
      onToggleNotifications={vi.fn(async () => {})}
      onTestAlert={vi.fn(async () => {})}
      cardBg="bg-zinc-900"
      border="border-white/10"
      mutedText="text-zinc-400"
      isDark
    />
  );
}

describe("ProfileQuickActionsCard (settings)", () => {
  it("guide and download are NOT in the profile card (gear Settings owns them)", () => {
    renderCard();
    expect(
      screen.queryByRole("button", { name: /how loop works/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /download my data/i })
    ).not.toBeInTheDocument();
    const section = screen.getByRole("region", { name: /profile settings/i });
    expect(Array.from(section.children)[0]).toHaveTextContent("My Rides");
  });

  it("each feature row keeps its own icon colour (not one accent)", () => {
    renderCard();
    const html = document.body.innerHTML;
    for (const cls of [
      "text-purple-400", // my rides
      "text-blue-400", // trusted drivers
      "text-amber-400", // expected fares
      "text-rose-400", // blocked people
    ]) {
      expect(html).toContain(cls);
    }
  });
});
