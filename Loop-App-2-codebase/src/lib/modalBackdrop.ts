/**
 * Modal overlay scrim per theme. Dark keeps a deep dim; light/paper get a
 * soft warm translucent wash with light blur instead of a heavy black blur
 * over a light UI. Single source for the theme token and prop-driven modals.
 */
export function modalBackdropClass(isDark: boolean, isPaper?: boolean): string {
  if (isPaper) return "bg-[#2A2420]/35 backdrop-blur-[6px]";
  if (isDark) return "bg-black/70 backdrop-blur-md";
  return "bg-[#44403C]/35 backdrop-blur-[6px]";
}
