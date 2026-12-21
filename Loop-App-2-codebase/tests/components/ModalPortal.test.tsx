import React from "react";
import { describe, it, expect, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import ModalPortal from "@/components/ui/ModalPortal";

function Dialog({ label }: { label: string }) {
  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[100] flex items-center justify-center">
        <div role="dialog" aria-modal="true" aria-label={label}>
          {label}
        </div>
      </div>
    </ModalPortal>
  );
}

describe("ModalPortal", () => {
  afterEach(() => {
    document.body.style.overflow = "";
    document.documentElement.classList.remove("loop-modal-open");
  });

  it("renders at body level, escaping a scrolled transformed view container", () => {
    // The app shell's view container is a scroll box with a retained
    // transform, which used to anchor fixed modals to the top of the
    // scrolled content. The portal must not live inside it.
    const { container } = render(
      <main
        data-testid="scroll-view"
        style={{ transform: "scale(1)", overflowY: "auto", height: 200 }}
      >
        <div style={{ height: 2000 }} />
        <Dialog label="View profile" />
      </main>
    );

    const dialog = screen.getByRole("dialog", { name: "View profile" });
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.closest(".loop-modal-portal")?.parentElement).toBe(document.body);
  });

  it("locks body scroll while open and restores it on close", () => {
    document.body.style.overflow = "auto";
    const { rerender } = render(<Dialog label="Terms" />);
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.documentElement.classList.contains("loop-modal-open")).toBe(true);

    rerender(<div />);
    expect(document.body.style.overflow).toBe("auto");
    expect(document.documentElement.classList.contains("loop-modal-open")).toBe(false);
  });

  it("keeps the lock until the last stacked modal closes", () => {
    const { rerender } = render(
      <>
        <Dialog label="Emergency contacts" />
        <Dialog label="Test alert" />
      </>
    );
    expect(document.body.style.overflow).toBe("hidden");

    rerender(<Dialog label="Emergency contacts" />);
    expect(document.body.style.overflow).toBe("hidden");

    rerender(<div />);
    expect(document.body.style.overflow).toBe("");
  });
});
