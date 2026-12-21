import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import DeleteAccountModal from "@/components/profile/DeleteAccountModal";
import { supabase } from "@/lib/supabase";
import { toast } from "@/components/ui/NativeToast";

vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
      signOut: vi.fn(),
    },
  },
}));

vi.mock("@/components/ui/NativeToast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe("DeleteAccountModal Component", () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not render when isOpen is false", () => {
    const { container } = render(
      <DeleteAccountModal
        isOpen={false}
        onClose={onClose}
        cardBg="bg-zinc-900"
        border="border-white/10"
        mutedText="text-zinc-400"
        isDark={true}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders modal dialog and triggers onClose when Cancel is clicked", () => {
    render(
      <DeleteAccountModal
        isOpen={true}
        onClose={onClose}
        cardBg="bg-zinc-900"
        border="border-white/10"
        mutedText="text-zinc-400"
        isDark={true}
      />
    );

    expect(screen.getByText("Delete Account?")).toBeInTheDocument();
    const cancelButton = screen.getByText("Cancel");
    fireEvent.click(cancelButton);
    expect(onClose).toHaveBeenCalled();
  });

  it("handles successful account deletion flow", async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({
      data: { session: { access_token: "mock_token" } as any },
      error: null,
    });
    vi.mocked(supabase.auth.signOut).mockResolvedValueOnce({ error: null });

    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: true }),
      })
    ) as any;
    const reloadMock = vi.fn();
    Object.defineProperty(window, "location", {
      value: { ...window.location, reload: reloadMock },
      writable: true,
      configurable: true,
    });

    render(
      <DeleteAccountModal
        isOpen={true}
        onClose={onClose}
        cardBg="bg-zinc-900"
        border="border-white/10"
        mutedText="text-zinc-400"
        isDark={true}
      />
    );

    const deleteButton = screen.getByRole("button", { name: "Delete" });
    expect(deleteButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.click(deleteButton);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith("/api/account/delete", expect.anything());
      expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "global" });
      expect(toast.success).toHaveBeenCalledWith("Account deleted.");
      expect(onClose).toHaveBeenCalled();
      // Like sign-out: force reload so deleted-account state cannot linger
      // (after a brief delay so the confirmation toast is readable).
      expect(reloadMock).toHaveBeenCalledTimes(1);
    }, { timeout: 3000 });
  });

  it("handles API failure with toast error message", async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({
      data: { session: { access_token: "mock_token" } as any },
      error: null,
    });

    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        json: () => Promise.resolve({ error: "Decommissioning failed" }),
      })
    ) as any;

    render(
      <DeleteAccountModal
        isOpen={true}
        onClose={onClose}
        cardBg="bg-zinc-900"
        border="border-white/10"
        mutedText="text-zinc-400"
        isDark={true}
      />
    );

    const deleteButton = screen.getByRole("button", { name: "Delete" });
    expect(deleteButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.click(deleteButton);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Decommissioning failed");
      // Modal stays open on failure so the user can fix the password.
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  const renderModal = (isOpen: boolean) => (
    <DeleteAccountModal
      isOpen={isOpen}
      onClose={onClose}
      cardBg="bg-zinc-900"
      border="border-white/10"
      mutedText="text-zinc-400"
      isDark={true}
    />
  );

  it("clears confirmation and password on Cancel, so reopening starts blank", () => {
    const { rerender } = render(renderModal(true));
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "hunter2" },
    });
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClose).toHaveBeenCalled();

    rerender(renderModal(false));
    rerender(renderModal(true));
    expect(screen.getByLabelText("Type DELETE to confirm")).toHaveValue("");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  });

  it("clears confirmation and password after a failed attempt", async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({
      data: { session: { access_token: "mock_token" } as any },
      error: null,
    });
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        json: () => Promise.resolve({ error: "Wrong password" }),
      })
    ) as any;

    render(renderModal(true));
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "hunter2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Wrong password");
    });
    expect(screen.getByLabelText("Type DELETE to confirm")).toHaveValue("");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });
});
