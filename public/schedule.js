// Shared scheduling logic — used by both the browser app and the Worker cron.
//
// Reminder shape:
// {
//   id, text, active,
//   times:     ["08:00", "13:00", "20:00"],     // one or more times per day (HH:MM, 24h)
//   repeat:    "daily" | "weekly" | "monthly" | "dates",
//   weekdays:  [1, 3, 5],                       // weekly: 0 = Sunday ... 6 = Saturday
//   monthDays: [1, 15, 31],                     // monthly: days of month (31 => last day in short months)
//   dates:     ["2026-12-24"],                  // dates: specific calendar days
//   startDate: "2026-12-02",
//   endDate:   "2027-12-02" | null,             // null = forever (inclusive end)
//   tz:        "Europe/Istanbul"
// }

export const pad = (n) => String(n).padStart(2, "0");

export function ymd(y, m, d) {
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// Wall-clock parts of an instant in a given IANA time zone.
export function localParts(date, tz) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz || "UTC",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
  });
  const p = {};
  for (const { type, value } of fmt.formatToParts(date)) p[type] = value;
  const y = +p.year, m = +p.month, d = +p.day;
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { y, m, d, dow, date: ymd(y, m, d), time: `${p.hour}:${p.minute}` };
}

// Does the reminder occur on this calendar day (ignoring time of day)?
export function occursOnDay(rem, y, m, d) {
  if (rem?.kind === "event") return eventOnDay(rem, y, m, d);
  const date = ymd(y, m, d);
  if (rem.startDate && date < rem.startDate) return false;
  if (rem.endDate && date > rem.endDate) return false;
  switch (rem.repeat) {
    case "daily":
      return true;
    case "weekly": {
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      return (rem.weekdays || []).includes(dow);
    }
    case "monthly": {
      const last = daysInMonth(y, m);
      return (rem.monthDays || []).some((md) => Math.min(md, last) === d);
    }
    case "dates":
      return (rem.dates || []).includes(date);
    default:
      return false;
  }
}

// Should this reminder fire at the given instant (minute precision)?
export function isDue(rem, instant) {
  if (!rem || rem.active === false || rem.kind === "event") return false;
  const lp = localParts(instant, rem.tz);
  if (!(rem.times || []).includes(lp.time)) return false;
  return occursOnDay(rem, lp.y, lp.m, lp.d);
}

// Next occurrence as { date: "YYYY-MM-DD", time: "HH:MM" } in the reminder's zone, or null.
export function nextOccurrence(rem, from = new Date(), horizonDays = 800) {
  if (!rem || rem.active === false || rem.kind === "event") return null;
  const now = localParts(from, rem.tz);
  const times = [...(rem.times || [])].sort();
  if (!times.length) return null;
  let cur = new Date(Date.UTC(now.y, now.m - 1, now.d));
  for (let i = 0; i < horizonDays; i++) {
    const y = cur.getUTCFullYear(), m = cur.getUTCMonth() + 1, d = cur.getUTCDate();
    const date = ymd(y, m, d);
    if (rem.endDate && date > rem.endDate) return null;
    if (occursOnDay(rem, y, m, d)) {
      const t = i === 0 ? times.find((x) => x > now.time) : times[0];
      if (t) return { date, time: t };
    }
    cur = new Date(cur.getTime() + 86400000);
  }
  return null;
}

// Convert a local wall-clock date/time in `tz` to a UTC Date (handles DST via two-pass correction).
export function zonedToUtc(date, time, tz) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const target = Date.UTC(y, m - 1, d, hh, mm);
  let guess = target;
  for (let i = 0; i < 2; i++) {
    const lp = localParts(new Date(guess), tz);
    const [lh, lm] = lp.time.split(":").map(Number);
    const seen = Date.UTC(lp.y, lp.m - 1, lp.d, lh, lm);
    guess += target - seen;
  }
  return new Date(guess);
}

export function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + n * 86400000);
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function addMonths(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = (total % 12) + 1;
  return ymd(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

// ---------- completion tracking ----------
// done map: { "<reminderId>|<YYYY-MM-DD>|<HH:MM>": [1 | 0, updatedAtMs] }
// Each slot keeps its latest state with a timestamp, so ticks made on the phone and
// "Done" taps on a notification merge correctly (newest wins).

export const FOLLOW_UP_MINUTES = 30;

export const slotKey = (id, date, time) => `${id}|${date}|${time}`;

export function isDone(done, id, date, time) {
  return !!(done && done[slotKey(id, date, time)]?.[0]);
}

export function mergeDone(...maps) {
  const out = {};
  for (const m of maps) {
    if (!m || typeof m !== "object") continue;
    for (const [k, v] of Object.entries(m)) {
      if (!Array.isArray(v) || v.length !== 2) continue;
      const cur = out[k];
      if (!cur || Number(v[1]) > cur[1]) out[k] = [v[0] ? 1 : 0, Number(v[1]) || 0];
    }
  }
  return out;
}

// Keep only the last few days of history so the record stays small.
export function pruneDone(done, today, keepDays = 35) {
  const from = addDays(today, -keepDays);
  const out = {};
  for (const [k, v] of Object.entries(done || {})) {
    const date = k.split("|")[1];
    if (date && date >= from) out[k] = v;
  }
  return out;
}

// Today's slots for a reminder: [{ time, done, past, overdue }]
export function todaySlots(rem, done, now = new Date()) {
  if (!rem || rem.active === false || rem.kind === "event") return [];
  const lp = localParts(now, rem.tz);
  if (!occursOnDay(rem, lp.y, lp.m, lp.d)) return [];
  const nowMin = toMin(lp.time);
  return [...(rem.times || [])].sort().map((time) => {
    const d = isDone(done, rem.id, lp.date, time);
    const past = toMin(time) <= nowMin;
    return { date: lp.date, time, done: d, past, overdue: !d && nowMin - toMin(time) >= FOLLOW_UP_MINUTES };
  });
}

const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

// ---------- calendar events & notes ----------
// Event (created from the calendar only):
//   { kind: "event", id, text, date: "YYYY-MM-DD", time: "HH:MM" | null, alerts: [minutesBefore], yearly, tz }
//   All-day events use 09:00 as their reference time for alerts.
// Note: { repeat: "none", times: [] } — shown in the summary, never notifies.

export const ALL_DAY_TIME = "09:00";
export const ALERT_LABELS = { 0: "On the day", 120: "2 hours before", 1440: "1 day before", 10080: "1 week before" };

export const isEvent = (r) => r?.kind === "event";

// Does the event fall on this calendar day?
export function eventOnDay(ev, y, m, d) {
  const [ey, em, ed] = ev.date.split("-").map(Number);
  if (!ev.yearly) return ey === y && em === m && ed === d;
  if (y < ey) return false;
  const day = Math.min(ed, daysInMonth(y, em)); // 29 Feb -> 28 Feb in other years
  return em === m && day === d;
}

// Shift a wall-clock date/time by a number of minutes (pure calendar arithmetic).
function shiftLocal(date, time, minutes) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d, hh, mm) + minutes * 60000);
  return { date: ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()), time: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}` };
}

// If one of the event's alerts is due at this instant, return { minutesBefore, date }, else null.
export function dueEventAlert(ev, instant, done) {
  if (!isEvent(ev) || ev.active === false || !(ev.alerts || []).length) return null;
  const lp = localParts(instant, ev.tz);
  const base = ev.time || ALL_DAY_TIME;
  const years = ev.yearly ? [lp.y, lp.y + 1] : [Number(ev.date.slice(0, 4))];
  for (const y of years) {
    const [, em, ed] = ev.date.split("-").map(Number);
    if (ev.yearly && y < Number(ev.date.slice(0, 4))) continue;
    const day = ymd(y, em, Math.min(ed, daysInMonth(y, em)));
    if (done && isDone(done, ev.id, day, EVENT_DAY)) continue; // already completed
    for (const mins of ev.alerts) {
      const at = shiftLocal(day, base, -mins);
      if (at.date === lp.date && at.time === lp.time) return { minutesBefore: mins, date: day };
    }
  }
  return null;
}

export function alertPhrase(mins) {
  return { 0: "today", 120: "in 2 hours", 1440: "tomorrow", 10080: "in 1 week" }[mins] ?? "soon";
}


// ---------- events: completion ----------
// A calendar event is ticked off once per occurrence, stored under the time slot "day".
export const EVENT_DAY = "day";

// ---------- finished items ----------
// One-off things whose day has passed, and repeats whose end date has passed, are finished:
// the app removes them. Notes and yearly events never finish.
export function isFinished(r, today) {
  if (!r) return false;
  if (r.kind === "event") return !r.yearly && !!r.date && r.date < today;
  if (r.repeat === "none") return false;
  if (r.repeat === "dates") return (r.dates || []).length > 0 && r.dates.every((d) => d < today);
  return !!r.endDate && r.endDate < today;
}

// ---------- sync: merge by reminder, newest edit wins ----------
// Each reminder carries updatedAt (ms). Deleted ids are kept as tombstones { id: deletedAtMs }
// so an older copy elsewhere cannot bring them back. Used by the phone and the server alike.
export function mergeReminders(serverList = [], clientList = [], tombstones = {}) {
  const pick = new Map();
  for (const r of serverList) if (r?.id) pick.set(r.id, r);
  for (const r of clientList) {
    if (!r?.id) continue;
    const cur = pick.get(r.id);
    if (!cur || (r.updatedAt || 0) >= (cur.updatedAt || 0)) pick.set(r.id, r);
  }
  const alive = (r) => !((tombstones[r.id] || 0) >= (r.updatedAt || 0) && tombstones[r.id]);
  // keep the phone's order, then anything only the server had (made on another device) first
  const fromClient = clientList.filter((r) => r?.id).map((r) => pick.get(r.id));
  const onlyServer = serverList.filter((r) => r?.id && !clientList.some((c) => c?.id === r.id)).map((r) => pick.get(r.id));
  return [...onlyServer, ...fromClient].filter(alive);
}

export function mergeTombstones(a = {}, b = {}, now = Date.now(), keepMs = 60 * 86400000) {
  const out = {};
  for (const src of [a, b]) for (const [id, t] of Object.entries(src || {})) {
    const ts = Number(t) || 0;
    if (now - ts < keepMs && ts > (out[id] || 0)) out[id] = ts;
  }
  return out;
}
