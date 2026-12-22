/**
 * LOOP design-language accent tokens — ONE accent in every theme.
 *
 * Fill (buttons, selected pills, chat bubbles, toggles-on): the same
 * golden yellow #FFC554 with black text in dark, light and paper.
 * Accent-as-text: #FFC554 on dark surfaces; the darker amber
 * #8A5A00 on light/paper surfaces, where plain yellow is ~1.5:1 on
 * white. #8A5A00 is >= 5.1:1 on every light/paper background the
 * app uses (#FFFFFF, #F2EFE9, #FAF8F5, #F8F5EE, #FBF6E9).
 * Red stays reserved for SOS / destructive actions; green/red route
 * dots keep their meaning.
 */

export const ACCENT_FILL = "#FFC554";
export const ACCENT_FILL_HOVER = "#F5B93F";
export const ACCENT_TEXT_ON_DARK = "#FFC554";
export const ACCENT_TEXT_ON_LIGHT = "#8A5A00";

export const THEME_COLORS = {
  dark: {
    primary: ACCENT_FILL,
    primaryHover: ACCENT_FILL_HOVER,
    primaryText: ACCENT_TEXT_ON_DARK,
    primaryMuted: "rgba(255, 197, 84, 0.15)",
    primaryBorder: "rgba(255, 197, 84, 0.25)",
    background: "#000000",
    cardBg: "#121212",
    text: "#FFFFFF",
    mutedText: "#A1A1AA",
  },
  light: {
    primary: ACCENT_FILL,
    primaryHover: ACCENT_FILL_HOVER,
    primaryText: ACCENT_TEXT_ON_LIGHT,
    primaryMuted: "rgba(255, 197, 84, 0.15)",
    primaryBorder: "rgba(138, 90, 0, 0.35)",
    background: "#F2EFE9",
    cardBg: "#FAF8F5",
    text: "#1C1917",
    mutedText: "#57534E",
  },
  paper: {
    primary: ACCENT_FILL,
    primaryHover: ACCENT_FILL_HOVER,
    primaryText: ACCENT_TEXT_ON_LIGHT,
    primaryMuted: "rgba(255, 197, 84, 0.25)",
    primaryBorder: "rgba(138, 90, 0, 0.35)",
    background: "#F8F5EE",
    cardBg: "#FBF6E9",
    text: "#2A2420",
    mutedText: "#6B6660",
  },
} as const;

export const BRAND_GOLD = ACCENT_FILL;
