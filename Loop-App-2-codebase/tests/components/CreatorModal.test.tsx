import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import CreatorModal from "@/components/sections/CreatorModal";

vi.mock("@/lib/LoopContext", () => ({
  useLoop: () => ({
    theme: {
      isDark: true,
      isPaper: false,
      mutedText: "text-zinc-400",
      accentText: "text-amber-400",
      modalBackdrop: "bg-black/60",
    },
  }),
}));
vi.mock("@/components/ui/NativeToast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

describe("CreatorModal channel cards", () => {
  it("has unambiguous sibling Open/Copy actions, no nested buttons, full email", () => {
    const { container } = render(<CreatorModal isOpen onClose={vi.fn()} />);

    // Full email is rendered (wraps instead of truncating).
    expect(screen.getByText("loopdeveloper8@gmail.com")).toBeInTheDocument();

    for (const title of ["GitHub", "LinkedIn", "Instagram", "Email"]) {
      expect(
        screen.getByRole("button", { name: new RegExp(`^Open ${title}:`) })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: `Copy ${title} handle` })
      ).toBeInTheDocument();
    }

    // No button nested inside another button / role=button card.
    expect(container.querySelector("button button")).toBeNull();
    expect(container.querySelector('[role="button"] button')).toBeNull();
  });
});
