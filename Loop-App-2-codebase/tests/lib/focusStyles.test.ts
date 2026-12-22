import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Global focus styling: a subtle neutral indicator in every theme,
 * never the yellow accent. Text inputs match :focus-visible while
 * typing, so the old 2px yellow offset outline read as a thick
 * yellow bar in inputs and the chat composer.
 */
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const focusSection = css
  .slice(
    css.indexOf("/* Subtle, neutral focus indicator"),
    css.indexOf("prefers-reduced-motion")
  )
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("global focus styles", () => {
  it("defines a neutral focus token for dark, light and paper themes", () => {
    expect(focusSection).toContain("html.theme-dark");
    expect(focusSection).toContain("html.theme-light");
    expect(focusSection).toContain("html.theme-paper");
    expect(focusSection).toMatch(/--loop-focus:/);
    expect(focusSection).toMatch(/--loop-focus-soft:/);
  });

  it("never uses the yellow accent (or light-theme maroon) for focus", () => {
    expect(focusSection.toLowerCase()).not.toContain("#ffc554");
    expect(focusSection.toLowerCase()).not.toContain("#881337");
    expect(css).not.toMatch(/outline:\s*2px solid #ffc554/i);
  });

  it("keyboard focus is a visible neutral outline; typing has no inner rectangle", () => {
    expect(focusSection).toContain("outline: 2px solid var(--loop-focus)");
    // The inner input must not draw its own outline (double rectangle
    // with the wrapper border); focus lives on the border + soft ring.
    expect(focusSection).not.toContain("outline: 1px solid var(--loop-focus)");
    expect(focusSection).toContain("outline: none");
    expect(focusSection).toContain("border-color: var(--loop-focus)");
    expect(focusSection).toContain("box-shadow: 0 0 0 3px var(--loop-focus-soft)");
    expect(focusSection).toContain(".border:has(> input:focus)");
    // Yellow focus-ring utilities are neutralised via the ring token.
    expect(focusSection).toContain("--tw-ring-color: var(--loop-focus-soft)");
  });
});
