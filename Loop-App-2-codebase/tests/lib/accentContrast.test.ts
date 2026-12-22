import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ACCENT_FILL,
  ACCENT_TEXT_ON_DARK,
  ACCENT_TEXT_ON_LIGHT,
  THEME_COLORS,
} from "@/lib/themeTokens";

/** WCAG contrast ratio between two #RRGGBB colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255);
    const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const LIGHT_SURFACES = ["#FFFFFF", "#F2EFE9", "#FAF8F5", "#F8F5EE", "#FBF6E9"];
const DARK_SURFACES = ["#000000", "#121212", "#121214"];

describe("one accent, every theme", () => {
  it("uses the same yellow fill in dark, light and paper", () => {
    expect(THEME_COLORS.dark.primary).toBe(ACCENT_FILL);
    expect(THEME_COLORS.light.primary).toBe(ACCENT_FILL);
    expect(THEME_COLORS.paper.primary).toBe(ACCENT_FILL);
  });

  it("accent-as-text passes 4.5:1 on every surface it renders on", () => {
    for (const bg of LIGHT_SURFACES) {
      expect(contrast(ACCENT_TEXT_ON_LIGHT, bg), `light text on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const bg of DARK_SURFACES) {
      expect(contrast(ACCENT_TEXT_ON_DARK, bg), `dark text on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    // Black text on the yellow fill (buttons, selected pills, bubbles).
    expect(contrast("#000000", ACCENT_FILL)).toBeGreaterThanOrEqual(4.5);
    // Plain yellow text on white is exactly what must never ship.
    expect(contrast(ACCENT_FILL, "#FFFFFF")).toBeLessThan(2);
  });

  it("no maroon accent remains anywhere in src", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : [path];
      });
    const offenders = walk(join(process.cwd(), "src"))
      .filter((f) => /\.(tsx?|css)$/.test(f))
      .filter((f) => readFileSync(f, "utf8").toLowerCase().includes("#881337"));
    expect(offenders).toEqual([]);
  });

  it("globals.css darkens yellow/amber text in light and paper, exempting dark surfaces", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toContain("html.theme-light .text-\\[\\#FFC554\\]");
    expect(css).toContain("html.theme-paper .text-\\[\\#FFC554\\]");
    expect(css).toContain(".loop-dark-surface .text-\\[\\#FFC554\\]");
    expect(css).toContain("color: #8A5A00 !important");
    // Paper glyph size normalized to the shared scale.
    expect(css).toContain("font-size-adjust: 0.52");
  });
});
