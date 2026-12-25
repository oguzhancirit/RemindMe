// Server-side rules with no Cloudflare dependencies, so they can be unit-tested directly:
// what a device's record looks like after a sync, and which pushes are due at a given minute.
import {
  isDue, localParts, isDone, mergeDone, pruneDone, slotKey, FOLLOW_UP_MINUTES, dueEventAlert, alertPhrase,
  occursOnDay, eventOnDay, addDays, mergeReminders, mergeTombstones,
} from "../public/schedule.js";

export const MAX_REMINDERS = 200;
export const NAG_WINDOW_MIN = 360; // keep nagging for up to 6 hours after the time…
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function sanitizeReminder(r) {
  return {
    id: String(r.id || "").slice(0, 64),
    text: String(r.text || "").slice(0, 500),
    active: r.active !== false,
    times: (r.times || []).filter((t) => TIME.test(t)).slice(0, 24),
    repeat: ["daily", "weekly", "monthly", "dates", "none"].includes(r.repeat) ? r.repeat : "daily",
    kind: r.kind === "event" ? "event" : undefined,
    date: DATE.test(r.date) ? r.date : undefined,
    time: TIME.test(r.time) ? r.time : null,
    alerts: (r.alerts || []).map(Number).filter((n) => [0, 120, 1440, 10080].includes(n)),
    yearly: !!r.yearly,
    nag: [5, 10, 15].includes(Number(r.nag)) ? Number(r.nag) : 0,
    checked: !!r.checked,
    createdAt: Number(r.createdAt) || undefined,
    updatedAt: Number(r.updatedAt) || 0,
    duration: typeof r.duration === "string" ? r.duration.slice(0, 12) : undefined,
    weekdays: (r.weekdays || []).map(Number).filter((n) => n >= 0 && n <= 6),
    monthDays: (r.monthDays || []).map(Number).filter((n) => n >= 1 && n <= 31),
    dates: (r.dates || []).filter((d) => DATE.test(d)).slice(0, 366),
    startDate: DATE.test(r.startDate) ? r.startDate : null,
    endDate: DATE.test(r.endDate) ? r.endDate : null,
    tz: String(r.tz || "UTC").slice(0, 64),
  };
}

const cleanDone = (done, tz) => pruneDone(done, localParts(new Date(), tz || "UTC").date);

// A sync from the phone: merge per reminder (newest edit wins), deletions as tombstones,
// ticks merged per slot (newest wins).
export function applySync(prev = {}, body = {}) {
  const deleted = mergeTombstones(prev.deleted, body.deleted);
  const incoming = Array.isArray(body.reminders) ? body.reminders.slice(0, MAX_REMINDERS).map(sanitizeReminder) : [];
  return {
    subscription: body.subscription?.endpoint ? body.subscription : prev.subscription || null,
    tz: String(body.tz || prev.tz || "UTC").slice(0, 64),
    reminders: mergeReminders(prev.reminders || [], incoming, deleted).slice(0, MAX_REMINDERS),
    deleted,
    snoozes: prev.snoozes || [],
    done: cleanDone(mergeDone(prev.done, body.done), body.tz || prev.tz),
    digest: body.digest === null ? null : TIME.test(body.digest) ? body.digest : prev.digest ?? null,
    updatedAt: prev.updatedAt,
  };
}

export function applyDone(dev, body) {
  if (!DATE.test(body.date) || !/^(\d{2}:\d{2}|day)$/.test(body.time)) return null;
  const key = slotKey(String(body.reminderId || "").slice(0, 64), body.date, body.time);
  return { ...dev, done: cleanDone(mergeDone(dev.done, { [key]: [body.done === false ? 0 : 1, Date.now()] }), dev.tz) };
}

export function applySnooze(dev, body, nowMs = Date.now()) {
  const minutes = Math.min(Math.max(Number(body.minutes) || 10, 1), 240);
  const at = Math.floor(nowMs / 60000) + minutes; // epoch minutes
  const slot = DATE.test(body.slot?.date) && /^(\d{2}:\d{2}|day)$/.test(body.slot?.time) ? { date: body.slot.date, time: body.slot.time } : null;
  const snoozes = (dev.snoozes || []).filter((s) => s.at > at - 1440).slice(-50);
  snoozes.push({ at, reminderId: String(body.reminderId || ""), text: String(body.text || "").slice(0, 500), slot });
  return { dev: { ...dev, snoozes }, at };
}

// "Vitamins 08:30, 14:00 · Gym 19:00 · 📅 Ali's birthday tomorrow"
export function digestText(reminders, lp, done) {
  const [y, m, d] = [lp.y, lp.m, lp.d];
  const tmr = addDays(lp.date, 1).split("-").map(Number);
  const parts = [];
  for (const r of reminders) {
    if (r.active === false) continue;
    if (r.kind === "event") {
      if (isDone(done, r.id, lp.date, "day")) continue;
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

const payload = (rem, extra = {}) => ({ title: "RemindMe", body: rem.text, reminderId: rem.id, tag: `${rem.id}-${Date.now()}`, ...extra });

// Everything that should be pushed to this device at this minute.
// Returns { pushes, snoozesLeft } (snoozesLeft is set when due snoozes were consumed).
export function duePushes(dev, id, scheduledTime) {
  const instant = new Date(scheduledTime);
  const minute = Math.floor(scheduledTime / 60000);
  const due = [];
  const followUpAt = new Date(scheduledTime - FOLLOW_UP_MINUTES * 60000);
  if (dev.digest) {
    const lp = localParts(instant, dev.tz);
    if (lp.time === dev.digest) {
      const body = digestText(dev.reminders || [], lp, dev.done);
      if (body) due.push({ title: "☀️ Today", body, tag: `digest-${lp.date}`, device: id });
    }
  }
  for (const r of dev.reminders || []) {
    // Calendar events: "1 day before", "2 hours before", ... alerts (none once completed).
    if (r.kind === "event") {
      const hit = dueEventAlert(r, instant, dev.done);
      if (hit) due.push(payload(r, { device: id, body: `${r.text} · ${alertPhrase(hit.minutesBefore)}`, title: "RemindMe · calendar", tag: `ev-${r.id}-${hit.date}-${hit.minutesBefore}`, slot: { date: hit.date, time: "day" } }));
      continue;
    }
    // On time — unless it was already ticked off early.
    if (isDue(r, instant)) {
      const lp = localParts(instant, r.tz);
      if (!isDone(dev.done, r.id, lp.date, lp.time)) due.push(payload(r, { device: id, slot: { date: lp.date, time: lp.time } }));
    }
    // Nag mode: every N minutes until ticked, up to 6 hours or until the next time starts.
    if (r.nag) {
      const nowLp = localParts(instant, r.tz);
      for (let k = 1; k * r.nag <= NAG_WINDOW_MIN; k++) {
        const past = new Date(scheduledTime - k * r.nag * 60000);
        if (!isDue(r, past)) continue;
        const lp = localParts(past, r.tz);
        if (isDone(dev.done, r.id, lp.date, lp.time)) continue;
        const superseded = (r.times || []).some((t) => (lp.date === nowLp.date ? t > lp.time && t <= nowLp.time : t <= nowLp.time));
        if (superseded) continue;
        const late = k * r.nag;
        due.push(payload(r, {
          device: id, slot: { date: lp.date, time: lp.time }, followUp: true,
          title: `⚠️ Not done yet · ${lp.time} (${late >= 60 ? `${Math.floor(late / 60)}h${late % 60 ? ` ${late % 60}m` : ""}` : `${late} min`} late)`,
          tag: `nag-${r.id}-${lp.date}-${lp.time}-${k}`,
        }));
      }
      continue; // nag replaces the single 30-minute warning
    }
    if (isDue(r, followUpAt)) {
      const lp = localParts(followUpAt, r.tz);
      if (!isDone(dev.done, r.id, lp.date, lp.time)) {
        due.push(payload(r, { device: id, slot: { date: lp.date, time: lp.time }, followUp: true, title: `Still not done · ${lp.time}`, tag: `fu-${r.id}-${lp.date}-${lp.time}` }));
      }
    }
  }
  const snoozes = dev.snoozes || [];
  const dueSnoozes = snoozes.filter((s) => s.at <= minute);
  for (const s of dueSnoozes) {
    if (s.slot && isDone(dev.done, s.reminderId, s.slot.date, s.slot.time)) continue;
    due.push({ title: "RemindMe · snoozed", body: s.text, reminderId: s.reminderId, tag: `snz-${s.reminderId}-${s.at}`, device: id, slot: s.slot });
  }
  return { pushes: due, snoozesLeft: dueSnoozes.length ? snoozes.filter((s) => s.at > minute) : null };
}

// A record nobody uses: no notifications, nothing saved, untouched for 30 days.
export const isAbandoned = (dev, now = Date.now()) =>
  !!dev && !dev.subscription && !(dev.reminders || []).length && now - (dev.updatedAt || 0) > 30 * 86400000;
