import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { PassengerList } from "@/components/ride/PassengerList";
import { PHONE_PLACEHOLDER } from "@/lib/phoneSharing";
import type { Loop, LoopMember, Profile, ThemeClasses } from "@/lib/types";

vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

const theme: ThemeClasses = {
  isDark: true,
  bg: "bg-black",
  text: "text-white",
  border: "border-white/10",
  cardBg: "bg-zinc-900",
  mutedText: "text-zinc-400",
  accentText: "text-[#FFC554]",
  accentBg: "bg-[#FFC554]",
  accentBgSubtle: "bg-[#FFC554]/10",
  accentBorder: "border-[#FFC554]",
  accentBorderSubtle: "border-[#FFC554]/20",
  primaryBtn: "bg-[#FFC554] text-black",
  accentColor: "#FFC554",
    modalBackdrop: "bg-black/70 backdrop-blur-md",
};

const departure = new Date(Date.now() + 5 * 3600_000).toISOString();
const loop: Loop = {
  id: "loop-1",
  creator_id: "host-1",
  destination: "Vijayawada",
  departure_time: departure,
  participants_limit: 4,
  is_female_only: false,
  expires_at: new Date(Date.now() + 10 * 3600_000).toISOString(),
  created_at: new Date().toISOString(),
  status: "open",
};
const profile: Profile = { display_name: "Me", theme: "dark", phone_number: "9000000001" };

function members(otherPhone: string | null): LoopMember[] {
  return [
    { user_id: "me-1", profiles: { display_name: "Me", phone_number: "9000000001" } },
    { user_id: "other-1", profiles: { display_name: "Other", phone_number: otherPhone } },
  ];
}

function renderList(otherPhone: string | null, viewerPhoneShared: boolean | null) {
  return render(
    <PassengerList
      loop={loop}
      loopMembers={members(otherPhone)}
      isLoadingMembers={false}
      sessionUserId="me-1"
      profile={profile}
      isCreator={false}
      isJoined={true}
      isPast={false}
      onSelectUser={vi.fn()}
      onRemoveMember={vi.fn()}
      theme={theme}
      viewerPhoneShared={viewerPhoneShared}
    />
  );
}

describe("PassengerList phone placeholder", () => {
  it("before 2h / no DB number: shows the honest placeholder, no call links", () => {
    renderList(null, true);
    expect(screen.getByText(PHONE_PLACEHOLDER)).toBeInTheDocument();
    expect(screen.queryByLabelText("Call passenger")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Message on WhatsApp")).not.toBeInTheDocument();
  });

  it("non-sharer viewer gets the same placeholder", () => {
    renderList(null, false);
    expect(screen.getByText(PHONE_PLACEHOLDER)).toBeInTheDocument();
  });

  it("when the DB returns a number, contact actions show and no placeholder", () => {
    renderList("9876543210", true);
    expect(screen.getByLabelText("Call passenger")).toHaveAttribute(
      "href",
      "tel:+919876543210"
    );
    expect(screen.queryByText(PHONE_PLACEHOLDER)).not.toBeInTheDocument();
  });
});
