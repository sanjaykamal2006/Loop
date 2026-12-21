"use client";

/**
 * Captures the browser's install prompt as early as possible.
 *
 * `beforeinstallprompt` fires once, often while the login screen is up —
 * long before AppHeader (which owns the Install App button) mounts. The
 * listener therefore lives at module level and page.tsx imports this
 * module, so the deferred prompt survives until the button can use it.
 * When no prompt is available (iOS Safari never fires it, the prompt was
 * already used/dismissed, or install criteria are not met), the button
 * falls back to platform instructions instead of doing nothing.
 */

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    deferredPrompt = null;
    notify();
  });
}

export function getDeferredInstallPrompt(): BeforeInstallPromptEvent | null {
  return deferredPrompt;
}

/** A prompt event can only be used once; drop it after prompt()/dismissal. */
export function clearDeferredInstallPrompt() {
  deferredPrompt = null;
  notify();
}

export function isAppInstalled(): boolean {
  if (installed) return true;
  if (typeof window === "undefined") return false;
  const iosStandalone =
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return window.matchMedia("(display-mode: standalone)").matches || iosStandalone;
}

export function subscribeInstallPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export type InstallPlatform = "ios" | "android" | "desktop";

export function detectInstallPlatform(
  userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : ""
): InstallPlatform {
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  if (/android/i.test(userAgent)) return "android";
  return "desktop";
}

/** Step-by-step manual install instructions for when no prompt exists. */
export function installInstructions(platform: InstallPlatform): string[] {
  switch (platform) {
    case "ios":
      return [
        "Tap the Share button in Safari's toolbar.",
        "Scroll down and tap “Add to Home Screen”.",
        "Tap “Add” — LOOP will appear on your home screen.",
      ];
    case "android":
      return [
        "Tap the ⋮ menu in your browser's top corner.",
        "Tap “Install app” (or “Add to Home screen”).",
        "Confirm with “Install” — LOOP will appear on your home screen.",
      ];
    case "desktop":
      return [
        "Click the install icon in your browser's address bar, if shown.",
        "Otherwise open the browser menu (⋮) and choose “Install LOOP…” or “Save and share → Install page as app”.",
        "Confirm with “Install” — LOOP will open in its own window.",
      ];
  }
}
