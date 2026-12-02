// RemindMe service worker: offline shell, push notifications, notification actions.
const CACHE = "remindme-v17";
const SHELL = ["/", "/index.html", "/styles.css", "/app.js", "/fx.js", "/vendor/folder.js", "/vendor/folder.css", "/electric-border.js", "/line-spiral.js", "/promptbar.js", "/holo-mosaic.js", "/calendar.js", "/vendor/motion.js", "/schedule.js", "/manifest.webmanifest",
  "/icons/icon-192.png", "/icons/apple-touch-icon.png"];

const VIBRATE = [400, 150, 400, 150, 800, 300, 400, 150, 400];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Network first (so updates arrive), cache fallback (so it opens offline).
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(e.request);
      if (res.ok) (await caches.open(CACHE)).put(e.request, res.clone());
      return res;
    } catch {
      return (await caches.match(e.request)) || (await caches.match("/index.html"));
    }
  })());
});

async function notify(data) {
  const title = data.title || "RemindMe";
  await self.registration.showNotification(title, {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: data.tag || `rm-${Date.now()}`,
    renotify: true,
    requireInteraction: true,
    vibrate: VIBRATE,
    timestamp: Date.now(),
    data,
    actions: data.test ? [] : [
      { action: "done", title: "Done ✓" },
      { action: "snooze", title: "Snooze 10 min" },
    ],
  });
  try { if (self.navigator.setAppBadge) await self.navigator.setAppBadge(1); } catch {}
  // If the app is open, show the full-screen in-app alert too.
  const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const w of wins) w.postMessage({ type: "reminder", data });
}

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data?.text() }; }
  e.waitUntil(notify(data));
});

// Used by the app when it fires a reminder locally (no server configured).
self.addEventListener("message", (e) => {
  if (e.data?.type === "local-notify") e.waitUntil(notify(e.data.data));
});

self.addEventListener("notificationclick", (e) => {
  const n = e.notification;
  const data = n.data || {};
  n.close();
  e.waitUntil((async () => {
    try { if (self.navigator.clearAppBadge) await self.navigator.clearAppBadge(); } catch {}
    if (e.action === "done") {
      if (data.device && data.slot) {
        await fetch(`/api/done/${data.device}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reminderId: data.reminderId, date: data.slot.date, time: data.slot.time, done: true }),
        }).catch(() => {});
      }
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of wins) w.postMessage({ type: "done", data });
      return;
    }
    if (e.action === "snooze") {
      if (data.device) {
        await fetch(`/api/snooze/${data.device}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reminderId: data.reminderId, text: data.body, minutes: 10, slot: data.slot }),
        }).catch(() => {});
      }
      return;
    }
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (wins.length) return wins[0].focus();
    return self.clients.openWindow("/");
  })());
});
