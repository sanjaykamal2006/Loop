import { describe, expect, it } from "vitest";
import { modalBackdropClass } from "@/lib/modalBackdrop";

describe("modalBackdropClass", () => {
  it("dark theme keeps a deep dim scrim", () => {
    expect(modalBackdropClass(true, false)).toBe("bg-black/70 backdrop-blur-md");
  });

  it("light theme uses a soft warm scrim, never heavy black", () => {
    const cls = modalBackdropClass(false, false);
    expect(cls).toBe("bg-[#44403C]/35 backdrop-blur-[6px]");
    expect(cls).not.toContain("bg-black");
  });

  it("paper theme uses a warm brown scrim matching the paper palette", () => {
    const cls = modalBackdropClass(false, true);
    expect(cls).toBe("bg-[#2A2420]/35 backdrop-blur-[6px]");
    expect(cls).not.toContain("bg-black");
  });

  it("paper wins even if isDark is also set", () => {
    expect(modalBackdropClass(true, true)).toContain("#2A2420");
  });
});
