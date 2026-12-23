// LOOP Service Worker: Web Push background delivery, local notifications, app shell & image caching.
// Handles incoming VAPID Web Push payloads in background tabs/closed states
// for the fixed-template pushes: passenger-joined alert to the host,
// ride-cancelled alert to members, a generic chat ping (no sender or
// message text), departure reminders (~1 hour and ~15 minutes before),
// private route-alert matches, and host ride-update pings (edit /
// return-trip announcements). Payload tags are honoured so repeat
// pings for one ride replace the previous notification instead of
// stacking on the lock screen.
const IMAGE_CACHE_NAME = "loop-images-v5";
const APP_SHELL_CACHE_NAME = "loop-app-shell-v3";
const MAX_IMAGE_CACHE_ENTRIES = 80;

async function trimImageCache() {
  const cache = await caches.open(IMAGE_CACHE_NAME);
  const keys = await cache.keys();
  if (keys.length <= MAX_IMAGE_CACHE_ENTRIES) return;
  await Promise.all(
    keys.slice(0, keys.length - MAX_IMAGE_CACHE_ENTRIES).map((key) => cache.delete(key))
  );
}

const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/header-logo.png",
  "/icon-192.png",
  "/icon-512.png",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(APP_SHELL_CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            fetch(url, { cache: "no-cache" }).then((res) => {
              if (res && res.status === 200) {
                return cache.put(url, res);
              }
            })
          )
        )
      )
      .catch(() => {})
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                (k.startsWith("loop-app-shell-") && k !== APP_SHELL_CACHE_NAME) ||
                // Purge every older image cache: v4 and earlier cached
                // signed avatar URLs cache-first with no expiry, so a
                // deleted/replaced/blocked photo kept showing (C2).
                (k.startsWith("loop-images-") && k !== IMAGE_CACHE_NAME)
            )
            .map((k) => caches.delete(k))
        )
      ),
    ])
  );
});

// Fetch Handler:
// 1. Network-First with Cache Fallback for App Shell navigation (HTML) so LOOP opens even offline
// 2. Cache-First with Stale-While-Revalidate for Next.js static bundles, Fonts, Avatars, and Static Images
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // 1. App Shell Navigation (HTML pages) -> Network-First, fallback to cached shell when offline
  if (request.mode === "navigate" && url.origin === self.location.origin) {
    event.respondWith(
      caches.open(APP_SHELL_CACHE_NAME).then(async (cache) => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.status === 200) {
            cache.put(request, networkResponse.clone());
            cache.put("/", networkResponse.clone());
          }
          return networkResponse;
        } catch {
          const cachedPage =
            (await cache.match(request)) ||
            (await cache.match("/")) ||
            (await cache.match(url.pathname));
          if (cachedPage) return cachedPage;
          throw new Error("Offline and no cached app shell available");
        }
      })
    );
    return;
  }

  // 2. Next.js static JS/CSS/font chunks & manifest -> Cache-First with background revalidation
  const isNextStatic =
    url.origin === self.location.origin &&
    (url.pathname.startsWith("/_next/static/") ||
      url.pathname === "/manifest.webmanifest" ||
      url.pathname.endsWith(".woff2") ||
      url.pathname.endsWith(".woff"));

  if (isNextStatic) {
    event.respondWith(
      caches.open(APP_SHELL_CACHE_NAME).then(async (cache) => {
        const cachedChunk = (await cache.match(request)) || (await cache.match(url.pathname + url.search));
        const fetchPromise = fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() => cachedChunk);
        return cachedChunk || fetchPromise;
      })
    );
    return;
  }

  // 3. Static public images only, same-origin. Supabase storage objects
  // (signed/public avatars) are NEVER cached here: they are
  // privacy-scoped and revocable, and a cache-first copy would keep a
  // deleted/replaced/blocked photo showing past signed-URL expiry (C2).
  const isStorageObject = url.pathname.includes("/storage/v1/object/");
  const isStaticImage =
    !isStorageObject &&
    url.origin === self.location.origin &&
    (url.pathname.match(/\.(png|jpg|jpeg|webp|svg|ico)$/i) ||
      url.pathname === "/creator.jpg");

  if (isStaticImage) {
    event.waitUntil(trimImageCache());
    event.respondWith(
      caches.open(IMAGE_CACHE_NAME).then(async (cache) => {
        const cachedResponse = await cache.match(request);

        // Fetch in the background to revalidate
        const fetchPromise = fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              return cache.put(request, networkResponse.clone()).then(() => networkResponse);
            }
            return networkResponse;
          })
          .catch(() => cachedResponse);

        // If in cache, return immediately (0ms latency); otherwise wait for network
        return cachedResponse || fetchPromise;
      })
    );
  }
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SHOW_NOTIFICATION") {
    const { title, options } = event.data;
    self.registration.showNotification(title, options);
  } else if (event.data && event.data.type === "WARM_APP_SHELL" && Array.isArray(event.data.urls)) {
    const urls = event.data.urls;
    event.waitUntil(
      caches.open(APP_SHELL_CACHE_NAME).then((cache) =>
        Promise.allSettled(
          urls.map(async (u) => {
            const existing = await cache.match(u);
            if (!existing) {
              const res = await fetch(u);
              if (res && res.status === 200) {
                await cache.put(u, res);
              }
            }
          })
        )
      )
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title =
    typeof data.title === "string" && data.title ? data.title : "LOOP Ride Alert";
  const options = {
    body:
      typeof data.body === "string" && data.body
        ? data.body
        : "Open Loop to see the update.",
    icon: "/logo.png",
    badge: "/icon.png",
    vibrate: [100, 50, 100],
    data: { url: typeof data.url === "string" && data.url ? data.url : "/" },
  };
  // One notification slot per ride/purpose: the server sends a tag
  // (e.g. loop-reminder-<ride>) so a later ping replaces the earlier
  // one instead of stacking. Only a short string tag is honoured.
  if (typeof data.tag === "string" && data.tag && data.tag.length <= 128) {
    options.tag = data.tag;
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Absolute URL so openWindow works even when the SW scope is a subpath.
  // Only same-origin targets are honoured: a payload naming another origin
  // falls back to the app root instead of navigating the user away.
  let targetUrl;
  try {
    const parsed = new URL(event.notification.data?.url || "/", self.registration.scope);
    targetUrl =
      parsed.origin === new URL(self.registration.scope).origin
        ? parsed.href
        : new URL("/", self.registration.scope).href;
  } catch {
    targetUrl = new URL("/", self.registration.scope).href;
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        const scopeOrigin = new URL(self.registration.scope).origin;
        const client = clientList.find((c) => {
          try {
            return new URL(c.url).origin === scopeOrigin;
          } catch {
            return false;
          }
        });
        if (client) {
          // The app is already open (background tab / installed PWA):
          // focusing alone used to strand the user on whatever screen
          // they left open. Navigate that client to the exact ride the
          // push names; where WindowClient.navigate is unavailable
          // (e.g. iOS Safari) or rejects, postMessage the target and
          // let the app's listener route there without a reload.
          if ("navigate" in client) {
            try {
              const navigated = await client.navigate(targetUrl);
              if (navigated && "focus" in navigated) return navigated.focus();
              if ("focus" in client) return client.focus();
              return undefined;
            } catch {
              // Fall through to postMessage.
            }
          }
          client.postMessage({ type: "LOOP_NOTIFICATION_NAVIGATE", url: targetUrl });
          if ("focus" in client) return client.focus();
          return undefined;
        }
        // Cold open: a new window onto the notification's target.
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
