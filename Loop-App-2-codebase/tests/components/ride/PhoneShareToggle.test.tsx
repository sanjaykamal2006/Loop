import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { PhoneShareToggle } from "@/components/ride/PhoneShareToggle";
import type { ThemeClasses } from "@/lib/types";

const db = vi.hoisted(() => ({
  shared: false,
  updateError: null as { message: string } | null,
  updatePayloads: [] as unknown[],
  eqCalls: [] as [string, string][],
  rpcCalls: [] as [string, unknown][],
  loadGate: null as Promise<void> | null,
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: vi.fn((name: string, args: { p_shared: boolean }) => {
      db.rpcCalls.push([name, args]);
      return Promise.resolve(
        db.updateError
          ? { data: null, error: db.updateError }
          : { data: args.p_shared, error: null }
      );
    }),
    from: vi.fn(() => ({
      select: vi.fn(() => {
        const chain: Record<string, unknown> = {};
        chain.eq = vi.fn(() => chain);
        chain.maybeSingle = vi.fn(async () => {
          if (db.loadGate) await db.loadGate;
          return { data: { phone_shared: db.shared }, error: null };
        });
        return chain;
      }),
      update: vi.fn((payload: { phone_shared: boolean }) => {
        db.updatePayloads.push(payload);
        const chain: Record<string, unknown> = {};
        chain.eq = vi.fn((col: string, val: string) => {
          db.eqCalls.push([col, val]);
          return chain;
        });
        chain.select = vi.fn(() =>
          Promise.resolve(
            db.updateError
              ? { data: null, error: db.updateError }
              : { data: [{ phone_shared: payload.phone_shared }], error: null }
          )
        );
        return chain;
      }),
    })),
  },
}));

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

function renderToggle(overrides: Record<string, unknown> = {}) {
  const onSharingChange = vi.fn();
  render(
    <PhoneShareToggle
      loopId="loop-1"
      userId="user-1"
      hasOwnPhone={true}
      theme={theme}
      onSharingChange={onSharingChange}
      {...overrides}
    />
  );
  return { onSharingChange };
}

describe("PhoneShareToggle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.shared = false;
    db.updateError = null;
    db.updatePayloads = [];
    db.eqCalls = [];
    db.rpcCalls = [];
    db.loadGate = null;
  });

  it("renders off by default with honest consent copy", async () => {
    const { onSharingChange } = renderToggle();
    const toggle = await screen.findByRole("switch", { name: /share my number/i });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(screen.getByText("Share my number")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "false");
    // One short essential consent line, no long description.
    expect(
      screen.getByText(/only members who also share see your number, from 2 hours before departure/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/this applies to this ride only/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/opt in again/i)).not.toBeInTheDocument();
    expect(onSharingChange).toHaveBeenCalledWith(false);
    // Normal switch proportions (52x32 track), clearly off: grey
    // track, muted knob on the left — not a stretched pill.
    const track = screen.getByTestId("phone-share-track");
    expect(track.className).toContain("w-[52px]");
    expect(track.className).toContain("h-8");
    expect(track.className).toContain("bg-zinc-800");
    expect(track.firstElementChild?.className).toContain("translate-x-0");
  });

  it("on state is a yellow track with the knob on the right", async () => {
    db.shared = true;
    renderToggle();
    const toggle = await screen.findByRole("switch", { name: /share my number/i });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    const track = screen.getByTestId("phone-share-track");
    expect(track.className).toContain("bg-[#FFC554]");
    expect(track.firstElementChild?.className).toContain("translate-x-5");
  });

  it("stays disabled until the DB value loads (no guessed state)", async () => {
    let release!: () => void;
    db.loadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderToggle();
    const toggle = screen.getByRole("switch", { name: /share my number/i });
    expect(toggle).toBeDisabled();
    release();
    await waitFor(() => expect(toggle).toBeEnabled());
  });

  it("turning on writes the member's own row and flips only on success", async () => {
    const { onSharingChange } = renderToggle();
    const toggle = await screen.findByRole("switch", { name: /share my number/i });
    await waitFor(() => expect(toggle).toBeEnabled());

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(db.rpcCalls).toEqual([
      ["set_loop_phone_sharing", { p_loop_id: "loop-1", p_shared: true }],
    ]);
    expect(onSharingChange).toHaveBeenLastCalledWith(true);
  });

  it("failed write keeps the old state and surfaces the error", async () => {
    db.updateError = { message: "rls denied" };
    const { toast } = await import("@/components/ui/NativeToast");
    renderToggle();
    const toggle = await screen.findByRole("switch", { name: /share my number/i });
    await waitFor(() => expect(toggle).toBeEnabled());

    fireEvent.click(toggle);

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't update/i);
  });

  it("warns when there is no profile number to share", async () => {
    renderToggle({ hasOwnPhone: false });
    expect(
      await screen.findByText(/add a number in profile first/i)
    ).toBeInTheDocument();
  });
});
