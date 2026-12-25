// Server rules (src/logic.js), tested without Cloudflare.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applySync, applyDone, applySnooze, duePushes, isAbandoned, digestText } from "../src/logic.js";

const tz = "Europe/Istanbul";
const at = (iso) => new Date(iso).getTime();
const R = (id, times, extra = {}) => ({ id, text: id, times, repeat: "daily", startDate: "2026-12-01", endDate: null, tz, updatedAt: 1, ...extra });
const titles = (pushes) => pushes.map((p) => p.title + " | " + p.body);

test("sync merges with the stored copy and keeps ticks", () => {
  const prev = { reminders: [R("a", ["08:00"], { updatedAt: 5 })], done: { "a|2026-12-25|08:00": [1, 10] } };
  const dev = applySync(prev, { tz, reminders: [R("b", ["09:00"], { updatedAt: 6 })], done: {} });
  assert.deepEqual(dev.reminders.map((r) => r.id), ["a", "b"]);
  assert.equal(dev.done["a|2026-12-25|08:00"][0], 1);
});

test("Done from a notification is seen by the very next push check (no nag after it)", () => {
  let dev = applySync({}, { tz, subscription: { endpoint: "x" }, reminders: [R("su", ["16:40"], { nag: 10 })] });
  const t = at("2026-12-25T14:00:00Z"); // 17:00 Istanbul, 20 min after 16:40
  assert.equal(duePushes(dev, "id", t).pushes.length, 1);
  dev = applyDone(dev, { reminderId: "su", date: "2026-12-25", time: "16:40" });
  assert.equal(duePushes(dev, "id", t).pushes.length, 0);
  assert.equal(applyDone(dev, { reminderId: "su", date: "bad", time: "16:40" }), null);
});

test("on-time, 30-minute warning, nag and digest", () => {
  const dev = { tz, digest: "08:30", done: {}, reminders: [R("on", ["10:00"]), R("warn", ["09:30"]), R("nag", ["09:40"], { nag: 10 })] };
  assert.deepEqual(titles(duePushes(dev, "id", at("2026-12-25T07:00:00Z")).pushes), [ // 10:00
    "RemindMe | on", "Still not done · 09:30 | warn", "⚠️ Not done yet · 09:40 (20 min late) | nag"]);
  const morning = duePushes(dev, "id", at("2026-12-25T05:30:00Z")).pushes; // 08:30
  assert.equal(morning[0].title, "☀️ Today");
  assert.match(morning[0].body, /on 10:00/);
});

test("snooze fires once, then is consumed", () => {
  const now = at("2026-12-25T07:00:00Z");
  const { dev } = applySnooze({ tz, reminders: [], snoozes: [] }, { reminderId: "x", text: "Call", minutes: 10 }, now);
  const later = now + 10 * 60000;
  const r = duePushes(dev, "id", later);
  assert.deepEqual(titles(r.pushes), ["RemindMe · snoozed | Call"]);
  assert.deepEqual(r.snoozesLeft, []);
});

test("completed calendar event: no alert and not in the digest", () => {
  const ev = { id: "e", kind: "event", text: "Dentist", date: "2026-12-25", time: "18:00", alerts: [0], tz, repeat: "none", times: [] };
  const dev = { tz, digest: "18:00", reminders: [ev], done: { "e|2026-12-25|day": [1, 1] } };
  assert.equal(duePushes(dev, "id", at("2026-12-25T15:00:00Z")).pushes.length, 0);
  assert.equal(digestText([ev], { y: 2026, m: 12, d: 25, date: "2026-12-25" }, dev.done), "");
});

test("abandoned records", () => {
  assert.equal(isAbandoned({ subscription: null, reminders: [], updatedAt: 0 }), true);
  assert.equal(isAbandoned({ subscription: { endpoint: "x" }, reminders: [], updatedAt: 0 }), false);
  assert.equal(isAbandoned({ subscription: null, reminders: [], updatedAt: Date.now() }), false);
});
