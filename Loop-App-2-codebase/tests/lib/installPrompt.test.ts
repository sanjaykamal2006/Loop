import { describe, it, expect } from "vitest";
import { detectInstallPlatform, installInstructions } from "@/lib/installPrompt";

describe("installPrompt", () => {
  it("detects the platform from the user agent", () => {
    expect(
      detectInstallPlatform(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"
      )
    ).toBe("ios");
    expect(
      detectInstallPlatform("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36")
    ).toBe("android");
    expect(
      detectInstallPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
    ).toBe("desktop");
  });

  it("gives concrete steps for every platform (no dead Install button)", () => {
    for (const platform of ["ios", "android", "desktop"] as const) {
      const steps = installInstructions(platform);
      expect(steps.length).toBeGreaterThanOrEqual(2);
      expect(steps.join(" ")).toMatch(/home screen|install/i);
    }
    expect(installInstructions("ios").join(" ")).toMatch(/Share/);
    expect(installInstructions("ios").join(" ")).toMatch(/Add to Home Screen/);
  });
});
