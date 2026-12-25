// Shared state, local storage and sync with the server. Imports no other app module, so it
// is always evaluated first; it reaches the UI only through `hooks` (set by app.js).
import { isFinished, localParts, mergeDone, mergeReminders, mergeTombstones, pruneDone, slotKey } from "./schedule.js";

export const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

export const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const initialDeviceId = LS.get("rm.deviceId", null) || (() => {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[b % 64]).join("");
  LS.set("rm.deviceId", id);
  return id;
})();

// The state other modules read and change.
export const S = {
  deviceId: initialDeviceId,
  reminders: LS.get("rm.reminders", []),
  done: LS.get("rm.done", {}),
  tombstones: LS.get("rm.deleted", {}), // { id: deletedAtMs } — deletions that must sync
  server: { ok: false, vapidPublicKey: null },
  swReg: null,
};
// UI callbacks, filled in by app.js (keeps this module free of UI imports).
export const hooks = { render: () => {}, updateStatus: () => {}, afterRender: () => {} };
// Every reminder carries updatedAt so the server can merge copies (newest edit wins).
if (S.reminders.some((r) => !r.updatedAt)) {
  S.reminders = S.reminders.map((r) => (r.updatedAt ? r : { ...r, updatedAt: r.createdAt || 1 }));
  LS.set("rm.reminders", S.reminders);
}
export const touch = (r) => { r.updatedAt = Date.now(); return r; };
export function persist() { LS.set("rm.reminders", S.reminders); sync(); }
export function forget(ids) {
  const now = Date.now();
  for (const id of ids) S.tombstones[id] = now;
  S.tombstones = mergeTombstones(S.tombstones, {});
  LS.set("rm.deleted", S.tombstones);
  S.reminders = S.reminders.filter((r) => !ids.includes(r.id));
}
// One-off reminders and calendar events whose day has passed, and repeats past their end
// date, leave the app (synced as deletions).
export let cleanedFor = null;
export function cleanupFinished() {
  const t = today();
  if (cleanedFor === t) return false;
  cleanedFor = t;
  const gone = S.reminders.filter((r) => isFinished(r, t)).map((r) => r.id);
  if (!gone.length) return false;
  forget(gone);
  persist();
  return true;
}

export const today = () => localParts(new Date(), TZ).date;


export const DEFAULT_NAG = 10;
// Reminders made before "Nag" existed have no nag field: give them the default.
if (S.reminders.some((r) => r.nag === undefined && r.times?.length && r.kind !== "event")) {
  S.reminders = S.reminders.map((r) => (r.nag === undefined && r.times?.length && r.kind !== "event" ? { ...r, nag: DEFAULT_NAG } : r));
  LS.set("rm.reminders", S.reminders);
}


export function setDone(reminderId, date, time, value) {
  S.done = pruneDone(mergeDone(S.done, { [slotKey(reminderId, date, time)]: [value ? 1 : 0, Date.now()] }), today());
  LS.set("rm.done", S.done);
}


export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}


// ---------- server sync & push ----------
export function urlB64ToUint8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function loadConfig() {
  try {
    const res = await fetch("/api/config", { cache: "no-store" });
    if (!res.ok) throw 0;
    const cfg = await res.json();
    S.server = { ok: !!cfg.vapidPublicKey, vapidPublicKey: cfg.vapidPublicKey };
  } catch { S.server = { ok: false, vapidPublicKey: null }; }
}

export async function getSubscription(create = false) {
  if (!S.swReg || !S.server.vapidPublicKey || !("PushManager" in window)) return null;
  let sub = await S.swReg.pushManager.getSubscription();
  if (sub) {
    // Re-subscribe if the server's key changed.
    const cur = sub.options?.applicationServerKey;
    if (cur) {
      const a = new Uint8Array(cur), b = urlB64ToUint8(S.server.vapidPublicKey);
      if (a.length !== b.length || a.some((x, i) => x !== b[i])) { await sub.unsubscribe(); sub = null; }
    }
  }
  if (!sub && create && Notification.permission === "granted") {
    sub = await S.swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(S.server.vapidPublicKey) });
  }
  return sub;
}

export let syncTimer;
export function sync() { clearTimeout(syncTimer); syncTimer = setTimeout(doSync, 300); }
export async function doSync() {
  if (!S.server.ok) return hooks.updateStatus();
  try {
    const sub = await getSubscription(true);
    const res = await fetch(`/api/device/${S.deviceId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscription: sub ? sub.toJSON() : null, tz: TZ, reminders: S.reminders, deleted: S.tombstones, done: S.done, digest: LS.get("rm.digest", null) }),
    });
    LS.set("rm.lastSync", res.ok ? Date.now() : 0);
    if (res.ok) {
      // The server may know about ticks made from a notification's "Done" button.
      const body = await res.json().catch(() => ({}));
      let changed = false;
      if (body.done) {
        const merged = pruneDone(mergeDone(S.done, body.done), today());
        if (JSON.stringify(merged) !== JSON.stringify(S.done)) { S.done = merged; LS.set("rm.done", S.done); changed = true; }
      }
      // The server merged our list with any other copy (newest edit per reminder wins).
      if (Array.isArray(body.reminders)) {
        if (body.deleted) { S.tombstones = mergeTombstones(S.tombstones, body.deleted); LS.set("rm.deleted", S.tombstones); }
        const merged = mergeReminders(body.reminders, S.reminders, S.tombstones);
        if (JSON.stringify(merged) !== JSON.stringify(S.reminders)) { S.reminders = merged; LS.set("rm.reminders", S.reminders); changed = true; }
      }
      if (changed) hooks.render({ animated: false });
    }
  } catch { LS.set("rm.lastSync", 0); }
  hooks.updateStatus();
}

