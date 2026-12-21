import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import EmergencyContactModal from "@/components/sections/EmergencyContactModal";

const mockUseLoop = vi.fn();
vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => mockUseLoop(),
}));
vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

const saveEmergencyContacts = vi.fn();

function contextWith(contacts: unknown[]) {
  return {
    showEmergencyContactModal: true,
    setShowEmergencyContactModal: vi.fn(),
    emergencyContacts: contacts,
    saveEmergencyContacts,
    profile: { display_name: "Me", phone_number: "9876543210" },
    theme: {
      isDark: true,
      cardBg: "bg-zinc-900",
      border: "border-white/10",
      mutedText: "text-zinc-400",
      modalBackdrop: "bg-black/60",
    },
  };
}

describe("EmergencyContactModal own-number guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("warns inline and refuses to save the user's own number", () => {
    mockUseLoop.mockReturnValue(contextWith([]));
    render(<EmergencyContactModal />);

    fireEvent.change(screen.getByPlaceholderText(/Mom, Dad/), {
      target: { value: "Me" },
    });
    fireEvent.change(screen.getByPlaceholderText("98765 43210"), {
      target: { value: "9876543210" },
    });

    expect(screen.getByRole("alert")).toHaveTextContent(/your own number/i);

    fireEvent.click(screen.getByRole("button", { name: /save contact/i }));
    expect(saveEmergencyContacts).not.toHaveBeenCalled();
  });

  it("flags an already-saved contact that is the user's own number", () => {
    mockUseLoop.mockReturnValue(
      contextWith([
        { id: "ec-1", name: "Me", phone: "9876543210", relation: "Friend" },
      ])
    );
    render(<EmergencyContactModal />);
    expect(screen.getByText(/This is your own number/i)).toBeInTheDocument();
  });

  it("saves a different person's number", () => {
    mockUseLoop.mockReturnValue(contextWith([]));
    render(<EmergencyContactModal />);

    fireEvent.change(screen.getByPlaceholderText(/Mom, Dad/), {
      target: { value: "Mom" },
    });
    fireEvent.change(screen.getByPlaceholderText("98765 43210"), {
      target: { value: "9123456780" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save contact/i }));

    expect(saveEmergencyContacts).toHaveBeenCalledWith([
      expect.objectContaining({ name: "Mom", phone: "9123456780" }),
    ]);
  });
});
