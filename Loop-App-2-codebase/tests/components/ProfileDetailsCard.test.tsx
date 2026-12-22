import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import ProfileDetailsCard from "@/components/profile/ProfileDetailsCard";
import type { Profile } from "@/lib/types";

const baseProfile: Profile = {
  display_name: "Test User",
  theme: "dark",
  gender: "female",
  bio: "hello",
  phone_number: "9876543210",
};

function renderCard(profile: Profile = baseProfile, genderLocked = false) {
  return render(
    <ProfileDetailsCard
      profile={profile}
      onAddPhone={vi.fn()}
      onRemovePhone={vi.fn()}
      onSelectGender={vi.fn()}
      genderLocked={genderLocked}
      cardBg="bg-zinc-900"
      border="border-white/10"
      mutedText="text-zinc-400"
      isDark
    />
  );
}

describe("ProfileDetailsCard", () => {
  it("phone row is word + number + Remove, with no phone icon", () => {
    const { container } = renderCard();
    expect(screen.getByText("Phone")).toBeInTheDocument();
    expect(screen.getByText(/\+91/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remove phone number" })
    ).toBeInTheDocument();
    // The only icon in the card is the gender info (i) button.
    expect(container.querySelectorAll("svg")).toHaveLength(1);
  });

  it("no visible Self-reported text; the i button explains in one sentence", () => {
    renderCard();
    expect(screen.queryByText("Self-reported")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Gender is self-reported by you/i)
    ).not.toBeInTheDocument();

    const info = screen.getByRole("button", {
      name: /About gender: self-reported, not verified/i,
    });
    expect(info).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(info);
    expect(info).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(/Gender is self-reported by you and not verified by Loop\./i)
    ).toBeInTheDocument();

    fireEvent.click(info);
    expect(
      screen.queryByText(/Gender is self-reported by you/i)
    ).not.toBeInTheDocument();
  });

  it("legacy prefer-not-to-say note stays short and honest", () => {
    renderCard({ ...baseProfile, gender: "unspecified" });
    expect(
      screen.getByText(/Currently: prefer not to say/i)
    ).toBeInTheDocument();
    expect(screen.queryByText("Self-reported")).not.toBeInTheDocument();
  });

  it("locked note stays while in an active female-only ride", () => {
    renderCard(baseProfile, true);
    expect(
      screen.getByText(/Locked while you're in an active female-only ride/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Male" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Female" })).toBeDisabled();
  });
});
