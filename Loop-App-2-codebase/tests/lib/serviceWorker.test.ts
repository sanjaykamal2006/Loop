import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * public/sw.js notificationclick behaviour, evaluated against a fake
 * service-worker global. The regression: tapping a push while the app
 * was already open only focused the tab and stranded the user on their
 * last screen instead of opening the exact ride.
 */

const SCOPE = "https://loop.example/";
const RIDE_URL = "https://loop.example/?loop=123e4567-e89b-12d3-a456-426614174000";

function loadServiceWorker(clients: unknown[]) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const openWindow = vi.fn(async (url: string) => ({ url }));
  const self = {
    addEventListener: (type: string, cb: (event: unknown) => void) => {
      listeners[type] = cb;
    },
    registration: { scope: SCOPE, showNotification: vi.fn() },
    clients: {
      matchAll: vi.fn(async () => clients),
      openWindow,
      claim: vi.fn(async () => undefined),
    },
    location: { origin: "https://loop.example" },
    skipWaiting: vi.fn(),
  };
  const code = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
  const caches = { open: vi.fn(), keys: vi.fn(async () => []) };
  // The SW script only registers listeners at load time.
  new Function("self", "caches", code)(self, caches);
  return { listeners, openWindow };
}

async function clickNotification(
  listeners: Record<string, (event: unknown) => void>,
  url: string
) {
  let waited: Promise<unknown> | undefined;
  listeners["notificationclick"]({
    notification: { close: vi.fn(), data: { url } },
    waitUntil: (p: Promise<unknown>) => {
      waited = p;
    },
  });
  await waited;
}

describe("service worker notificationclick", () => {
  it("navigates the already-open client to the exact ride, then focuses it", async () => {
    const focus = vi.fn(async () => undefined);
    const navigate = vi.fn(async (url: string) => ({ url, focus }));
    const client = { url: "https://loop.example/profile", navigate, focus, postMessage: vi.fn() };
    const { listeners, openWindow } = loadServiceWorker([client]);

    await clickNotification(listeners, "/?loop=123e4567-e89b-12d3-a456-426614174000");

    expect(navigate).toHaveBeenCalledWith(RIDE_URL);
    expect(focus).toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("postMessages the target when navigate is unavailable (iOS) and focuses", async () => {
    const focus = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    const client = { url: "https://loop.example/", focus, postMessage };
    const { listeners, openWindow } = loadServiceWorker([client]);

    await clickNotification(listeners, "/ride/123e4567-e89b-12d3-a456-426614174000");

    expect(postMessage).toHaveBeenCalledWith({
      type: "LOOP_NOTIFICATION_NAVIGATE",
      url: "https://loop.example/ride/123e4567-e89b-12d3-a456-426614174000",
    });
    expect(focus).toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("falls back to postMessage when navigate rejects", async () => {
    const focus = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    const client = {
      url: "https://loop.example/",
      navigate: vi.fn(async () => {
        throw new Error("not controlled");
      }),
      focus,
      postMessage,
    };
    const { listeners } = loadServiceWorker([client]);

    await clickNotification(listeners, "/?loop=123e4567-e89b-12d3-a456-426614174000");

    expect(postMessage).toHaveBeenCalledWith({
      type: "LOOP_NOTIFICATION_NAVIGATE",
      url: RIDE_URL,
    });
    expect(focus).toHaveBeenCalled();
  });

  it("cold open uses openWindow onto the target", async () => {
    const { listeners, openWindow } = loadServiceWorker([]);
    await clickNotification(listeners, "/?loop=123e4567-e89b-12d3-a456-426614174000");
    expect(openWindow).toHaveBeenCalledWith(RIDE_URL);
  });

  it("never navigates to a cross-origin payload URL", async () => {
    const { listeners, openWindow } = loadServiceWorker([]);
    await clickNotification(listeners, "https://evil.example/phish");
    expect(openWindow).toHaveBeenCalledWith(SCOPE);
  });
});
