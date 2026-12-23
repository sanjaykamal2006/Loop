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

describe("service worker push", () => {
  async function pushNotification(
    listeners: Record<string, (event: unknown) => void>,
    payload: Record<string, unknown>
  ) {
    let waited: Promise<unknown> | undefined;
    listeners["push"]({
      data: { json: () => payload, text: () => JSON.stringify(payload) },
      waitUntil: (p: Promise<unknown>) => {
        waited = p;
      },
    });
    await waited;
  }


  it("passes tag, title, body and url through to showNotification", async () => {
    const showNotification = vi.fn(async () => undefined);
    const listeners: Record<string, (event: unknown) => void> = {};
    const self = {
      addEventListener: (type: string, cb: (event: unknown) => void) => {
        listeners[type] = cb;
      },
      registration: { scope: SCOPE, showNotification },
      clients: {
        matchAll: vi.fn(async () => []),
        openWindow: vi.fn(async () => undefined),
        claim: vi.fn(async () => undefined),
      },
      location: { origin: "https://loop.example" },
      skipWaiting: vi.fn(),
    };
    const code = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    new Function("self", "caches", code)(self, {
      open: vi.fn(),
      keys: vi.fn(async () => []),
    });

    await pushNotification(listeners, {
      title: "Your ride leaves soon",
      body: "Your ride to Airport leaves in about 15 minutes.",
      url: "/?loop=abc",
      tag: "loop-reminder-abc",
    });
    expect(showNotification).toHaveBeenCalledWith(
      "Your ride leaves soon",
      expect.objectContaining({
        body: "Your ride to Airport leaves in about 15 minutes.",
        tag: "loop-reminder-abc",
        data: { url: "/?loop=abc" },
      })
    );

    // No tag in payload: no tag option (notification stands alone),
    // and defaults never claim a passenger joined.
    await pushNotification(listeners, {});
    const [, options] = showNotification.mock.calls[1] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(options.tag).toBeUndefined();
    expect(options.body).toBe("Open Loop to see the update.");
  });
});

describe("service worker avatar caching (C2)", () => {
  function loadWithCaches(cacheKeys: string[]) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const deleted: string[] = [];
    const self = {
      addEventListener: (type: string, cb: (event: unknown) => void) => {
        listeners[type] = cb;
      },
      registration: { scope: SCOPE, showNotification: vi.fn() },
      clients: {
        matchAll: vi.fn(async () => []),
        openWindow: vi.fn(async () => undefined),
        claim: vi.fn(async () => undefined),
      },
      location: { origin: "https://loop.example" },
      skipWaiting: vi.fn(),
    };
    const caches = {
      open: vi.fn(async () => ({
        match: vi.fn(async () => undefined),
        put: vi.fn(async () => undefined),
        keys: vi.fn(async () => []),
        delete: vi.fn(async () => true),
      })),
      keys: vi.fn(async () => cacheKeys),
      delete: vi.fn(async (k: string) => {
        deleted.push(k);
        return true;
      }),
    };
    const code = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
    new Function("self", "caches", code)(self, caches);
    return { listeners, deleted };
  }

  it("does not intercept signed avatar storage URLs", () => {
    const { listeners } = loadWithCaches([]);
    const respondWith = vi.fn();
    listeners["fetch"]({
      request: {
        method: "GET",
        mode: "no-cors",
        url: "https://proj.supabase.co/storage/v1/object/sign/avatars/uid-123.webp?token=abc",
      },
      respondWith,
      waitUntil: vi.fn(),
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("does not intercept cross-origin images", () => {
    const { listeners } = loadWithCaches([]);
    const respondWith = vi.fn();
    listeners["fetch"]({
      request: {
        method: "GET",
        mode: "no-cors",
        url: "https://evil.example/pic.jpg",
      },
      respondWith,
      waitUntil: vi.fn(),
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("activate purges every older image cache", async () => {
    const { listeners, deleted } = loadWithCaches([
      "loop-images-v1",
      "loop-images-v3",
      "loop-images-v4",
      "loop-app-shell-v3",
    ]);
    let waited: Promise<unknown> | undefined;
    listeners["activate"]({
      waitUntil: (p: Promise<unknown>) => {
        waited = p;
      },
    });
    await waited;
    expect(deleted.sort()).toEqual([
      "loop-images-v1",
      "loop-images-v3",
      "loop-images-v4",
    ]);
  });
});
