import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { LocationDeniedBanner } from "@/components/chat/LocationDeniedBanner";

function renderBanner(onRetry = vi.fn(), onDismiss = vi.fn()) {
  render(
    <LocationDeniedBanner
      isDark
      border="border-white/10"
      cardBg="bg-zinc-900"
      mutedText="text-zinc-400"
      onRetry={onRetry}
      onDismiss={onDismiss}
    />
  );
  return { onRetry, onDismiss };
}

describe("LocationDeniedBanner", () => {
  it("explains the browser blocked it, gives site-settings steps, and Retry re-asks", () => {
    const { onRetry } = renderBanner();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Location is blocked for Loop")).toBeInTheDocument();
    expect(
      screen.getByText(/won't ask again until you allow it in site settings/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/lock \(or site-settings\) icon/i)).toBeInTheDocument();
    expect(screen.getByText(/set Location to Allow/i)).toBeInTheDocument();
    // Never the raw browser error.
    expect(screen.queryByText(/User denied Geolocation/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("dismisses via Not now", () => {
    const { onDismiss } = renderBanner();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
