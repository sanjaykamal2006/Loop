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

export const NOTIFICATION_FLAG_KEY = "loop_notifications_enabled";
export const NOTIFICATION_OWNER_KEY = "loop_notifications_enabled_owner";

/**
 * The local flag is only a device-level hint, stamped with the account that
 * set it. It must never make a different account on a shared device look
 * subscribed: when a userId is given and the flag belongs to someone else,
 * notifications are OFF for this user. A legacy flag with no owner stamp
 * (set before owner stamping existed) is still honoured for local alerts;
 * getNotificationState() re-stamps or clears it on profile load.
 */
export function isNotificationEnabled(userId?: string): boolean {
  if (typeof window === "undefined") return false;
  const stored = localStorage.getItem(NOTIFICATION_FLAG_KEY);
  if (stored === "false") return false;
  if (userId) {
    const owner = localStorage.getItem(NOTIFICATION_OWNER_KEY);
    if (owner && owner !== userId) return false;
  }
  if (!isNotificationSupported()) return false;
  return Notification.permission === "granted";
}

export function setNotificationEnabled(enabled: boolean, userId?: string): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(NOTIFICATION_FLAG_KEY, enabled ? "true" : "false");
  if (userId) {
    localStorage.setItem(NOTIFICATION_OWNER_KEY, userId);
  }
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
          // Must match APP_SHELL_CACHE_NAME in public/sw.js, or the
          // warmed entries land in a cache the worker never reads (and
          // deletes on activate).
          const cache = await window.caches.open("loop-app-shell-v3");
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

/**
 * `navigator.serviceWorker.ready` never resolves when registration failed or
 * no worker ever activates. Awaiting it bare can hang sign-out forever on a
 * shared device (N5), so every await of it goes through this timeout race.
 */
export const SERVICE_WORKER_READY_TIMEOUT_MS = 3000;

export async function serviceWorkerReadyWithTimeout(
  timeoutMs: number = SERVICE_WORKER_READY_TIMEOUT_MS
): Promise<ServiceWorkerRegistration | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Race a promise against a timeout, resolving to `fallback` instead of
 * hanging. Used on the sign-out push-teardown path: getSubscription(),
 * unsubscribe(), and the fallback subscription-row delete can each stall
 * indefinitely on a broken service worker / network, and sign-out must
 * never wait on them forever.
 */
export const PUSH_TEARDOWN_TIMEOUT_MS = 3000;

export async function withTimeout<T, F>(
  promise: PromiseLike<T>,
  timeoutMs: number,
  fallback: F
): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<F>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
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
    const reg = await serviceWorkerReadyWithTimeout();
    if (!reg) {
      return { success: false, error: "service_worker_timeout" };
    }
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

export interface UnsubscribeResult {
  success: boolean;
  error?: string;
  /**
   * True when this device may still hold a live push subscription (the
   * unsubscribe call returned false, threw, or timed out). Callers must not
   * show notifications as OFF in that state. False when the browser
   * subscription is definitely gone, even if server-row cleanup failed.
   */
  stillSubscribed?: boolean;
}

const TEARDOWN_TIMEOUT = Symbol("push-teardown-timeout");

export async function unsubscribeFromPushNotifications(
  userId: string
): Promise<UnsubscribeResult> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { success: true, stillSubscribed: false };
  }

  try {
    const reg = await serviceWorkerReadyWithTimeout();
    if (!reg) {
      // SW never became ready (registration failed): we cannot learn this
      // device's endpoint, so remove the user's stored subscriptions
      // server-side instead — with no server row, nothing can be delivered
      // to this device. Sign-out must proceed either way (bounded by the
      // timeout), but a failed/timed-out delete is reported honestly
      // instead of claiming success.
      logger.warn("unsubscribeFromPushNotifications: service worker not ready; clearing stored subscriptions");
      const deleted = await withTimeout(
        supabase.from("push_subscriptions").delete().eq("user_id", userId),
        PUSH_TEARDOWN_TIMEOUT_MS,
        TEARDOWN_TIMEOUT
      );
      if (deleted === TEARDOWN_TIMEOUT) {
        return { success: false, error: "unsubscribe_timeout", stillSubscribed: true };
      }
      if (deleted?.error) {
        return { success: false, error: deleted.error.message, stillSubscribed: true };
      }
      return { success: true, stillSubscribed: false };
    }
    const subscription = await withTimeout(
      reg.pushManager.getSubscription(),
      PUSH_TEARDOWN_TIMEOUT_MS,
      TEARDOWN_TIMEOUT
    );
    if (subscription === TEARDOWN_TIMEOUT) {
      // Unknown whether a subscription exists: do not claim OFF.
      return { success: false, error: "unsubscribe_timeout", stillSubscribed: true };
    }
    if (!subscription) {
      return { success: true, stillSubscribed: false };
    }
    const endpoint = subscription.endpoint;
    const unsubscribed = await withTimeout(
      subscription.unsubscribe(),
      PUSH_TEARDOWN_TIMEOUT_MS,
      TEARDOWN_TIMEOUT
    );
    if (unsubscribed !== true) {
      // false = browser refused; timeout = unknown. Either way this device
      // may still receive pushes, so the toggle must stay ON.
      return {
        success: false,
        error: unsubscribed === TEARDOWN_TIMEOUT ? "unsubscribe_timeout" : "unsubscribe_refused",
        stillSubscribed: true,
      };
    }
    const deleted = await withTimeout(
      supabase
        .from("push_subscriptions")
        .delete()
        .eq("endpoint", endpoint)
        .eq("user_id", userId),
      PUSH_TEARDOWN_TIMEOUT_MS,
      TEARDOWN_TIMEOUT
    );
    if (deleted === TEARDOWN_TIMEOUT || deleted?.error) {
      // Browser subscription is gone (no delivery possible to the dead
      // endpoint), but the stale server row could not be cleaned up.
      return {
        success: false,
        error: deleted === TEARDOWN_TIMEOUT ? "subscription_row_delete_timeout" : deleted.error?.message,
        stillSubscribed: false,
      };
    }
    return { success: true, stillSubscribed: false };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("unsubscribeFromPushNotifications error:", message);
    return { success: false, error: message, stillSubscribed: true };
  }
}

export interface NotificationState {
  enabled: boolean;
  /** True when this load repaired a stale ON flag by re-registering. */
  reregistered?: boolean;
}

/**
 * Honest toggle state for `userId`, derived from reality instead of the
 * local flag alone:
 *  - ON only when notification permission is granted AND this device holds
 *    a push subscription AND the server has a subscription row for THIS
 *    user at this device's endpoint.
 *  - Shared device: another account's flag/subscription never makes this
 *    user look subscribed, and we never silently steal the endpoint.
 *  - Flag ON for this user (or a server row for this user) but the device
 *    subscription/row is gone: re-register once; if that fails, show OFF
 *    and clear the flag rather than lying.
 * The local flag + owner stamp are synced to the derived state so local
 * chat alerts follow the same truth.
 */
export async function getNotificationState(userId: string): Promise<NotificationState> {
  const off = (clearFlag: boolean): NotificationState => {
    if (clearFlag) setNotificationEnabled(false, userId);
    return { enabled: false };
  };

  if (typeof window === "undefined" || getNotificationPermission() !== "granted") {
    return { enabled: false };
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return off(true);
  }

  const flagOn = localStorage.getItem(NOTIFICATION_FLAG_KEY) === "true";
  const flagOwner = localStorage.getItem(NOTIFICATION_OWNER_KEY);
  const flagIsMine = flagOn && flagOwner === userId;

  try {
    const reg = await serviceWorkerReadyWithTimeout();
    if (!reg) {
      // Cannot verify the subscription; do not claim ON.
      return { enabled: false };
    }
    const subscription = await withTimeout(
      reg.pushManager.getSubscription(),
      PUSH_TEARDOWN_TIMEOUT_MS,
      null
    );

    // Server rows for this user (any device). RLS scopes this to the caller.
    const { data: rows, error: rowsError } = await supabase
      .from("push_subscriptions")
      .select("endpoint")
      .eq("user_id", userId);
    if (rowsError) {
      logger.warn("getNotificationState: subscription lookup failed:", rowsError.message);
      return { enabled: false };
    }
    const myEndpoints = new Set((rows ?? []).map((r) => r.endpoint));
    const deviceEndpoint = subscription?.endpoint ?? null;

    if (deviceEndpoint && myEndpoints.has(deviceEndpoint)) {
      setNotificationEnabled(true, userId);
      return { enabled: true };
    }

    // Not actually subscribed on this device for this user. Re-register
    // only on evidence THIS user opted in: their own flag, or an existing
    // server row for them. A legacy owner-less flag alone is not evidence
    // on a possibly shared device.
    // An explicit OFF flag wins over a leftover server row (e.g. toggle-off
    // unsubscribed the browser but row cleanup failed): never resurrect.
    const flagExplicitlyOff = localStorage.getItem(NOTIFICATION_FLAG_KEY) === "false";
    const optedIn = !flagExplicitlyOff && (flagIsMine || myEndpoints.size > 0);
    if (optedIn) {
      const sub = await subscribeToPushNotifications(userId);
      if (sub.success) {
        setNotificationEnabled(true, userId);
        return { enabled: true, reregistered: true };
      }
      logger.warn("getNotificationState: re-registration failed:", sub.error);
      return off(true);
    }

    // No opt-in evidence for this user. If the flag belongs to someone
    // else, leave it untouched for them; just show OFF here.
    if (flagOn && flagOwner && flagOwner !== userId) {
      return { enabled: false };
    }
    return off(flagOn);
  } catch (err) {
    logger.warn("getNotificationState error:", err);
    return { enabled: false };
  }
}

export async function requestNotificationPermission(userId?: string): Promise<{
  granted: boolean;
  reason?:
    | "ios_not_pwa"
    | "blocked"
    | "unsupported"
    | "denied"
    | "default"
    | "error"
    | "push_registration_failed";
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
      setNotificationEnabled(true, userId);
      triggerHaptic(20);
      await registerServiceWorker();
      if (userId) {
        const sub = await subscribeToPushNotifications(userId);
        if (!sub.success) {
          // Permission alone does not deliver join alerts: if the push
          // subscription could not be registered, report failure and
          // leave the toggle OFF instead of showing ON with no delivery.
          logger.warn("Push subscription registration failed:", sub.error);
          setNotificationEnabled(false, userId);
          return { granted: false, reason: "push_registration_failed" };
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
  options?: NotificationOptions & { url?: string },
  userId?: string
): Promise<boolean> {
  if (!isNotificationEnabled(userId)) {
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
