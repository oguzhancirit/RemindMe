// RemindMe — Cloudflare Worker
//  • serves the PWA from /public (embedded at build time by scripts/bundle-assets.mjs)
//  • /api/*  : device registration + reminder sync, test push, snooze
//  • cron    : every minute, sends Web Push for reminders that are due
//
// Storage (KV namespace REMINDERS):
//   "devices"     -> JSON array of device ids
//   "dev:<id>"    -> { subscription, tz, reminders: [...], snoozes: [...], updatedAt }

import { isDue, localParts, isDone, mergeDone, pruneDone, slotKey, FOLLOW_UP_MINUTES, dueEventAlert, alertPhrase, occursOnDay, eventOnDay, addDays, mergeReminders, mergeTombstones } from "../public/schedule.js";
import { sendPush } from "./webpush.js";
import ASSETS from "./assets.gen.js";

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
const time24 = /^([01]\d|2[0-3]):[0-5]\d$/;
const NAG_WINDOW_MIN = 360; // keep nagging for up to 6 hours after the time…
const MAX_REMINDERS = 200;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

function vapidFromEnv(env) {
  return {
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject: env.VAPID_SUBJECT || "mailto:remindme@example.com",
  };
}

async function getIndex(env) {
  return (await env.REMINDERS.get("devices", "json")) || [];
}

async function getDevice(env, id) {
  return env.REMINDERS.get(`dev:${id}`, "json");
}

async function putDevice(env, id, dev) {
  dev.updatedAt = Date.now();
  await env.REMINDERS.put(`dev:${id}`, JSON.stringify(dev));
  const idx = await getIndex(env);
  if (!idx.includes(id)) {
    idx.push(id);
    await env.REMINDERS.put("devices", JSON.stringify(idx));
  }
}

async function removeDevice(env, id) {
  await env.REMINDERS.delete(`dev:${id}`);
  const idx = (await getIndex(env)).filter((x) => x !== id);
  await env.REMINDERS.put("devices", JSON.stringify(idx));
}

function sanitizeReminder(r) {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  const date = /^\d{4}-\d{2}-\d{2}$/;
  return {
    id: String(r.id || "").slice(0, 64),
    text: String(r.text || "").slice(0, 500),
    active: r.active !== false,
    times: (r.times || []).filter((t) => time.test(t)).slice(0, 24),
    repeat: ["daily", "weekly", "monthly", "dates", "none"].includes(r.repeat) ? r.repeat : "daily",
    kind: r.kind === "event" ? "event" : undefined,
    date: date.test(r.date) ? r.date : undefined,
    time: time.test(r.time) ? r.time : null,
    alerts: (r.alerts || []).map(Number).filter((n) => [0, 120, 1440, 10080].includes(n)),
    yearly: !!r.yearly,
    nag: [5, 10, 15].includes(Number(r.nag)) ? Number(r.nag) : 0,
    checked: !!r.checked,
    createdAt: Number(r.createdAt) || undefined,
    updatedAt: Number(r.updatedAt) || 0,
    duration: typeof r.duration === "string" ? r.duration.slice(0, 12) : undefined,
    weekdays: (r.weekdays || []).map(Number).filter((n) => n >= 0 && n <= 6),
    monthDays: (r.monthDays || []).map(Number).filter((n) => n >= 1 && n <= 31),
    dates: (r.dates || []).filter((d) => date.test(d)).slice(0, 366),
    startDate: date.test(r.startDate) ? r.startDate : null,
    endDate: date.test(r.endDate) ? r.endDate : null,
    tz: String(r.tz || "UTC").slice(0, 64),
  };
}

function reminderPayload(rem, extra = {}) {
  return {
    title: "RemindMe",
    body: rem.text,
    reminderId: rem.id,
    tag: `${rem.id}-${Date.now()}`,
    ...extra,
  };
}

function cleanDone(done, tz) {
  return pruneDone(done, localParts(new Date(), tz || "UTC").date);
}

async function handleApi(request, env, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
  const route = parts[1];

  if (route === "config" && request.method === "GET") {
    return json({ vapidPublicKey: env.VAPID_PUBLIC_KEY || null });
  }

  const id = parts[2];
  if (!id || !ID_RE.test(id)) return json({ error: "bad device id" }, 400);

  // PUT /api/device/:id  { subscription, tz, reminders }
  if (route === "device" && request.method === "PUT") {
    const body = await request.json().catch(() => null);
    if (!body) return json({ error: "bad json" }, 400);
    const prev = (await getDevice(env, id)) || {};
    // Merge per reminder (newest edit wins) instead of replacing the list, so two copies of
    // the app — or a stale one — cannot wipe each other's changes. Deletions are tombstones.
    const deleted = mergeTombstones(prev.deleted, body.deleted);
    const incoming = Array.isArray(body.reminders) ? body.reminders.slice(0, MAX_REMINDERS).map(sanitizeReminder) : [];
    const dev = {
      subscription: body.subscription?.endpoint ? body.subscription : prev.subscription || null,
      tz: String(body.tz || prev.tz || "UTC").slice(0, 64),
      reminders: mergeReminders(prev.reminders || [], incoming, deleted).slice(0, MAX_REMINDERS),
      deleted,
      snoozes: prev.snoozes || [],
      done: cleanDone(mergeDone(prev.done, body.done), body.tz || prev.tz),
      digest: body.digest === null ? null : time24.test(body.digest) ? body.digest : prev.digest ?? null,
    };
    await putDevice(env, id, dev);
    return json({ ok: true, hasSubscription: !!dev.subscription, done: dev.done, reminders: dev.reminders, deleted: dev.deleted });
  }

  // POST /api/done/:id  { reminderId, date, time, done }  (the notification's "Done" button)
  if (route === "done" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const dev = await getDevice(env, id);
    if (!dev) return json({ error: "unknown device" }, 404);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date) || !/^(\d{2}:\d{2}|day)$/.test(body.time)) return json({ error: "bad slot" }, 400);
    const key = slotKey(String(body.reminderId || "").slice(0, 64), body.date, body.time);
    dev.done = cleanDone(mergeDone(dev.done, { [key]: [body.done === false ? 0 : 1, Date.now()] }), dev.tz);
    await putDevice(env, id, dev);
    return json({ ok: true, done: dev.done });
  }

  // GET /api/device/:id  -> everything saved for this code (used by "Restore from code")
  if (route === "device" && request.method === "GET") {
    const dev = await getDevice(env, id);
    if (!dev) return json({ error: "No data for this code" }, 404);
    return json({ reminders: dev.reminders || [], deleted: dev.deleted || {}, done: dev.done || {}, tz: dev.tz, digest: dev.digest ?? null });
  }

  if (route === "device" && request.method === "DELETE") {
    await removeDevice(env, id);
    return json({ ok: true });
  }

  // POST /api/test/:id  -> send a push right now
  if (route === "test" && request.method === "POST") {
    const dev = await getDevice(env, id);
    if (!dev?.subscription) return json({ error: "no subscription for this device" }, 404);
    const res = await sendPush(
      dev.subscription,
      { title: "RemindMe", body: "Notifications are working 🎉", tag: `test-${Date.now()}`, test: true, device: id },
      vapidFromEnv(env),
    );
    return json({ ok: res.ok, status: res.status }, res.ok ? 200 : 502);
  }

  // POST /api/snooze/:id  { reminderId, text, minutes }
  if (route === "snooze" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const dev = await getDevice(env, id);
    if (!dev) return json({ error: "unknown device" }, 404);
    const minutes = Math.min(Math.max(Number(body.minutes) || 10, 1), 240);
    const at = Math.floor(Date.now() / 60000) + minutes; // epoch minutes
    dev.snoozes = (dev.snoozes || []).filter((s) => s.at > at - 1440).slice(-50);
    const slot = /^\d{4}-\d{2}-\d{2}$/.test(body.slot?.date) && /^\d{2}:\d{2}$/.test(body.slot?.time)
      ? { date: body.slot.date, time: body.slot.time } : null;
    dev.snoozes.push({ at, reminderId: String(body.reminderId || ""), text: String(body.text || "").slice(0, 500), slot });
    await putDevice(env, id, dev);
    return json({ ok: true, at: at * 60000 });
  }

  return json({ error: "not found" }, 404);
}

// "Vitamins 08:30, 14:00 · Gym 19:00 · 🎂 Ali's birthday tomorrow"
function digestText(reminders, lp, done) {
  const [y, m, d] = [lp.y, lp.m, lp.d];
  const tmr = addDays(lp.date, 1).split("-").map(Number);
  const parts = [];
  for (const r of reminders) {
    if (r.active === false) continue;
    if (r.kind === "event") {
      if (eventOnDay(r, y, m, d)) parts.push(`📅 ${r.text} today${r.time ? ` ${r.time}` : ""}`);
      else if (eventOnDay(r, ...tmr)) parts.push(`📅 ${r.text} tomorrow`);
      continue;
    }
    if (r.repeat === "none") continue;
    if (occursOnDay(r, y, m, d)) {
      const left = [...(r.times || [])].sort().filter((t) => !isDone(done, r.id, lp.date, t));
      if (left.length) parts.push(`${r.text} ${left.join(", ")}`);
    }
  }
  return parts.length ? parts.join(" · ") : "";
}

async function runCron(scheduledTime, env) {
  const vapid = vapidFromEnv(env);
  if (!vapid.publicKey || !vapid.privateKey) {
    console.log("VAPID keys missing; skipping");
    return;
  }
  const instant = new Date(scheduledTime);
  const minute = Math.floor(scheduledTime / 60000);
  const ids = await getIndex(env);

  for (const id of ids) {
    const dev = await getDevice(env, id);
    // Forget abandoned records (no notifications, nothing saved, untouched for 30 days).
    if (dev && !dev.subscription && !(dev.reminders || []).length && Date.now() - (dev.updatedAt || 0) > 30 * 86400000) {
      await removeDevice(env, id);
      continue;
    }
    if (!dev?.subscription) continue;

    const due = [];
    const followUpAt = new Date(scheduledTime - FOLLOW_UP_MINUTES * 60000);
    // Morning summary at the time the user chose.
    if (dev.digest) {
      const lp = localParts(instant, dev.tz);
      if (lp.time === dev.digest) {
        const body = digestText(dev.reminders || [], lp, dev.done);
        if (body) due.push({ title: "☀️ Today", body, tag: `digest-${lp.date}`, device: id });
      }
    }
    for (const r of dev.reminders || []) {
      // Calendar events: "1 day before", "2 hours before", ... alerts.
      if (r.kind === "event") {
        const hit = dueEventAlert(r, instant, dev.done);
        if (hit) due.push(reminderPayload(r, { device: id, body: `${r.text} · ${alertPhrase(hit.minutesBefore)}`, title: "RemindMe · calendar", tag: `ev-${r.id}-${hit.date}-${hit.minutesBefore}`, slot: { date: hit.date, time: "day" } }));
        continue;
      }
      // On time — unless it was already ticked off early.
      if (isDue(r, instant)) {
        const lp = localParts(instant, r.tz);
        if (!isDone(dev.done, r.id, lp.date, lp.time)) {
          due.push(reminderPayload(r, { device: id, slot: { date: lp.date, time: lp.time } }));
        }
      }
      // Nag mode: every N minutes until it is ticked (up to 3 hours).
      if (r.nag) {
        for (let k = 1; k * r.nag <= NAG_WINDOW_MIN; k++) {
          const past = new Date(scheduledTime - k * r.nag * 60000);
          if (!isDue(r, past)) continue;
          const lp = localParts(past, r.tz);
          if (isDone(dev.done, r.id, lp.date, lp.time)) continue;
          // …or until the reminder's next time has started (that one takes over the nagging).
          const nowLp = localParts(instant, r.tz);
          const superseded = (r.times || []).some((t) =>
            lp.date === nowLp.date ? t > lp.time && t <= nowLp.time : t <= nowLp.time);
          if (superseded) continue;
          const late = k * r.nag;
          due.push(reminderPayload(r, {
            device: id, slot: { date: lp.date, time: lp.time }, followUp: true,
            title: `⚠️ Not done yet · ${lp.time} (${late >= 60 ? `${Math.floor(late / 60)}h${late % 60 ? ` ${late % 60}m` : ""}` : `${late} min`} late)`,
            tag: `nag-${r.id}-${lp.date}-${lp.time}-${k}`,
          }));
        }
        continue; // nag replaces the single 30-minute warning
      }
      // 30 minutes later, still not ticked: warn.
      if (isDue(r, followUpAt)) {
        const lp = localParts(followUpAt, r.tz);
        if (!isDone(dev.done, r.id, lp.date, lp.time)) {
          due.push(reminderPayload(r, {
            device: id, slot: { date: lp.date, time: lp.time }, followUp: true,
            title: `Still not done · ${lp.time}`,
            tag: `fu-${r.id}-${lp.date}-${lp.time}`,
          }));
        }
      }
    }

    const snoozes = dev.snoozes || [];
    const dueSnoozes = snoozes.filter((s) => s.at <= minute);
    for (const s of dueSnoozes) {
      if (s.slot && isDone(dev.done, s.reminderId, s.slot.date, s.slot.time)) continue;
      due.push({ title: "RemindMe · snoozed", body: s.text, reminderId: s.reminderId, tag: `snz-${s.reminderId}-${s.at}`, device: id, slot: s.slot });
    }

    let gone = false;
    for (const payload of due) {
      try {
        const res = await sendPush(dev.subscription, payload, vapid);
        if (res.status === 404 || res.status === 410) { gone = true; break; }
        if (!res.ok) console.log(`push ${id} -> ${res.status} ${await res.text()}`);
      } catch (e) {
        console.log(`push ${id} failed: ${e}`);
      }
    }

    if (gone) {
      dev.subscription = null;
      await putDevice(env, id, dev);
    } else if (dueSnoozes.length) {
      dev.snoozes = snoozes.filter((s) => s.at > minute);
      await putDevice(env, id, dev);
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (e) {
        return json({ error: String(e) }, 500);
      }
    }
    return serveAsset(url);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runCron(controller.scheduledTime, env));
  },
};
