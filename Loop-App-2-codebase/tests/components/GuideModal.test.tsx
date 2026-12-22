import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import GuideModal, { GUIDE_SECTIONS } from "@/components/sections/GuideModal";

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => ({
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

describe("GuideModal", () => {
  it("renders nothing while closed", () => {
    const { container } = render(<GuideModal isOpen={false} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("covers every feature with honest limits", () => {
    render(<GuideModal isOpen onClose={vi.fn()} />);
    const titles = GUIDE_SECTIONS.map((s) => s.title);
    for (const expected of [
      "Create a ride",
      "Join, leave or cancel",
      "Waiting list",
      "Chat and location",
      "Phone number sharing",
      "Female-only rides",
      "Route alerts",
      "Trusted drivers",
      "Expected fares",
      "Report and block",
      "SOS and emergency contact",
      "Notifications",
      "Your data and deleting",
    ]) {
      expect(titles).toContain(expected);
      expect(screen.getByRole("button", { name: expected })).toBeInTheDocument();
    }
    const all = GUIDE_SECTIONS.flatMap((s) => s.points).join(" ");
    // Honest limits that must never be softened away.
    expect(all).toMatch(/self-reported and not verified/i);
    expect(all).toMatch(/does not send it or dispatch help/i);
    expect(all).toMatch(/one-time GPS pin/i);
    expect(all).toMatch(/not live tracking/i);
    expect(all).toMatch(/only from 2 hours before departure/i);
    expect(all).toMatch(/Chat closes 1 day after departure/i);
    expect(all).toMatch(/held for 15 minutes/i);
    expect(all).toMatch(/best-effort, never guaranteed/i);
  });

  it("opens with a motivating hero and a 3-step Start here, not a bland list", () => {
    render(<GuideModal isOpen onClose={vi.fn()} />);
    expect(screen.getByText(/Don't pay for the whole auto/i)).toBeInTheDocument();
    expect(screen.getByText(/split the fare instead of paying alone/i)).toBeInTheDocument();
    expect(screen.getByText(/6 AM airport run/i)).toBeInTheDocument();
    expect(screen.getByText("Start here")).toBeInTheDocument();
    expect(screen.getByText("Find or create a ride")).toBeInTheDocument();
    expect(screen.getByText("Join & chat")).toBeInTheDocument();
    expect(screen.getByText("Ride & split")).toBeInTheDocument();
    // Every section carries a one-line hook teaser.
    for (const section of GUIDE_SECTIONS) {
      expect(section.hook.length).toBeGreaterThan(10);
      expect(screen.getByText(section.hook)).toBeInTheDocument();
    }
    // Searching hides the hero so results stay scannable.
    fireEvent.change(screen.getByLabelText("Search the guide"), {
      target: { value: "fares" },
    });
    expect(screen.queryByText(/Don't pay for the whole auto/i)).not.toBeInTheDocument();
  });

  it("accordion opens a section and search filters sections", () => {
    render(<GuideModal isOpen onClose={vi.fn()} />);
    // First section open by default.
    expect(screen.getByText(/Tap Create, pick From and To/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "SOS and emergency contact" }));
    expect(screen.getByText(/You must press send in WhatsApp\/SMS/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search the guide"), {
      target: { value: "fares" },
    });
    expect(screen.getByRole("button", { name: "Expected fares" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Route alerts" })
    ).not.toBeInTheDocument();
    expect(screen.getByText(/edit or delete your entries/i)).toBeInTheDocument();
  });
});
