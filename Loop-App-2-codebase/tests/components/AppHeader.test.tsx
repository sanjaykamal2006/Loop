import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import AppHeader from "@/components/sections/AppHeader";

const mockSetView = vi.fn();
const mockFetchLoops = vi.fn();
const mockFetchUserMemberships = vi.fn();
const mockTriggerSos = vi.fn();

const defaultContext = {
  view: "home",
  setView: mockSetView,
  selectedLoop: null,
  theme: {
    isDark: true,
    border: "border-zinc-800",
    cardBg: "bg-zinc-900",
    mutedText: "text-zinc-400",
  },
  fetchLoops: mockFetchLoops,
  fetchUserMemberships: mockFetchUserMemberships,
  chatSource: "home",
  userJoinedLoops: [],
  activeLoops: [],
  setTheme: vi.fn(),
  profile: { theme: "dark" },
  setShowEmergencyContactModal: vi.fn(),
  setShowTermsModal: vi.fn(),
  setShowTeluguGuideModal: vi.fn(),
  setShowCreatorModal: vi.fn(),
  setShowBuyCoffeeModal: vi.fn(),
  toggleMessageSearch: vi.fn(),
  toggleChatSearch: vi.fn(),
  triggerSos: mockTriggerSos,
};

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => defaultContext,
}));

vi.mock("@/components/ui/NativeToast", () => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn().mockReturnThis(),
    })),
    removeChannel: vi.fn(),
  },
}));

describe("AppHeader Component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    defaultContext.view = "home";
  });

  it("renders LOOP title and refresh button on home view", async () => {
    render(<AppHeader />);

    expect(screen.getByText("LOOP")).toBeInTheDocument();
    expect(screen.getByText("Rides go better in Loop.")).toBeInTheDocument();

    const refreshBtn = screen.getByLabelText("Refresh rides");
    expect(refreshBtn).toBeInTheDocument();
  });

  it("home header has small route-alerts and SOS icons near refresh; SOS triggers, bell toggles panel", () => {
    const onToggle = vi.fn();
    window.addEventListener("loop:toggle-route-alerts", onToggle);
    render(<AppHeader />);

    const sos = screen.getByTestId("header-sos-btn");
    expect(sos).toHaveAttribute("aria-label", "Emergency SOS — message your emergency contact");
    fireEvent.click(sos);
    expect(mockTriggerSos).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("route-alerts-toggle-btn"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    window.removeEventListener("loop:toggle-route-alerts", onToggle);

    // Install is icon-only now (no wide pill crowding the logo).
    expect(screen.queryByText("Install App")).not.toBeInTheDocument();
  });

  it("create header: back arrow, New Loop title, small SOS, and no X button", () => {
    defaultContext.view = "create";
    render(<AppHeader />);
    expect(screen.getByRole("button", { name: /go back/i })).toBeInTheDocument();
    expect(screen.getByText("New Loop")).toBeInTheDocument();
    expect(screen.getByTestId("header-sos-btn")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /cancel creation/i })).not.toBeInTheDocument();
  });

  it("SOS icon is in the header on profile and past-loops too, not floating", () => {
    defaultContext.view = "profile";
    const { unmount } = render(<AppHeader />);
    expect(screen.getByTestId("header-sos-btn")).toBeInTheDocument();
    unmount();
    defaultContext.view = "past-loops";
    render(<AppHeader />);
    fireEvent.click(screen.getByTestId("header-sos-btn"));
    expect(mockTriggerSos).toHaveBeenCalled();
  });

  it("triggers refresh on refresh button click", async () => {
    mockFetchLoops.mockResolvedValueOnce([]);
    mockFetchUserMemberships.mockResolvedValueOnce([]);

    render(<AppHeader />);

    const refreshBtn = screen.getByLabelText("Refresh rides");
    fireEvent.click(refreshBtn);

    expect(mockFetchLoops).toHaveBeenCalledWith(true);
    expect(mockFetchUserMemberships).toHaveBeenCalledWith(true);
  });

  it("renders compact theme slider in settings dropdown on profile view", () => {
    defaultContext.view = "profile";
    render(<AppHeader />);

    const settingsBtn = screen.getByLabelText("Open settings menu");
    fireEvent.click(settingsBtn);

    expect(screen.getByRole("radiogroup", { name: /select app theme/i })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /paper theme/i })).toBeInTheDocument();

    const paperRadio = screen.getByRole("radio", { name: /paper theme/i });
    fireEvent.click(paperRadio);

    expect(defaultContext.setTheme).toHaveBeenCalledWith("paper");
  });

  it("settings menu closes via gear toggle, Close button, and Escape", () => {
    defaultContext.view = "profile";
    render(<AppHeader />);

    // Gear toggle + aria state
    const gear = screen.getByLabelText("Open settings menu");
    expect(gear).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(gear);
    expect(screen.getByLabelText("Close settings menu")).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    fireEvent.click(screen.getByLabelText("Close settings menu"));
    expect(screen.queryByRole("menu", { name: /settings/i })).not.toBeInTheDocument();

    // Explicit Close button inside the menu
    fireEvent.click(screen.getByLabelText("Open settings menu"));
    fireEvent.click(screen.getByLabelText("Close settings"));
    expect(screen.queryByRole("menu", { name: /settings/i })).not.toBeInTheDocument();

    // Escape
    fireEvent.click(screen.getByLabelText("Open settings menu"));
    expect(screen.getByRole("menu", { name: /settings/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: /settings/i })).not.toBeInTheDocument();
  });
});
