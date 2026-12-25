// RemindMe — Cloudflare Worker
//  • serves the PWA from /public (embedded at build time by scripts/bundle-assets.mjs)
//  • /api/*  : device sync, restore, Done, snooze, test push — each handled by that
//              device's Durable Object (src/store.js)
//  • cron    : every minute, asks every device's Durable Object to send what is due
//
// Storage: Durable Objects (strongly consistent). KV (REMINDERS) is only read once per device
// to move data written by older versions; the rules themselves live in src/logic.js.
import ASSETS from "./assets.gen.js";
export { DeviceStore, Registry } from "./store.js";

const decoded = new Map();
function serveAsset(url) {
  let path = url.pathname === "/" ? "/index.html" : url.pathname;
  let file = ASSETS[path];
  if (!file && !path.includes(".")) { path = "/index.html"; file = ASSETS[path]; }
  if (!file) return new Response("Not found", { status: 404 });
  if (!decoded.has(path)) decoded.set(path, Uint8Array.from(atob(file.b64), (c) => c.charCodeAt(0)));
  const headers = { "content-type": file.type, "cache-control": "no-cache" };
  if (path === "/sw.js") headers["service-worker-allowed"] = "/";
  return new Response(decoded.get(path), { headers });
}

const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const device = (env, id) => env.DEVICE.get(env.DEVICE.idFromName(id));
const registry = (env) => env.REGISTRY.get(env.REGISTRY.idFromName("registry"));

async function handleApi(request, env, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", route, id]
  const route = parts[1];
  if (route === "config" && request.method === "GET") return json({ vapidPublicKey: env.VAPID_PUBLIC_KEY || null });

  const id = parts[2];
  if (!id || !ID_RE.test(id)) return json({ error: "bad device id" }, 400);
  const stub = device(env, id);
  const body = request.method === "POST" || request.method === "PUT" ? await request.json().catch(() => null) : null;

  // PUT /api/device/:id  { subscription, tz, reminders, deleted, done, digest }
  if (route === "device" && request.method === "PUT") {
    if (!body) return json({ error: "bad json" }, 400);
    const { isNew, dev } = await stub.sync(id, body);
    if (isNew) await registry(env).add(id);
    return json({ ok: true, hasSubscription: !!dev.subscription, done: dev.done, reminders: dev.reminders, deleted: dev.deleted });
  }
  // GET /api/device/:id  -> everything saved for this code ("Restore from code")
  if (route === "device" && request.method === "GET") {
    const dev = await stub.read(id);
    if (!dev) return json({ error: "No data for this code" }, 404);
    return json({ reminders: dev.reminders || [], deleted: dev.deleted || {}, done: dev.done || {}, tz: dev.tz, digest: dev.digest ?? null });
  }
  if (route === "device" && request.method === "DELETE") {
    await stub.wipe();
    await registry(env).remove(id);
    return json({ ok: true });
  }
  // POST /api/done/:id  { reminderId, date, time, done }
  if (route === "done" && request.method === "POST") {
    const r = await stub.markDone(id, body || {});
    return r.error ? json({ error: r.error }, r.error === "bad slot" ? 400 : 404) : json({ ok: true, done: r.done });
  }
  // POST /api/snooze/:id  { reminderId, text, minutes, slot }
  if (route === "snooze" && request.method === "POST") {
    const r = await stub.snooze(id, body || {});
    return r.error ? json({ error: r.error }, 404) : json({ ok: true, at: r.at * 60000 });
  }
  // POST /api/test/:id  -> a push right now
  if (route === "test" && request.method === "POST") {
    const r = await stub.test(id);
    if (r.status === 404 && r.ok === undefined) return json({ error: "no subscription for this device" }, 404);
    return json({ ok: r.ok, status: r.status }, r.ok ? 200 : 502);
  }
  return json({ error: "not found" }, 404);
}

async function runCron(scheduledTime, env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) { console.log("VAPID keys missing; skipping"); return; }
  const ids = await registry(env).list();
  const results = await Promise.allSettled(ids.map((id) => device(env, id).tick(id, scheduledTime)));
  const reg = registry(env);
  for (const [k, r] of results.entries()) {
    if (r.status === "fulfilled" && r.value?.abandoned) await reg.remove(ids[k]);
    if (r.status === "rejected") console.log(`tick ${ids[k]} failed: ${r.reason}`);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(request, env, url); }
      catch (e) { return json({ error: String(e) }, 500); }
    }
    return serveAsset(url);
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runCron(controller.scheduledTime, env));
  },
};
