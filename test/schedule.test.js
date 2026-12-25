import { test } from "node:test";
import assert from "node:assert/strict";
import { isDue, nextOccurrence, zonedToUtc, addMonths, occursOnDay } from "../public/schedule.js";

const IST = "Europe/Istanbul"; // UTC+3, no DST
const base = { id: "a", text: "Drink water", active: true, tz: IST, startDate: "2026-12-01", endDate: null };

test("daily, three times a day", () => {
  const r = { ...base, repeat: "daily", times: ["08:00", "13:00", "20:00"] };
  assert.equal(isDue(r, new Date("2026-12-02T05:00:00Z")), true);  // 08:00 Istanbul
  assert.equal(isDue(r, new Date("2026-12-02T10:00:00Z")), true);  // 13:00
  assert.equal(isDue(r, new Date("2026-12-02T10:01:00Z")), false);
  assert.equal(isDue(r, new Date("2026-11-30T05:00:00Z")), false); // before start
});

test("end date is inclusive", () => {
  const r = { ...base, repeat: "daily", times: ["09:00"], endDate: "2026-12-31" };
  assert.equal(isDue(r, new Date("2026-12-31T06:00:00Z")), true);
  assert.equal(isDue(r, new Date("2027-01-01T06:00:00Z")), false);
});

test("weekly on chosen weekdays", () => {
  const r = { ...base, repeat: "weekly", weekdays: [1, 3], times: ["07:30"] }; // Mon, Wed
  assert.equal(isDue(r, new Date("2026-12-07T04:30:00Z")), true);  // Mon 7 Dec
  assert.equal(isDue(r, new Date("2026-12-08T04:30:00Z")), false); // Tue
});

test("monthly day 31 falls back to last day of short months", () => {
  const r = { ...base, repeat: "monthly", monthDays: [31], times: ["10:00"] };
  assert.equal(occursOnDay(r, 2027, 2, 28), true);
  assert.equal(occursOnDay(r, 2027, 2, 27), false);
  assert.equal(occursOnDay(r, 2026, 12, 31), true);
});

test("specific dates", () => {
  const r = { ...base, repeat: "dates", dates: ["2026-12-24"], times: ["18:00"] };
  assert.equal(isDue(r, new Date("2026-12-24T15:00:00Z")), true);
  assert.equal(isDue(r, new Date("2026-12-25T15:00:00Z")), false);
});

test("inactive never fires", () => {
  const r = { ...base, active: false, repeat: "daily", times: ["08:00"] };
  assert.equal(isDue(r, new Date("2026-12-02T05:00:00Z")), false);
});

test("nextOccurrence", () => {
  const r = { ...base, repeat: "daily", times: ["20:00", "08:00"] };
  assert.deepEqual(nextOccurrence(r, new Date("2026-12-02T06:00:00Z")), { date: "2026-12-02", time: "20:00" });
  assert.deepEqual(nextOccurrence(r, new Date("2026-12-02T18:00:00Z")), { date: "2026-12-03", time: "08:00" });
  const m = { ...base, repeat: "monthly", monthDays: [15], times: ["09:00"] };
  assert.deepEqual(nextOccurrence(m, new Date("2026-12-20T06:00:00Z")), { date: "2027-01-15", time: "09:00" });
  const ended = { ...base, repeat: "daily", times: ["08:00"], endDate: "2026-12-01" };
  assert.equal(nextOccurrence(ended, new Date("2026-12-02T06:00:00Z")), null);
});

test("DST zone conversion", () => {
  assert.equal(zonedToUtc("2026-07-01", "09:00", "Europe/Berlin").toISOString(), "2026-07-01T07:00:00.000Z");
  assert.equal(zonedToUtc("2026-12-01", "09:00", "Europe/Berlin").toISOString(), "2026-12-01T08:00:00.000Z");
  const r = { ...base, tz: "America/New_York", repeat: "daily", times: ["09:00"] };
  assert.equal(isDue(r, new Date("2026-12-02T14:00:00Z")), true);
});

test("addMonths clamps", () => {
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2026-12-02", 12), "2027-12-02");
});

import { mergeDone, isDone, pruneDone, todaySlots, slotKey } from "../public/schedule.js";

test("done map merge: newest state wins", () => {
  const a = { [slotKey("r", "2026-12-02", "08:00")]: [1, 100] };
  const b = { [slotKey("r", "2026-12-02", "08:00")]: [0, 200], [slotKey("r", "2026-12-02", "13:00")]: [1, 50] };
  const m = mergeDone(a, b);
  assert.equal(isDone(m, "r", "2026-12-02", "08:00"), false);
  assert.equal(isDone(m, "r", "2026-12-02", "13:00"), true);
  assert.deepEqual(Object.keys(pruneDone({ ...m, "r|2026-10-01|08:00": [1, 1] }, "2026-12-02")).length, 2);
});

test("todaySlots marks done / overdue", () => {
  const r = { ...base, id: "r", repeat: "daily", times: ["13:00", "08:00", "20:00"] };
  const done = { [slotKey("r", "2026-12-02", "08:00")]: [1, 1] };
  // 13:45 Istanbul = 10:45Z
  const s = todaySlots(r, done, new Date("2026-12-02T10:45:00Z"));
  assert.deepEqual(s.map((x) => [x.time, x.done, x.past, x.overdue]), [
    ["08:00", true, true, false], ["13:00", false, true, true], ["20:00", false, false, false]]);
});

import { dueEventAlert, eventOnDay } from "../public/schedule.js";

test("note (no times) never fires", () => {
  const r = { ...base, repeat: "none", times: [] };
  assert.equal(isDue(r, new Date("2026-12-02T05:00:00Z")), false);
  assert.equal(nextOccurrence(r), null);
});

test("once: specific date only", () => {
  const r = { ...base, repeat: "dates", dates: ["2026-12-02"], times: ["15:42"] };
  assert.equal(isDue(r, new Date("2026-12-02T12:42:00Z")), true);
  assert.equal(isDue(r, new Date("2026-12-03T12:42:00Z")), false);
});

test("calendar event alerts: 1 day before and 2 hours before", () => {
  const ev = { kind: "event", id: "b", text: "Ali's birthday", date: "2026-12-15", time: null, alerts: [1440, 120], yearly: false, tz: IST };
  // all-day -> reference 09:00 Istanbul (06:00Z)
  assert.deepEqual(dueEventAlert(ev, new Date("2026-12-14T06:00:00Z")), { minutesBefore: 1440, date: "2026-12-15" });
  assert.deepEqual(dueEventAlert(ev, new Date("2026-12-15T04:00:00Z")), { minutesBefore: 120, date: "2026-12-15" });
  assert.equal(dueEventAlert(ev, new Date("2026-12-15T06:00:00Z")), null); // "on the day" not chosen
  assert.equal(isDue(ev, new Date("2026-12-14T06:00:00Z")), false);      // never via the normal path
});

test("yearly event: next year, timed, week before crossing the year", () => {
  const ev = { kind: "event", id: "n", text: "New year party", date: "2026-01-03", time: "20:00", alerts: [10080, 0], yearly: true, tz: IST };
  assert.equal(eventOnDay(ev, 2027, 1, 3), true);
  assert.equal(eventOnDay(ev, 2025, 1, 3), false);
  // 1 week before 3 Jan 2027 20:00 -> 27 Dec 2026 20:00 Istanbul = 17:00Z
  assert.deepEqual(dueEventAlert(ev, new Date("2026-12-27T17:00:00Z")), { minutesBefore: 10080, date: "2027-01-03" });
  assert.deepEqual(dueEventAlert(ev, new Date("2027-01-03T17:00:00Z")), { minutesBefore: 0, date: "2027-01-03" });
});

import { mergeReminders, mergeTombstones, isFinished, EVENT_DAY } from "../public/schedule.js";

test("merge: newest edit wins per reminder, other device's new items kept", () => {
  const server = [{ id: "a", text: "old", updatedAt: 1 }, { id: "c", text: "from tablet", updatedAt: 5 }];
  const client = [{ id: "a", text: "new", updatedAt: 2 }, { id: "b", text: "phone only", updatedAt: 3 }];
  const m = mergeReminders(server, client, {});
  assert.deepEqual(m.map((r) => `${r.id}:${r.text}`), ["c:from tablet", "a:new", "b:phone only"]);
  // a stale phone copy does not overwrite a newer server edit
  assert.equal(mergeReminders([{ id: "a", text: "newer", updatedAt: 9 }], [{ id: "a", text: "stale", updatedAt: 2 }], {})[0].text, "newer");
});

test("merge: tombstones remove deleted reminders unless edited again later", () => {
  const list = [{ id: "a", updatedAt: 5 }, { id: "b", updatedAt: 20 }];
  const m = mergeReminders(list, [], { a: 10, b: 10 });
  assert.deepEqual(m.map((r) => r.id), ["b"]);
  const t = mergeTombstones({ a: 10 }, { a: 12, old: 1 }, 40, 30);
  assert.deepEqual(t, { a: 12 });
});

test("finished items", () => {
  const today = "2026-12-25";
  assert.equal(isFinished({ kind: "event", date: "2026-12-24", yearly: false }, today), true);
  assert.equal(isFinished({ kind: "event", date: "2026-12-24", yearly: true }, today), false);
  assert.equal(isFinished({ kind: "event", date: "2026-12-25" }, today), false);
  assert.equal(isFinished({ repeat: "dates", dates: ["2026-12-20"] }, today), true);
  assert.equal(isFinished({ repeat: "dates", dates: ["2026-12-20", "2026-12-30"] }, today), false);
  assert.equal(isFinished({ repeat: "daily", endDate: "2026-12-24" }, today), true);
  assert.equal(isFinished({ repeat: "daily", endDate: null }, today), false);
  assert.equal(isFinished({ repeat: "none" }, today), false);
});

test("completed event skips its alerts", () => {
  const ev = { kind: "event", id: "e", text: "x", date: "2026-12-15", time: "10:00", alerts: [0], yearly: false, tz: IST };
  const at = new Date("2026-12-15T07:00:00Z");
  assert.ok(dueEventAlert(ev, at));
  assert.equal(dueEventAlert(ev, at, { [`e|2026-12-15|${EVENT_DAY}`]: [1, 1] }), null);
});
