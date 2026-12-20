import { triggerHaptic } from "./haptics";
import { logger } from "./logger";
import { supabase } from "./supabase";
import { isAllowedPushEndpoint } from "./pushValidation";

export function isIOS(): boolean {
  if (typeof window === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

export function isStandalonePWA(): boolean {
  if (typeof window === "undefined") return false;
  const isIOSStandalone = (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return (
    isIOSStandalone ||
    window.matchMedia("(display-mode: standalone)").matches
  );
}

export function isNotificationSupported(): boolean {
  if (typeof window === "undefined") return false;
  return "Notification" in window;
}

export function getNotificationPermission(): NotificationPermission {
  if (!isNotificationSupported()) return "denied";
  return Notification.permission;
}

export function isNotificationEnabled(): boolean {
  if (typeof window === "undefined") return false;
  const stored = localStorage.getItem("loop_notifications_enabled");
  if (stored === "false") return false;
  if (!isNotificationSupported()) return false;
  return Notification.permission === "granted";
}

export function setNotificationEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  localStorage.setItem("loop_notifications_enabled", enabled ? "true" : "false");
}

export function playNotificationSound() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.08);

    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch (err) { logger.error("src/lib/notifications.ts: swallowed non-fatal error", err); }
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register("/sw.js", {
      scope: "/",
    });

    // Proactively warm the App Shell cache with all currently loaded Next.js JS/CSS chunks
    // so even on a user's very first session (without refreshing), closing & reopening in Airplane Mode hydrates React
    const warmAppShell = async () => {
      try {
        const assetUrls = new Set<string>(["/", "/manifest.webmanifest", window.location.pathname]);
        document
          .querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[rel="stylesheet"][href]')
          .forEach((el) => {
            const rawUrl = (el as HTMLScriptElement).src || (el as HTMLLinkElement).href;
            if (rawUrl && rawUrl.startsWith(window.location.origin)) {
              assetUrls.add(rawUrl);
            }
          });
        const urls = Array.from(assetUrls);

        if ("caches" in window) {
          const cache = await window.caches.open("loop-app-shell-v2");
          await Promise.allSettled(
            urls.map(async (u) => {
              const existing = await cache.match(u);
              if (!existing) {
                const res = await fetch(u);
                if (res && res.status === 200) {
                  await cache.put(u, res);
                }
              }
            })
          );
        }

        const activeWorker =
          registration.active || registration.waiting || registration.installing || navigator.serviceWorker.controller;
        if (activeWorker) {
          activeWorker.postMessage({ type: "WARM_APP_SHELL", urls });
        }
      } catch (err) { logger.error("src/lib/notifications.ts: swallowed non-fatal error", err); }
    };

    warmAppShell();
    return registration;
  } catch (err) {
    logger.warn("Service Worker registration failed:", err);
    return null;
  }
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function subscribeToPushNotifications(
  userId: string
): Promise<{ success: boolean; error?: string }> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { success: false, error: "push_unsupported" };
  }

  const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!vapidKey) {
    return { success: false, error: "vapid_key_missing" };
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    let subscription = await reg.pushManager.getSubscription();

    if (!subscription) {
      const convertedKey = urlBase64ToUint8Array(vapidKey);
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: convertedKey as unknown as BufferSource,
      });
    }

    const subJson = subscription.toJSON();
    const endpoint = subJson.endpoint;
    const p256dh = subJson.keys?.p256dh;
    const auth = subJson.keys?.auth;

    if (!endpoint || !p256dh || !auth) {
      return { success: false, error: "invalid_subscription_payload" };
    }

    if (!isAllowedPushEndpoint(endpoint)) {
      return { success: false, error: "push_endpoint_not_allowed" };
    }

    const { error: dbError } = await supabase.from("push_subscriptions").upsert(
      {
        user_id: userId,
        endpoint,
        p256dh,
        auth,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "endpoint" }
    );

    if (dbError) {
      logger.warn("Failed to persist push subscription:", dbError.message);
      return { success: false, error: dbError.message };
    }

    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("subscribeToPushNotifications error:", message);
    return { success: false, error: message };
  }
}

export async function unsubscribeFromPushNotifications(
  userId: string
): Promise<{ success: boolean; error?: string }> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { success: true };
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    const subscription = await reg.pushManager.getSubscription();
    if (subscription) {
      const endpoint = subscription.endpoint;
      await subscription.unsubscribe();
      await supabase
        .from("push_subscriptions")
        .delete()
        .eq("endpoint", endpoint)
        .eq("user_id", userId);
    }
    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("unsubscribeFromPushNotifications error:", message);
    return { success: false, error: message };
  }
}

export async function requestNotificationPermission(userId?: string): Promise<{
  granted: boolean;
  reason?: "ios_not_pwa" | "blocked" | "unsupported" | "denied" | "default" | "error";
}> {
  if (typeof window === "undefined") {
    return { granted: false, reason: "unsupported" };
  }

  // On iOS Safari, web notifications strictly require PWA mode (Add to Home Screen)
  if (isIOS() && !isStandalonePWA()) {
    return { granted: false, reason: "ios_not_pwa" };
  }

  if (!("Notification" in window)) {
    return { granted: false, reason: "unsupported" };
  }

  if (Notification.permission === "denied") {
    return { granted: false, reason: "blocked" };
  }

  try {
    const result = await Notification.requestPermission();
    if (result === "granted") {
      setNotificationEnabled(true);
      triggerHaptic(20);
      await registerServiceWorker();
      if (userId) {
        const sub = await subscribeToPushNotifications(userId);
        if (!sub.success) {
          logger.warn("Push subscription registration failed:", sub.error);
        }
      }
      return { granted: true };
    }
    return { granted: false, reason: result };
  } catch (err) {
    logger.error("Error requesting notification permission:", err);
    return { granted: false, reason: "error" };
  }
}

export async function sendLocalNotification(
  title: string,
  options?: NotificationOptions & { url?: string }
): Promise<boolean> {
  if (!isNotificationEnabled()) {
    return false;
  }

  // Always trigger sound and tactile haptic feedback
  playNotificationSound();
  triggerHaptic(25);

  if (!isNotificationSupported()) {
    return false;
  }

  if (Notification.permission !== "granted") {
    return false;
  }

  const defaultOptions: NotificationOptions & { url?: string; vibrate?: number[] } = {
    icon: "/logo.png",
    badge: "/icon.png",
    vibrate: [100, 50, 100],
    ...options,
  };

  // 1. Try Service Worker with 600ms timeout to avoid hanging
  if ("serviceWorker" in navigator) {
    try {
      let reg: ServiceWorkerRegistration | null | undefined = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        const timeoutPromise = new Promise<undefined>((r) => setTimeout(() => r(undefined), 600));
        reg = await Promise.race([navigator.serviceWorker.ready, timeoutPromise]);
      }

      if (reg && "showNotification" in reg) {
        await reg.showNotification(title, defaultOptions);
        return true;
      }

      if (navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
          type: "SHOW_NOTIFICATION",
          title,
          options: defaultOptions,
        });
        return true;
      }
    } catch (err) {
      logger.warn("SW notification attempt failed:", err);
    }
  }

  // 2. Fallback to standard browser Notification constructor
  try {
    new Notification(title, defaultOptions);
    return true;
  } catch (err) {
    logger.warn("Standard Notification constructor failed:", err);
    return false;
  }
}
