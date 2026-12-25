import { version } from "$app/env";
import { assets, immutable } from "$app/manifest";
import { self } from "$app/service-worker";
import skip from "virtual:precache-skip";
import {
  buttonRequest,
  shownNotification,
  type PushData,
} from "#lib/pwa/push.ts";
import {
  cacheName,
  OFFLINE_PATH,
  planFetch,
  precacheUrls,
  SKIP_WAITING,
  staleCaches,
} from "#lib/pwa/worker.ts";

const CACHE = cacheName(version);
const PRECACHE = precacheUrls(immutable, assets, skip);
const precached = new Set(PRECACHE);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        staleCaches(names, CACHE).map((name) => caches.delete(name)),
      );
      // open pages, also those loaded before any worker existed, so the update prompt can reload them
      await self.clients.claim();
    })(),
  );
});

// A new version waits for the person's consent: only the update prompt activates it.
self.addEventListener("message", (event) => {
  if (event.data?.type === SKIP_WAITING) void self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const plan = planFetch(
    request,
    new URL(request.url),
    self.location.origin,
    precached,
  );
  if (plan === "precached") {
    event.respondWith(
      caches
        .open(CACHE)
        .then(async (cache) => (await cache.match(request)) ?? fetch(request)),
    );
  } else if (plan === "navigation") {
    event.respondWith(
      fetch(request).catch(async () => {
        const offline = await caches
          .open(CACHE)
          .then((cache) => cache.match(OFFLINE_PATH));
        return offline ?? Response.error();
      }),
    );
  }
});

self.addEventListener("push", (event) => {
  const { title, options } = shownNotification(event.data?.text());
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data as PushData;
  const button = buttonRequest(event.action, data, Date.now());
  event.waitUntil(
    (async () => {
      if (button) {
        try {
          const res = await fetch(button.path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(button.body),
          });
          if (res.ok) return;
        } catch (err) {
          console.warn("notification button failed", err);
        }
      }
      // a tap, or a button that could not do it (signed out, settled meanwhile, no connection): the page shows how things are
      await self.clients.openWindow(data.path);
    })(),
  );
});
