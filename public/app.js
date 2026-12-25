import { nextOccurrence, isDue, localParts, addDays, addMonths, todaySlots, mergeDone, pruneDone, slotKey, isDone, FOLLOW_UP_MINUTES, isEvent, dueEventAlert, alertPhrase, isFinished, mergeReminders, mergeTombstones, EVENT_DAY, occursOnDay } from "./schedule.js";
import { typeText, setTab, flyToStack, bump, layoutStack, springCheck, setSpringCheck } from "./fx.js";
import { createWheel } from "./wheel.js";
import { parseSpoken } from "./voice.js";
import { mountHoloMosaic } from "./holo-mosaic.js";
import { initCalendar } from "./calendar.js";
import { initPromptBar } from "./promptbar.js";
import { mountLineSpiral } from "./line-spiral.js";
import { mountElectricBorder } from "./electric-border.js";

let spark = null; // Electric Border around the prompt bar

// ---------- folders (React Bits "Folder") ----------
// Every reminder lands in exactly one folder: Forever = repeating with no end date;
// Daily / Weekly / Monthly = repeating until a date; Once; Notes.
const FOLDERS = [
  { key: "forever", label: "Forever", color: "#7c5cff" },
  { key: "daily", label: "Daily", color: "#ff5e87" },
  { key: "weekly", label: "Weekly", color: "#22b8a0" },
  { key: "monthly", label: "Monthly", color: "#f0a030" },
  { key: "once", label: "Once", color: "#3d8bff" },
  { key: "notes", label: "Notes", color: "#8a86a3" },
];
const folderOf = (r) => r.repeat === "none" ? "notes" : r.repeat === "dates" ? "once" : !r.endDate ? "forever" : r.repeat;
let openFolder = null;
const folderMounts = new Map();
let folderLib = null;
import("./vendor/folder.js").then((m) => { folderLib = m; render({ animated: false }); }).catch((e) => console.warn("folders unavailable", e));

function renderFolders(shown) {
  const box = $("#folders");
  if (!folderLib) return;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const present = FOLDERS.filter((f) => shown.some((r) => folderOf(r) === f.key));
  if (openFolder && !present.some((f) => f.key === openFolder)) openFolder = null;
  // remove folders that became empty
  for (const [key, m] of folderMounts) {
    if (!present.some((f) => f.key === key)) { m.handle.unmount(); m.cell.remove(); folderMounts.delete(key); }
  }
  for (const f of present) {
    const items = shown.filter((r) => folderOf(r) === f.key);
    const props = {
      label: `${f.label} · ${items.length}`,
      color: f.color,
      theme: dark ? "dark" : "light",
      size: 0.62,
      items: items.slice(0, 6).map((r) => ({ title: r.text, description: r.times?.length ? r.times.join(" · ") : f.label })),
      open: openFolder === f.key,
      onOpenChange: (o) => { openFolder = o ? f.key : (openFolder === f.key ? null : openFolder); render({ animated: true }); },
      onItemClick: (_item, index) => focusCard(items[index]?.id),
      draggable: false,
      zoomOnClick: false,
      // The cards for the open folder live outside it; a tap on them (ticking a time,
      // the day check) must not close the folder. It closes only from the folder itself.
      closeOnOutsideClick: false,
      tabPosition: "left",
    };
    let m = folderMounts.get(f.key);
    if (!m) {
      const cell = el("div", { class: "folder-cell", "data-key": f.key });
      m = { cell, handle: folderLib.mountFolder(cell, props) };
      folderMounts.set(f.key, m);
    } else m.handle.update(props);
    m.cell.toggleAttribute("data-open", openFolder === f.key);
    box.append(m.cell); // keeps FOLDERS order
  }
  box.hidden = !present.length;
  // Closed folders = a quiet summary: no text and no cards until a folder is opened.
  const name = FOLDERS.find((f) => f.key === openFolder)?.label;
  $("#folderHint").textContent = openFolder ? `${name} · tap the folder again to close` : "";
}

function focusCard(id) {
  if (!id) return;
  setStackOpen(true);
  setTimeout(() => {
    const card = document.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (card) bump(card);
  }, 350);
}

let spiral = null;

let pb = null;
import { animate } from "./vendor/motion.js";

let calendar = null;
let screen = "home";

const HEADLINE = "What do you want to remember today?";
const HEADLINE_AGAIN = "Anything else to remember?";
let stackOpen = false;

// ---------- state ----------
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let deviceId = LS.get("rm.deviceId", null) || (() => {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[b % 64]).join("");
  LS.set("rm.deviceId", id);
  return id;
})();

let reminders = LS.get("rm.reminders", []);
let done = LS.get("rm.done", {});
let tombstones = LS.get("rm.deleted", {}); // { id: deletedAtMs } — deletions that must sync
// Every reminder carries updatedAt so the server can merge copies (newest edit wins).
if (reminders.some((r) => !r.updatedAt)) {
  reminders = reminders.map((r) => (r.updatedAt ? r : { ...r, updatedAt: r.createdAt || 1 }));
  LS.set("rm.reminders", reminders);
}
const touch = (r) => { r.updatedAt = Date.now(); return r; };
function persist() { LS.set("rm.reminders", reminders); sync(); }
function forget(ids) {
  const now = Date.now();
  for (const id of ids) tombstones[id] = now;
  tombstones = mergeTombstones(tombstones, {});
  LS.set("rm.deleted", tombstones);
  reminders = reminders.filter((r) => !ids.includes(r.id));
}
// One-off reminders and calendar events whose day has passed, and repeats past their end
// date, leave the app (synced as deletions).
let cleanedFor = null;
function cleanupFinished() {
  const t = today();
  if (cleanedFor === t) return false;
  cleanedFor = t;
  const gone = reminders.filter((r) => isFinished(r, t)).map((r) => r.id);
  if (!gone.length) return false;
  forget(gone);
  persist();
  return true;
}
let server = { ok: false, vapidPublicKey: null };
let swReg = null;

const today = () => localParts(new Date(), TZ).date;

// Nothing is preselected: the user picks every part explicitly.
// date / dateTouched: the day picked in the add sheet (today until the user picks one).
// Nagging is on by default (every 10 min until ticked); it can be turned off per reminder.
const DEFAULT_NAG = 10;
const EMPTY_DRAFT = () => ({ times: [], repeat: null, weekdays: [], monthDays: [], duration: null, date: today(), dateTouched: false, nag: DEFAULT_NAG });
const draft = EMPTY_DRAFT();
// Reminders made before "Nag" existed have no nag field: give them the default.
if (reminders.some((r) => r.nag === undefined && r.times?.length && r.kind !== "event")) {
  reminders = reminders.map((r) => (r.nag === undefined && r.times?.length && r.kind !== "event" ? { ...r, nag: DEFAULT_NAG } : r));
  LS.set("rm.reminders", reminders);
}

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
};
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (s) => { const [y, m, d] = s.split("-").map(Number); return `${d} ${MON[m - 1]}${y !== new Date().getFullYear() ? " " + y : ""}`; };
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function toast(msg, ms = 2600, action = null) {
  const t = $("#toast"), b = $("#toastAction");
  $("#toastText").textContent = msg;
  b.hidden = !action;
  if (action) { b.textContent = action.label; b.onclick = () => { t.hidden = true; action.run(); }; }
  t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), action ? Math.max(ms, 6000) : ms);
}

function save() { LS.set("rm.reminders", reminders); render(); sync(); }

function endDateFor(duration, start) {
  if (duration === "month") return addDays(addMonths(start, 1), -1);
  if (duration === "year") return addDays(addMonths(start, 12), -1);
  return null;
}

// ---------- composer ----------
const DURATION_TEXT = { month: "for 1 month", year: "for 1 year", forever: "forever" };
const DOW_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dowOf = (date) => { const [y, m, d] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const dayLabel = (date) => {
  const r = relDay(date);
  if (r === "today") return "Today";
  if (r === "tomorrow") return "Tomorrow";
  const [, m, d] = date.split("-").map(Number);
  return `${DOW_FULL[dowOf(date)].slice(0, 3)}, ${d} ${MON[m - 1]}`;
};

// Only the text is required. Without a time it is a note; with a time but no repeat it fires
// once on the chosen day; with a repeat it starts on the chosen day and runs for the duration
// (forever if none is chosen).
function missing() {
  if (!$("#text").value.trim()) return "Type what to remember";
  if (draft.repeat && !draft.times.length) return "Add a time";
  if (draft.repeat === "weekly" && !draft.weekdays.length) return "Pick the days";
  if (draft.repeat === "monthly" && !draft.monthDays.length) return "Pick the days";
  if (!draft.repeat && draft.times.length && draft.dateTouched && draft.date === today()) {
    const now = localParts(new Date(), TZ).time;
    if (draft.times.every((t) => t <= now)) return "That time has already passed today";
  }
  return null;
}

// Day a one-off fires: the chosen day; if no day was chosen, today when a time is still
// ahead, otherwise tomorrow.
function onceDay(times) {
  if (draft.dateTouched) return draft.date;
  const now = localParts(new Date(), TZ);
  return times.some((t) => t > now.time) ? now.date : addDays(now.date, 1);
}

function repeatText() {
  if (draft.repeat === "daily") return "Every day";
  if (draft.repeat === "weekly") return draft.weekdays.length ? [1, 2, 3, 4, 5, 6, 0].filter((d) => draft.weekdays.includes(d)).map((d) => DOW[d].slice(0, 2)).join(" ") : "Weekly";
  if (draft.repeat === "monthly") return draft.monthDays.length ? "Days " + [...draft.monthDays].sort((a, b) => a - b).join(", ") : "Monthly";
  return null;
}

function summaryText() {
  const need = missing();
  if (need) return { need, text: $("#text").value.trim() ? `Next: ${need.toLowerCase()}` : "" };
  const dr = draftReminder();
  const nag = draft.nag ? ` · nags every ${draft.nag} min` : "";
  if (dr.repeat === "none") return { text: "Saved as a note · add a time to get notified" };
  if (dr.repeat === "dates") return { text: `${dayLabel(dr.dates[0])} at ${dr.times.join(", ")}${nag}` };
  const from = draft.date !== today() ? ` · from ${dayLabel(draft.date)}` : "";
  return { text: `${describe({ ...dr, endDate: null }).replace(/ · forever$/, "")} ${DURATION_TEXT[draft.duration || "forever"]}${from}${nag}` };
}

function renderComposer() {
  const setPick = (id, text, fallback) => {
    const b = $(id);
    b.querySelector("span").textContent = text || fallback;
    b.toggleAttribute("data-set", !!text);
  };
  const times = [...draft.times].sort();
  setPick("#pickDay", draft.dateTouched || draft.date !== today() ? dayLabel(draft.date) : null, "Today");
  setPick("#pickTime", times.length > 1 ? `${times[0]} +${times.length - 1}` : times[0] || null, "Time");
  setPick("#pickRepeat", repeatText(), "Repeat");
  const { need, text } = summaryText();
  pb?.setReady(!need);
  $("#submitBtn").setAttribute("aria-label", need || "Remind me");
  $("#summary").textContent = text;
  $("#summary").classList.toggle("ready", !need);
  if ($("#addSheet")?.open) renderSheet();
}

function draftReminder() {
  const times = [...draft.times].sort();
  const base = { text: $("#text").value.trim(), times, weekdays: [], monthDays: [], dates: [], startDate: draft.date, endDate: null, tz: TZ };
  if (!times.length) return { ...base, startDate: today(), repeat: "none" };                 // note
  if (!draft.repeat) { const d = onceDay(times); return { ...base, startDate: d, nag: draft.nag, repeat: "dates", dates: [d] }; } // once
  return {
    ...base,
    nag: draft.nag,
    repeat: draft.repeat,
    weekdays: [...draft.weekdays].sort(),
    monthDays: [...draft.monthDays].sort((a, b) => a - b),
    endDate: endDateFor(draft.duration || "forever", draft.date),
  };
}

// ---------- add-reminder sheet (after the user's Üçdefter screens) ----------
let wheel = null;
let editVal = null;            // the time the wheel is editing
let weekStart = null;          // Monday of the week strip
let monthView = null;          // "YYYY-MM" while the month grid is open
const mondayOf = (date) => addDays(date, -((dowOf(date) + 6) % 7));
const nextHour = () => { const lp = localParts(new Date(Date.now() + 3600000), TZ); return `${lp.time.slice(0, 2)}:00`; };

function openSheet(section = null) {
  const sheet = $("#addSheet");
  $("#asText").value = $("#text").value;
  weekStart = mondayOf(draft.date);
  monthView = null;
  renderSheet();
  if (!sheet.open) sheet.showModal();
  expand(section);
  if (!section && !$("#asText").value.trim()) setTimeout(() => $("#asText").focus(), 250);
}
function closeSheet() { $("#addSheet").close(); }

// one section open at a time (like an accordion)
function expand(section) {
  for (const [key, panel] of [["day", "#asDayPanel"], ["time", "#asTimePanel"]]) {
    const on = key === section;
    $(panel).hidden = !on;
    document.querySelector(`.as-row[data-x="${key}"]`).setAttribute("aria-expanded", String(on));
  }
  if (section === "time") {
    editVal = editVal && draft.times.includes(editVal) ? editVal : [...draft.times].sort()[0] || null;
    requestAnimationFrame(() => { wheel.set(editVal || nextHour()); wheel.repaint(); });
  }
  if (section === "repeat") $("#asRepeatOn").closest(".as-card").scrollIntoView({ block: "center", behavior: "smooth" });
}

function renderSheet() {
  const t = today();
  // pills
  $("#asDayPill").textContent = dayLabel(draft.date);
  const times = [...draft.times].sort();
  $("#asTimePill").textContent = times.length ? times.join(", ") : "No time";
  $("#asTimePill").classList.toggle("empty", !times.length);

  // week strip
  const week = $("#asWeek");
  week.replaceChildren();
  for (let k = 0; k < 7; k++) {
    const d = addDays(weekStart, k);
    const [, , dd] = d.split("-").map(Number);
    const past = d < t;
    week.append(el("button", {
      type: "button", class: `as-day${d === draft.date ? " on" : ""}${d === t ? " today" : ""}${past ? " past" : ""}${k === 0 ? " mon" : ""}`,
      disabled: past, "aria-pressed": String(d === draft.date), "aria-label": dayLabel(d),
      onclick: () => pickDay(d),
    }, el("span", { class: "as-dow" }, DOW[dowOf(d)].slice(0, 3)), el("span", { class: "as-dnum" }, String(dd))));
  }
  const end = addDays(weekStart, 6);
  const [, sm, sd] = weekStart.split("-").map(Number), [, em, ed] = end.split("-").map(Number);
  $("#asRangeText").textContent = monthView ? monthTitle(monthView) : sm === em ? `${sd}–${ed} ${MON[sm - 1]}` : `${sd} ${MON[sm - 1]} – ${ed} ${MON[em - 1]}`;
  $("#asPrevWeek").disabled = !monthView && weekStart <= mondayOf(t);
  $("#asRange").setAttribute("aria-expanded", String(!!monthView));
  $("#asMonth").hidden = !monthView;
  week.hidden = !!monthView;
  if (monthView) renderMonth();

  // times
  const box = $("#asTimes");
  box.replaceChildren();
  for (const v of times) {
    box.append(el("span", { class: `chip${v === editVal ? " editing" : ""}` },
      el("button", { type: "button", class: "chip-pick", onclick: () => { editVal = v; wheel.set(v); renderSheet(); } }, v),
      el("button", { type: "button", "aria-label": `Remove ${v}`, onclick: () => { draft.times = draft.times.filter((x) => x !== v); if (editVal === v) editVal = null; renderComposer(); renderSheet(); } }, "×")));
  }
  box.hidden = times.length < 2;
  // what else is on that day (like Üçdefter's "busy hours")
  const [y, m, d] = draft.date.split("-").map(Number);
  const busy = reminders.filter((r) => r.active !== false && occursOnDay(r, y, m, d))
    .flatMap((r) => (r.kind === "event" ? [[r.time || "All day", r.text]] : (r.times || []).map((tm) => [tm, r.text])))
    .sort((a, b) => a[0].localeCompare(b[0]));
  $("#asBusy").replaceChildren(
    el("p", { class: "as-busy-title" }, `${relDay(draft.date) === "today" ? "Today" : dayLabel(draft.date)}: already planned`),
    ...(busy.length ? busy.slice(0, 5).map(([tm, txt]) => el("p", { class: "as-busy-row" }, el("b", {}, tm), " ", txt)) : [el("p", { class: "as-busy-row muted" }, "Nothing yet")]));

  // repeat
  $("#asRepeatOn").checked = !!draft.repeat;
  $("#asRepeatPanel").hidden = !draft.repeat;
  const shown = (ul) => !ul.closest("[hidden]");
  setTab($("#asRepeat"), draft.repeat, { animated: shown($("#asRepeat")) });
  $("#asWeekdays").hidden = draft.repeat !== "weekly";
  $("#asMonthDays").hidden = draft.repeat !== "monthly";
  for (const b of $("#asWeekdays").children) b.classList.toggle("on", draft.weekdays.includes(+b.dataset.v));
  for (const b of $("#asMonthDays").children) b.classList.toggle("on", draft.monthDays.includes(+b.dataset.v));
  setTab($("#asDuration"), draft.duration || "forever", { animated: shown($("#asDuration")) });
  const lc = (x) => (x === "Today" || x === "Tomorrow" ? x.toLowerCase() : x);
  const every = draft.repeat === "daily" ? "every day"
    : draft.repeat === "weekly" ? `every ${[1, 2, 3, 4, 5, 6, 0].filter((d) => draft.weekdays.includes(d)).map((d) => DOW[d]).join(", ") || "week"}`
    : draft.repeat === "monthly" ? `every month on the ${[...draft.monthDays].sort((a, b) => a - b).map((d) => d + ordinal(d)).join(", ") || "…"}` : "";
  $("#asRepeatHint").textContent = !draft.repeat ? (times.length ? `Added once, ${lc(dayLabel(onceDay(times)))}.` : "Added once.")
    : `Repeats ${every}, ${DURATION_TEXT[draft.duration || "forever"]}, starting ${lc(dayLabel(draft.date))}.`;
  setTab($("#asNag"), String(draft.nag), { animated: true });

  // footer
  const { need, text } = summaryText();
  $("#asSubmit").textContent = need && need !== "Type what to remember" ? need : "Add reminder";
  $("#asSubmit").classList.toggle("blocked", !!need);
  $("#asSummary").textContent = need ? "" : text;
}

const monthTitle = (ym) => { const [y, m] = ym.split("-").map(Number); return `${MON[m - 1]} ${y}`; };
function renderMonth() {
  const [y, m] = monthView.split("-").map(Number);
  const box = $("#asMonth");
  box.replaceChildren();
  const head = el("div", { class: "as-month-head" },
    el("button", { type: "button", class: "as-arrow", "aria-label": "Previous month", disabled: monthView <= today().slice(0, 7), onclick: () => shiftMonth(-1) }, "‹"),
    el("b", {}, monthTitle(monthView)),
    el("button", { type: "button", class: "as-arrow", "aria-label": "Next month", onclick: () => shiftMonth(1) }, "›"));
  const grid = el("div", { class: "as-month-grid" }, ...["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((w) => el("span", { class: "as-mw" }, w)));
  const first = `${monthView}-01`;
  for (let k = 0; k < (dowOf(first) + 6) % 7; k++) grid.append(el("span"));
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let d = 1; d <= n; d++) {
    const date = `${monthView}-${String(d).padStart(2, "0")}`;
    grid.append(el("button", { type: "button", class: `as-md${date === draft.date ? " on" : ""}${date === today() ? " today" : ""}`, disabled: date < today(), onclick: () => { pickDay(date); monthView = null; weekStart = mondayOf(date); renderSheet(); } }, String(d)));
  }
  box.append(head, grid);
}
function shiftMonth(delta) {
  const [y, m] = monthView.split("-").map(Number);
  const t = y * 12 + (m - 1) + delta;
  monthView = `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
  renderSheet();
}

function pickDay(date) {
  draft.date = date;
  draft.dateTouched = true;
  // a weekly / monthly repeat with no days picked yet follows the chosen day
  if (draft.repeat === "weekly" && !draft.weekdays.length) draft.weekdays = [dowOf(date)];
  if (draft.repeat === "monthly" && !draft.monthDays.length) draft.monthDays = [Number(date.slice(8))];
  renderComposer();
  renderSheet();
}

function setWheelTime(v) {
  if (editVal && draft.times.includes(editVal)) draft.times = draft.times.map((x) => (x === editVal ? v : x));
  else draft.times = [...draft.times, v];
  draft.times = [...new Set(draft.times)];
  editVal = v;
  renderComposer();
  renderSheet();
}

// quick picks: a one-off at that moment, no repeat
function quickPick(q) {
  const now = new Date();
  let date, time;
  if (q === "tonight") {
    const lp = localParts(now, TZ);
    date = lp.time < "20:00" ? lp.date : addDays(lp.date, 1); time = "20:00";
  } else if (q === "tomorrow") {
    date = addDays(today(), 1); time = "09:00";
  } else {
    const at = localParts(new Date(now.getTime() + Number(q) * 60000), TZ);
    date = at.date; time = at.time;
  }
  Object.assign(draft, { date, dateTouched: true, times: [time], repeat: null, weekdays: [], monthDays: [], duration: null });
  editVal = time;
  weekStart = mondayOf(date);
  renderComposer();
  renderSheet();
  expand(null);
  toast(`${dayLabel(date)} at ${time}`);
}

function buildSheet() {
  wheel = createWheel($("#asWheel"), { onChange: setWheelTime });
  for (const i of [1, 2, 3, 4, 5, 6, 0]) {
    $("#asWeekdays").append(el("button", { type: "button", "data-v": i, onclick: () => toggleIn(draft.weekdays, i) }, DOW[i].slice(0, 2)));
  }
  for (let d = 1; d <= 31; d++) {
    $("#asMonthDays").append(el("button", { type: "button", "data-v": d, onclick: () => toggleIn(draft.monthDays, d) }, String(d)));
  }
  function toggleIn(arr, v) { const i = arr.indexOf(v); i >= 0 ? arr.splice(i, 1) : arr.push(v); renderComposer(); renderSheet(); }

  $("#asText").addEventListener("input", () => { $("#text").value = $("#asText").value; pb?.grow(); renderComposer(); });
  document.querySelectorAll(".as-row[data-x]").forEach((row) => row.addEventListener("click", () => {
    expand(row.getAttribute("aria-expanded") === "true" ? null : row.dataset.x);
  }));
  $("#asPrevWeek").onclick = () => { if (monthView) shiftMonth(-1); else { weekStart = addDays(weekStart, -7); renderSheet(); } };
  $("#asNextWeek").onclick = () => { if (monthView) shiftMonth(1); else { weekStart = addDays(weekStart, 7); renderSheet(); } };
  $("#asRange").onclick = () => { monthView = monthView ? null : draft.date.slice(0, 7); renderSheet(); };
  $("#asAddTime").onclick = () => {
    const last = [...draft.times].sort().pop() || nextHour();
    let h = (Number(last.slice(0, 2)) + 1) % 24;
    let v = `${String(h).padStart(2, "0")}:${last.slice(3)}`;
    while (draft.times.includes(v)) { h = (h + 1) % 24; v = `${String(h).padStart(2, "0")}:${last.slice(3)}`; }
    editVal = null;
    setWheelTime(v);
    wheel.set(v);
  };
  $("#asNoTime").onclick = () => { draft.times = []; editVal = null; renderComposer(); renderSheet(); };
  $("#asQuick").onclick = (e) => { const q = e.target.closest("button")?.dataset.q; if (q) quickPick(q); };
  $("#asRepeatOn").onchange = (e) => {
    draft.repeat = e.target.checked ? draft.repeat || "daily" : null;
    if (draft.repeat && !draft.times.length) { expand("time"); }
    renderComposer(); renderSheet();
  };
  $("#asRepeat").onclick = (e) => {
    const v = e.target.closest("button")?.dataset.v; if (!v) return;
    draft.repeat = v;
    if (v === "weekly" && !draft.weekdays.length) draft.weekdays = [dowOf(draft.date)];
    if (v === "monthly" && !draft.monthDays.length) draft.monthDays = [Number(draft.date.slice(8))];
    renderComposer(); renderSheet();
  };
  $("#asDuration").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { draft.duration = v; renderComposer(); renderSheet(); } };
  $("#asNag").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v != null) { draft.nag = Number(v); renderComposer(); renderSheet(); } };
  $("#asCancel").onclick = closeSheet;
  $("#addSheet").addEventListener("click", (e) => { if (e.target === $("#addSheet")) closeSheet(); });
  $("#asForm").onsubmit = (e) => {
    e.preventDefault();
    const need = missing();
    if (need) {
      if (need === "Type what to remember") $("#asText").focus();
      else if (need === "Add a time" || need.startsWith("That time")) expand("time");
      else expand("repeat");
      animate($("#asSubmit"), { x: [0, -8, 8, -5, 5, 0] }, { duration: 0.35 });
      return;
    }
    closeSheet();
    submitReminder();
  };
}

function buildComposer() {
  pb = initPromptBar({ onOpen: openSheet });
  // Electric Border (React Bits) around the prompt bar; brighter once the reminder is ready.
  try {
    const light = !matchMedia("(prefers-color-scheme: dark)").matches;
    spark = mountElectricBorder($("#pbField"), {
      color: "#b39dff", glowColor: "#ff5e87", borderRadius: 24, intensity: 0.6, chaos: 0.45, speed: 0.8,
      thickness: 1.4, theme: light ? "light" : "dark",
    });
    // The border runs until the prompt bar is first touched, then switches off (fades out and
    // its render loop stops) until the app is opened again.
    if (spark) {
      const off = () => spark.set({ active: false });
      $("#form").addEventListener("pointerdown", off, { once: false });
      $("#form").addEventListener("focusin", off);
      let hiddenAt = 0;
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") hiddenAt = Date.now();
        else if (hiddenAt) spark.set({ active: true }); // back from the background = opened again
      });
    }
  } catch (e) { console.warn("electric border unavailable", e); }
  buildSheet();
  $("#text").addEventListener("input", renderComposer);
  // voice
  $("#micBtn").addEventListener("click", openVoice);
  $("#vsCancel").onclick = closeVoice;
  $("#voiceSheet").addEventListener("click", (e) => { if (e.target === $("#voiceSheet")) closeVoice(); });
  $("#vsMic").onclick = () => (listening ? stopListening() : startListening());
  $("#vsLang").onclick = () => {
    voiceLang = voiceLang === "tr-TR" ? "en-US" : "tr-TR";
    LS.set("rm.voiceLang", voiceLang);
    paintVoice();
    if (listening) { stopListening(); startListening(); }
  };
  $("#vsText").addEventListener("input", paintVoice);
  $("#vsSave").onclick = () => createFromVoice($("#vsText").value);
  $("#form").onsubmit = onSubmit;
}

function onSubmit(e) {
  e.preventDefault();
  const need = missing();
  if (need) {
    renderComposer();
    if (need === "Type what to remember") $("#text").focus();
    else openSheet(need === "Add a time" || need.startsWith("That time") ? "time" : "repeat");
    return;
  }
  submitReminder();
}

function submitReminder({ onSaved } = {}) {
  pb?.goo();
  pb?.endCompose();
  const rem = touch({ ...draftReminder(), id: newId(), active: true, createdAt: Date.now() });
  reminders.unshift(rem);
  persist();
  $("#text").blur();
  const flight = flyToStack($("#submitBtn"), $("#stackBtn"), rem.text);
  $("#text").value = "";
  Object.assign(draft, EMPTY_DRAFT());
  editVal = null;
  renderComposer();
  pb?.grow();
  const n = nextOccurrence(rem);
  flight.then(() => {
    render({ enter: rem.id });
    const cell = document.querySelector(`.folder-cell[data-key="${folderOf(rem)}"]`);
    if (cell) bump(cell); // show which folder it went into
    if (onSaved) onSaved(rem); // the caller shows its own message (e.g. voice: with Undo)
    else toast(n ? `Saved ✓  Next: ${relDay(n.date)} at ${n.time}` : "Saved ✓");
    typeText($("#typed"), HEADLINE_AGAIN);
    if (window.Notification?.permission === "default") maybeAskPermission();
  });
  return rem;
}

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- list ----------
function relDay(date) {
  const t = today();
  if (date === t) return "today";
  if (date === addDays(t, 1)) return "tomorrow";
  return fmtDate(date);
}

function describe(r) {
  const times = r.times.join(", ");
  let when;
  switch (r.repeat) {
    case "daily": when = "Every day"; break;
    case "weekly": {
      const w = [...r.weekdays].sort();
      when = w.join() === "1,2,3,4,5" ? "Weekdays" : w.join() === "0,6" ? "Weekends" : w.length === 7 ? "Every day"
        : [1, 2, 3, 4, 5, 6, 0].filter((d) => w.includes(d)).map((d) => DOW[d]).join(", ");
      break;
    }
    case "monthly": when = `Every month on the ${r.monthDays.map((d) => d + ordinal(d)).join(", ")}`; break;
    case "dates": when = r.dates.length === 1 ? `Once, ${relDay(r.dates[0])}` : r.dates.map(fmtDate).join(", "); break;
    case "none": return "Note · no reminder time";
  }
  const until = r.repeat === "dates" ? "" : r.endDate ? ` · until ${fmtDate(r.endDate)}` : " · forever";
  return `${when} at ${times}${until}`;
}
const ordinal = (n) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");

const ICON_DEL = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg>';

const homeCount = () => reminders.filter((r) => !isEvent(r)).length;

function render({ enter = null, animated = true } = {}) {
  const list = $("#list");
  list.replaceChildren();
  // Calendar events live on the calendar screen only.
  const all = reminders.filter((r) => !isEvent(r));
  renderFolders(all);
  // Cards only show for the open folder (all folders start closed). If the folder
  // component could not load, fall back to showing every card.
  const shown = !folderLib ? all : openFolder ? all.filter((r) => folderOf(r) === openFolder) : [];
  $("#empty").hidden = all.length > 0;
  $("#count").textContent = all.length ? String(all.length) : "";
  $("#badge").hidden = !all.length;
  $("#badge").textContent = String(all.length);
  $("#collapseBtn").hidden = !stackOpen || shown.length < 2;
  let enterEl = null;
  for (const r of shown) {
    const isNote = r.repeat === "none";
    const n = nextOccurrence(r);
    const delBtn = el("button", { class: "del", "aria-label": "Delete", onclick: (e) => { e.stopPropagation(); remove(r); } });
    delBtn.innerHTML = ICON_DEL;
    const slots = todaySlots(r, done);
    const doneCount = slots.filter((x) => x.done).length;
    const complete = slots.length > 0 && doneCount === slots.length;
    let status;
    if (complete) status = el("div", { class: "item-next complete" }, "Day complete ✓");
    else if (slots.length) status = el("div", { class: "item-next" }, `${doneCount} of ${slots.length} done today`);
    else if (isNote) status = el("div", { class: "item-next" }, r.checked ? "Done ✓" : "Note");
    else status = el("div", { class: "item-next" }, n ? `Next: ${relDay(n.date)}, ${n.time}` : "Finished");
    const slotRow = slots.length ? el("div", { class: "slots" }, slots.map((x) =>
      el("button", {
        type: "button",
        class: `slot${x.done ? " done" : ""}${x.overdue ? " overdue" : ""}${!x.past && !x.done ? " upcoming" : ""}`,
        "aria-pressed": x.done ? "true" : "false",
        "aria-label": `${x.time} ${x.done ? "done" : "not done"}`,
        onclick: (e) => { e.stopPropagation(); toggleSlot(r, x.date, x.time); },
      }, el("span", { class: "tick", "aria-hidden": "true" }), x.time))) : null;
    // Whole-day check (React Bits "Spring Check"): ticks every time slot of today at once.
    // Notes have no times: their check simply marks the note done.
    const check = springCheck({
      label: r.text,
      checked: isNote ? !!r.checked : complete,
      disabled: !isNote && !slots.length,
      onToggle: (on) => (isNote ? toggleNote(r, on, check) : toggleDay(r, on, check)),
    });
    check.classList.add("item-text");
    check.setAttribute("aria-label", `${r.text}: ${isNote ? "mark note done" : slots.length ? "mark all of today done" : "not scheduled today"}`);
    const card = el("article", { class: `card item${n || slots.length || isNote ? "" : " off"}${complete || (isNote && r.checked) ? " complete" : ""}${isNote ? " note" : ""}`, role: "listitem", "data-id": r.id },
      el("div", { class: "item-main" },
        check,
        el("div", { class: "item-meta" }, describe(r)),
        isNote ? null : nagPill(r),
        slotRow,
        status),
      delBtn);
    if (r.id === enter) enterEl = card;
    list.append(card);
  }
  layoutStack(list, stackOpen || shown.length < 2, { animated, enter: enterEl });
  if (screen === "cal") calendar?.refresh();
}

// Two screens (Reminders / Calendar) switched by the bottom tab bar.
async function showScreen(name) {
  if (name === screen) return;
  const dir = name === "cal" ? 1 : -1;
  const from = $(screen === "home" ? "#screenHome" : "#screenCal");
  const to = $(name === "home" ? "#screenHome" : "#screenCal");
  screen = name;
  pb?.close();
  document.body.classList.toggle("on-cal", name === "cal");
  setTab($("#screenTabs"), name);
  if (name === "cal") {
    calendar.goToday();
    // Line Spiral (React Bits) as a translucent layer behind the calendar; started on first visit.
    if (!spiral) {
      try {
        const dark = matchMedia("(prefers-color-scheme: dark)");
        spiral = mountLineSpiral($("#calBg"), {
          colors: ["#7c5cff", "#ff5e87", "#6fd6f7", "#b39dff"], speed: 0.6, lines: 6, glow: 0.7, lightMode: !dark.matches,
          dpr: 1, // soft, translucent background: 1x is enough and ~9x fewer pixels on a 3x phone
        });
        dark.addEventListener?.("change", (e) => spiral?.set({ lightMode: !e.matches }));
      } catch (e) { console.warn("line spiral unavailable", e); }
    }
    // Performance: the spiral turns for a few seconds each time the calendar opens, then freezes.
    if (spiral) {
      clearTimeout(showScreen.spiralTimer);
      spiral.set({ paused: false });
      showScreen.spiralTimer = setTimeout(() => spiral.set({ paused: true }), 8000);
    }
  }
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!still) await animate(from, { opacity: 0, x: -24 * dir }, { duration: 0.18, ease: [0.4, 0, 1, 1] });
  from.hidden = true;
  to.hidden = false;
  scrollTo({ top: 0 });
  if (name === "home") layoutStack($("#list"), stackOpen || homeCount() < 2, { animated: false });
  if (!still) animate(to, { opacity: [0, 1], x: [24 * dir, 0] }, { duration: 0.26, ease: [0.23, 1, 0.32, 1] });
  else to.style.opacity = "1";
}

function setDone(reminderId, date, time, value) {
  done = pruneDone(mergeDone(done, { [slotKey(reminderId, date, time)]: [value ? 1 : 0, Date.now()] }), today());
  LS.set("rm.done", done);
}

const dayComplete = (r) => { const sl = todaySlots(r, done); return sl.length > 0 && sl.every((x) => x.done); };

// Per-time tick (unchanged behaviour). If it completes or un-completes the day,
// the card's spring check animates to match.
function toggleSlot(r, date, time) {
  const before = dayComplete(r);
  const value = !isDone(done, r.id, date, time);
  setDone(r.id, date, time, value);
  navigator.vibrate?.(value ? 15 : 0);
  const after = dayComplete(r);
  render({ animated: false });
  if (before !== after) {
    const check = document.querySelector(`.item[data-id="${CSS.escape(r.id)}"] .spring-check`);
    if (check) { setSpringCheck(check, before, { instant: true }); setSpringCheck(check, after); }
    if (after) toast("Day complete ✓");
  }
  sync();
}

// Per-card nag control: tap to cycle Off → 5 → 10 → 15 min.
const NAG_STEPS = [0, 5, 10, 15];
function nagPill(r) {
  const n = r.nag || 0;
  return el("button", {
    type: "button", class: `nag-pill${n ? " on" : ""}`, "aria-label": `Nag: ${n ? `every ${n} minutes` : "off"}. Tap to change.`,
    onclick: (e) => {
      e.stopPropagation();
      r.nag = NAG_STEPS[(NAG_STEPS.indexOf(n) + 1) % NAG_STEPS.length];
      touch(r);
      persist();
      render({ animated: false });
      toast(r.nag ? `Nags every ${r.nag} min until done` : "Nagging off");
    },
  }, n ? `🔔 Nags every ${n} min` : "🔕 Nag off");
}

function toggleNote(r, on, check) {
  r.checked = on;
  touch(r);
  persist();
  setSpringCheck(check, on).then(() => render({ animated: false }));
}

// Whole-day check: ticks (or clears) all of today's times for this reminder.
function toggleDay(r, on, check) {
  for (const x of todaySlots(r, done)) setDone(r.id, x.date, x.time, on);
  navigator.vibrate?.(on ? [12, 40, 18] : 0);
  sync();
  // Update the time pills and status right away, without replacing the animating check.
  const card = check.closest(".item");
  const slots = todaySlots(r, done);
  card?.querySelectorAll(".slot").forEach((b, i) => {
    const x = slots[i]; if (!x) return;
    b.classList.toggle("done", x.done);
    b.classList.toggle("overdue", x.overdue);
    b.classList.toggle("upcoming", !x.past && !x.done);
    b.setAttribute("aria-pressed", String(x.done));
  });
  const status = card?.querySelector(".item-next");
  if (status) {
    const n = slots.filter((x) => x.done).length;
    status.textContent = on ? "Day complete ✓" : `${n} of ${slots.length} done today`;
    status.classList.toggle("complete", on);
  }
  card?.classList.toggle("complete", on);
  // Let the spring play on the existing element, then refresh the card.
  setSpringCheck(check, on).then(() => {
    render({ animated: false });
    if (on) toast("Day complete ✓");
  });
}

function setStackOpen(open) {
  stackOpen = open;
  $("#collapseBtn").hidden = !open || homeCount() < 2;
  layoutStack($("#list"), open || homeCount() < 2);
}

function remove(r) {
  if (!confirm(`Delete “${r.text}”?`)) return;
  forget([r.id]);
  persist();
  render();
}

// ---------- server sync & push ----------
function urlB64ToUint8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function loadConfig() {
  try {
    const res = await fetch("/api/config", { cache: "no-store" });
    if (!res.ok) throw 0;
    const cfg = await res.json();
    server = { ok: !!cfg.vapidPublicKey, vapidPublicKey: cfg.vapidPublicKey };
  } catch { server = { ok: false, vapidPublicKey: null }; }
}

async function getSubscription(create = false) {
  if (!swReg || !server.vapidPublicKey || !("PushManager" in window)) return null;
  let sub = await swReg.pushManager.getSubscription();
  if (sub) {
    // Re-subscribe if the server's key changed.
    const cur = sub.options?.applicationServerKey;
    if (cur) {
      const a = new Uint8Array(cur), b = urlB64ToUint8(server.vapidPublicKey);
      if (a.length !== b.length || a.some((x, i) => x !== b[i])) { await sub.unsubscribe(); sub = null; }
    }
  }
  if (!sub && create && Notification.permission === "granted") {
    sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(server.vapidPublicKey) });
  }
  return sub;
}

let syncTimer;
function sync() { clearTimeout(syncTimer); syncTimer = setTimeout(doSync, 300); }
async function doSync() {
  if (!server.ok) return updateStatus();
  try {
    const sub = await getSubscription(true);
    const res = await fetch(`/api/device/${deviceId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscription: sub ? sub.toJSON() : null, tz: TZ, reminders, deleted: tombstones, done, digest: LS.get("rm.digest", null) }),
    });
    LS.set("rm.lastSync", res.ok ? Date.now() : 0);
    if (res.ok) {
      // The server may know about ticks made from a notification's "Done" button.
      const body = await res.json().catch(() => ({}));
      let changed = false;
      if (body.done) {
        const merged = pruneDone(mergeDone(done, body.done), today());
        if (JSON.stringify(merged) !== JSON.stringify(done)) { done = merged; LS.set("rm.done", done); changed = true; }
      }
      // The server merged our list with any other copy (newest edit per reminder wins).
      if (Array.isArray(body.reminders)) {
        if (body.deleted) { tombstones = mergeTombstones(tombstones, body.deleted); LS.set("rm.deleted", tombstones); }
        const merged = mergeReminders(body.reminders, reminders, tombstones);
        if (JSON.stringify(merged) !== JSON.stringify(reminders)) { reminders = merged; LS.set("rm.reminders", reminders); changed = true; }
      }
      if (changed) render({ animated: false });
    }
  } catch { LS.set("rm.lastSync", 0); }
  updateStatus();
}

async function enableNotifications() {
  if (!("Notification" in window)) {
    toast(isIOS && !isStandalone ? "First add RemindMe to your Home Screen" : "Notifications aren't supported here");
    return;
  }
  const p = await Notification.requestPermission();
  if (p === "granted") {
    await doSync();
    toast(server.ok ? "Notifications on ✓" : "Notifications on (app must stay open: server not configured)");
  } else {
    toast("Notifications blocked. Enable them in your phone's settings.");
  }
  updateStatus();
}

function maybeAskPermission() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  enableNotifications();
}

async function testNotification() {
  if (window.Notification?.permission !== "granted") return enableNotifications();
  if (server.ok) {
    await doSync();
    const res = await fetch(`/api/test/${deviceId}`, { method: "POST" }).catch(() => null);
    toast(res?.ok ? "Test sent — lock your phone to see it" : "Test failed. Try enabling notifications again.");
  } else {
    swReg?.active?.postMessage({ type: "local-notify", data: { title: "RemindMe", body: "Notifications are working 🎉", test: true } });
  }
}

function updateStatus() {
  const perm = "Notification" in window ? Notification.permission : "unsupported";
  const ns = $("#notifStatus");
  ns.textContent = { granted: "On", denied: "Blocked", default: "Off", unsupported: isIOS && !isStandalone ? "Add to Home Screen first" : "Not supported" }[perm];
  ns.className = `status ${perm === "granted" ? "good" : perm === "denied" ? "bad" : ""}`;
  const ss = $("#syncStatus");
  const last = LS.get("rm.lastSync", 0);
  ss.textContent = !server.ok ? "Not reachable" : last ? "Connected ✓" : "Not synced";
  ss.className = `status ${server.ok && last ? "good" : !server.ok ? "bad" : ""}`;
  $("#enableNotif").hidden = perm === "granted";

  // Banner
  const banner = $("#banner"), btn = $("#bannerBtn");
  let title = "", body = "", action = null;
  if (isIOS && !isStandalone) {
    title = "Install RemindMe";
    body = "Tap Share ⎋ → “Add to Home Screen”, then open it from there to get notifications.";
  } else if (perm === "default") {
    title = "Turn on notifications";
    body = "So reminders reach you even when the app is closed.";
    action = ["Enable", enableNotifications];
  } else if (perm === "denied") {
    title = "Notifications are blocked";
    body = "Allow them for RemindMe in your phone settings.";
  } else if (perm === "granted" && !server.ok) {
    title = "Offline mode";
    body = "No push server found — reminders only fire while the app is open.";
  }
  banner.hidden = !title;
  $("#bannerTitle").textContent = title;
  $("#bannerBody").textContent = body;
  btn.hidden = !action;
  if (action) { btn.textContent = action[0]; btn.onclick = action[1]; }
}

// ---------- morning summary & recovery code ----------
let paintDigest = () => {};
function initSettingsExtras() {
  paintDigest = () => {
    const d = LS.get("rm.digest", null);
    $("#digestLabel").textContent = d || "Off";
    $("#digestOff").hidden = !d;
    document.querySelector(".digest-pick").classList.toggle("on", !!d);
  };
  const setDigest = (v) => { LS.set("rm.digest", v); paintDigest(); doSync(); if (v) toast(`Morning summary at ${v}`); };
  const dt = $("#digestTime");
  const take = () => { if (/^\d{2}:\d{2}/.test(dt.value)) { setDigest(dt.value.slice(0, 5)); dt.value = ""; } };
  dt.addEventListener("change", () => setTimeout(() => { if (document.activeElement !== dt) take(); }, 0));
  dt.addEventListener("blur", take);
  $("#digestOff").onclick = () => setDigest(null);
  paintDigest();

  $("#recoveryCode").textContent = deviceId;
  $("#copyCode").onclick = async () => {
    try { await navigator.clipboard.writeText(deviceId); toast("Recovery code copied"); }
    catch { getSelection().selectAllChildren($("#recoveryCode")); toast("Select and copy the code"); }
  };
  $("#restoreBtn").onclick = restoreFromCode;
}

async function restoreFromCode() {
  const code = $("#restoreInput").value.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) return toast("That code doesn’t look right");
  if (code === deviceId) return toast("That is this phone’s own code");
  let data;
  try {
    const res = await fetch(`/api/device/${code}`, { cache: "no-store" });
    if (!res.ok) return toast(res.status === 404 ? "No reminders found for this code" : "Couldn’t reach the server");
    data = await res.json();
  } catch { return toast("Couldn’t reach the server"); }
  const n = (data.reminders || []).length;
  if (!confirm(`Restore ${n} reminder${n === 1 ? "" : "s"}? This replaces what is on this phone.`)) return;
  deviceId = code;
  LS.set("rm.deviceId", code);
  reminders = data.reminders || [];
  tombstones = mergeTombstones({}, data.deleted || {});
  LS.set("rm.deleted", tombstones);
  done = pruneDone(data.done || {}, today());
  LS.set("rm.reminders", reminders);
  LS.set("rm.done", done);
  if (data.digest !== undefined) LS.set("rm.digest", data.digest);
  $("#restoreInput").value = "";
  $("#recoveryCode").textContent = deviceId;
  paintDigest();
  render({ animated: false });
  await doSync(); // this phone now receives the notifications for that code
  toast(`Restored ${n} reminder${n === 1 ? "" : "s"} ✓`);
}

// ---------- in-app alert ----------
let alertData = null, vibeTimer = null, audioCtx = null;

function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = audioCtx.currentTime;
    for (const [i, f] of [[0, 880], [0.18, 1175], [0.36, 1568]]) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + i + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i + 0.3);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + i); o.stop(t0 + i + 0.32);
    }
  } catch {}
}

function showAlert(data, { quiet = false } = {}) {
  alertData = data;
  $("#alertText").textContent = data.body || "";
  document.querySelector(".alert-kicker").textContent = data.followUp ? data.title : "Reminder";
  $("#alertDone").textContent = "Done ✓";
  $("#alert").hidden = false;
  clearInterval(vibeTimer);
  if (quiet) return; // opened by tapping the notification: no need to ring again
  const buzz = () => { navigator.vibrate?.([400, 150, 400, 150, 800]); beep(); };
  buzz();
  clearInterval(vibeTimer);
  let n = 0;
  // Follow-ups and nags keep sounding until "Done" or "Snooze" (up to 10 minutes).
  const limit = data.followUp ? 200 : 5;
  vibeTimer = setInterval(() => { if (++n > limit) return clearInterval(vibeTimer); buzz(); }, 3000);
}

function closeAlert() {
  $("#alert").hidden = true;
  clearInterval(vibeTimer);
  navigator.vibrate?.(0);
  navigator.clearAppBadge?.().catch(() => {});
}

async function snooze(data, minutes = 10) {
  if (server.ok) {
    await fetch(`/api/snooze/${deviceId}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ reminderId: data.reminderId, text: data.body, minutes, slot: data.slot }),
    }).catch(() => {});
  } else {
    setTimeout(() => {
      if (data.slot && isDone(done, data.reminderId, data.slot.date, data.slot.time)) return;
      fire({ title: "RemindMe · snoozed", body: data.body, reminderId: data.reminderId, slot: data.slot });
    }, minutes * 60000);
  }
  toast(`Snoozed for ${minutes} min`);
}

// Fires a reminder locally (used only when there is no push server).
function fire(data) {
  if (window.Notification?.permission === "granted" && swReg?.active) {
    swReg.active.postMessage({ type: "local-notify", data }); // SW notifies + posts back to show the alert
  } else {
    showAlert(data);
  }
}

// Local fallback scheduler: checks every 15 s while the app is open.
const firedKey = (r, d) => `${r.id}@${localParts(d, r.tz).date} ${localParts(d, r.tz).time}`;
const fired = new Set();
function localTick() {
  if (server.ok && window.Notification?.permission === "granted") return; // the server handles it
  const now = new Date();
  const later = new Date(now.getTime() - FOLLOW_UP_MINUTES * 60000);
  for (const r of reminders) {
    if (isEvent(r)) {
      const hit = dueEventAlert(r, now);
      const k = hit && `ev:${r.id}@${hit.date}-${hit.minutesBefore}@${localParts(now, r.tz).time}`;
      if (hit && !fired.has(k)) { fired.add(k); fire({ title: "RemindMe · calendar", body: `${r.text} · ${alertPhrase(hit.minutesBefore)}`, reminderId: r.id }); }
      continue;
    }
    if (isDue(r, now)) {
      const lp = localParts(now, r.tz), k = firedKey(r, now);
      if (!fired.has(k) && !isDone(done, r.id, lp.date, lp.time)) {
        fired.add(k);
        fire({ title: "RemindMe", body: r.text, reminderId: r.id, slot: { date: lp.date, time: lp.time } });
      }
    }
    if (isDue(r, later)) {
      const lp = localParts(later, r.tz), k = "fu:" + firedKey(r, later);
      if (!fired.has(k) && !isDone(done, r.id, lp.date, lp.time)) {
        fired.add(k);
        fire({ title: `Still not done · ${lp.time}`, body: r.text, reminderId: r.id, slot: { date: lp.date, time: lp.time }, followUp: true });
      }
    }
  }
}

// ---------- voice reminders ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let voiceLang = LS.get("rm.voiceLang", (navigator.language || "en").toLowerCase().startsWith("tr") ? "tr-TR" : "en-US");
let rec = null, listening = false, voiceHeard = "";
const EXAMPLES = {
  "tr-TR": "Örnek: “Çarşamba 16:50 iş toplantısı kaydet” · “Yarın saat 9'da dişçi” · “1 saat sonra çamaşırı as” · “Her pazartesi akşam 7 spor”",
  "en-US": "Try: “Wednesday at 4:50 pm work meeting” · “Remind me tomorrow at 9 to call mom” · “In 30 minutes take out the trash”",
};

function openVoice() {
  $("#vsText").value = "";
  voiceHeard = "";
  paintVoice();
  $("#voiceSheet").showModal();
  if (SR) startListening();
  else voiceFallback("Voice input isn’t available here. Tap the box and use the 🎤 on your keyboard.");
}
function closeVoice() { stopListening(); $("#voiceSheet").close(); }
function voiceFallback(msg) {
  $("#vsStatus").textContent = msg;
  $("#vsMic").classList.remove("on");
  setTimeout(() => $("#vsText").focus(), 150);
}

function startListening() {
  if (!SR) return voiceFallback("Voice input isn’t available here. Tap the box and use the 🎤 on your keyboard.");
  try {
    rec = new SR();
    rec.lang = voiceLang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let text = "";
      for (const r of e.results) text += r[0].transcript;
      $("#vsText").value = text;
      paintVoice();
      if (e.results[e.results.length - 1].isFinal) voiceHeard = text;
    };
    rec.onerror = (e) => {
      listening = false;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") voiceFallback("Microphone access is off for RemindMe. Use the 🎤 on your keyboard instead, or allow it in Settings.");
      else if (e.error === "no-speech") voiceFallback("Didn’t catch that — tap the microphone and try again.");
      else voiceFallback("Voice input stopped. Tap the microphone to try again, or type it.");
    };
    rec.onend = () => {
      listening = false;
      $("#vsMic").classList.remove("on");
      const text = ($("#vsText").value || voiceHeard).trim();
      if (!text) { if (!$("#vsStatus").textContent.startsWith("Mic") && !$("#vsStatus").textContent.startsWith("Didn")) $("#vsStatus").textContent = "Tap the microphone and speak"; return; }
      $("#vsStatus").textContent = "Got it";
      // a complete sentence (name + time) is created right away, with Undo
      const r = parseSpoken(text, { tz: TZ });
      if (r.title && r.times.length) createFromVoice(text);
    };
    rec.start();
    listening = true;
    $("#vsMic").classList.add("on");
    $("#vsStatus").textContent = voiceLang === "tr-TR" ? "Dinliyorum… gün, saat ve adını söyle" : "Listening… say the day, time and name";
  } catch { voiceFallback("Voice input isn’t available here. Tap the box and use the 🎤 on your keyboard."); }
}
function stopListening() { try { rec?.abort(); } catch {} listening = false; $("#vsMic").classList.remove("on"); }

function paintVoice() {
  $("#vsLang").textContent = voiceLang === "tr-TR" ? "TR" : "EN";
  $("#vsExamples").textContent = EXAMPLES[voiceLang];
  const text = $("#vsText").value.trim();
  const r = text ? parseSpoken(text, { tz: TZ }) : null;
  const chip = (label, value, ok) => el("div", { class: `vs-chip${ok ? "" : " missing"}` }, el("span", {}, label), el("b", {}, value));
  $("#vsPreview").replaceChildren(...(r ? [
    chip("Name", r.title || "—", !!r.title),
    chip("Day", r.date ? dayLabel(r.date) : "Today", true),
    chip("Time", r.times.length ? r.times.join(", ") : "Not heard", r.times.length > 0),
    ...(r.repeat ? [chip("Repeat", r.repeat === "daily" ? "Every day" : `Every ${r.weekdays.map((d) => DOW[d]).join(", ")}`, true)] : []),
  ] : []));
  $("#vsSave").disabled = !r?.title;
  $("#vsSave").textContent = r && r.title && !r.times.length ? "Pick a time…" : "Create reminder";
}

function applyParsed(r) {
  Object.assign(draft, EMPTY_DRAFT(), {
    date: r.date || today(), dateTouched: !!r.date, times: r.times, repeat: r.repeat,
    weekdays: r.weekdays || [], monthDays: [],
  });
  editVal = r.times[0] || null;
  $("#text").value = r.title;
  pb?.grow();
  renderComposer();
}

function createFromVoice(text) {
  const r = parseSpoken(text, { tz: TZ });
  if (!r.title) return;
  applyParsed(r);
  closeVoice();
  // no time heard: open the sheet on the time wheel (day and name already filled in)
  if (!r.times.length || missing()) { openSheet(r.times.length ? "day" : "time"); return; }
  submitReminder({
    onSaved: (rem) => toast(`Added “${rem.text}” · ${dayLabel(rem.dates?.[0] || rem.startDate)} ${rem.times.join(", ")}`, 6000, {
      label: "Undo",
      run: () => { forget([rem.id]); persist(); render({ animated: false }); toast("Removed"); },
    }),
  });
}

// ---------- boot ----------
async function boot() {
  cleanupFinished();
  buildComposer();
  renderComposer();
  render({ animated: false });
  typeText($("#typed"), HEADLINE, { erase: false });
  // Holo Mosaic (React Bits) behind the logo in the top bar.
  try {
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const look = (isDark) => isDark
      ? { lightMode: false, color: "#120f17", metalColor: "#e8ebf1" }
      : { lightMode: true, color: "#e7e3f2", metalColor: "#4b4560" };
    const holo = mountHoloMosaic($("#holoBg"), { tileSize: 0.6, speed: 0.35, intensity: 1.1, dpr: 1, ...look(dark.matches) });
    if (holo) {
      // Performance: the header plays for a few seconds when the app opens (or comes back
      // from the background), then freezes on its last frame and stops rendering. Tapping the
      // header plays it again. It stays frozen while you type.
      let freezeTimer = 0;
      const play = (ms) => {
        if (document.activeElement === $("#text")) return;
        clearTimeout(freezeTimer);
        holo.set({ paused: false });
        freezeTimer = setTimeout(() => holo.set({ paused: true }), ms);
      };
      play(6000);
      $(".top").addEventListener("pointerdown", () => play(6000)); // runs before the tile flip handler
      $("#text").addEventListener("focus", () => { clearTimeout(freezeTimer); holo.set({ paused: true }); });
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") play(6000); });
      $(".top").classList.add("holo");
      dark.addEventListener?.("change", (e) => holo.set(look(e.matches)));
    }
  } catch (e) { console.warn("holo mosaic unavailable", e); }

  $("#list").addEventListener("click", () => { if (!stackOpen && homeCount() > 1) setStackOpen(true); });
  $("#collapseBtn").onclick = () => setStackOpen(false);
  calendar = initCalendar({
    getReminders: () => reminders,
    getDone: () => done,
    tz: TZ,
    onToggleSlot: (r, date, time) => toggleSlot(r, date, time),
    onAddEvent: (ev) => {
      reminders.push(touch({ ...ev, id: newId(), active: true, createdAt: Date.now() }));
      persist();
      toast(ev.alerts.length ? "Saved on the calendar 🔔" : "Saved on the calendar");
      if (ev.alerts.length && window.Notification?.permission === "default") maybeAskPermission();
    },
    onToggleEvent: (ev, date, on) => {
      setDone(ev.id, date, EVENT_DAY, on);
      navigator.vibrate?.(on ? [12, 40, 18] : 0);
      sync();
      if (on) toast(ev.yearly ? "Done ✓ — see you next year" : "Done ✓");
    },
    onDeleteEvent: (ev) => {
      forget([ev.id]);
      persist();
    },
  });
  setTab($("#screenTabs"), "home", { animated: false });
  $("#screenTabs").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v) showScreen(v); };
  $("#stackBtn").onclick = async () => {
    if (screen !== "home") await showScreen("home");
    bump($("#stackBtn"));
    $("#listSection").scrollIntoView({ behavior: "smooth", block: "start" });
    if (openFolder && homeCount() > 1) setStackOpen(true);
  };
  addEventListener("resize", () => layoutStack($("#list"), stackOpen || homeCount() < 2, { animated: false }));
  // Reminders saved before this version (or never synced) are pushed to the server on start.

  $("#settingsBtn").onclick = () => { updateStatus(); $("#settings").showModal(); };
  $("#closeSettings").onclick = () => $("#settings").close();
  $("#settings").onclick = (e) => { if (e.target === $("#settings")) $("#settings").close(); };
  $("#enableNotif").onclick = enableNotifications;
  initSettingsExtras();
  $("#testNotif").onclick = testNotification;
  $("#alertDone").onclick = () => {
    const d = alertData;
    closeAlert();
    if (d?.slot && d.reminderId) {
      setDone(d.reminderId, d.slot.date, d.slot.time, true);
      render({ animated: false });
      sync();
    }
  };
  $("#alertSnooze").onclick = () => { const d = alertData; closeAlert(); if (d) snooze(d); };

  if ("serviceWorker" in navigator) {
    try {
      swReg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      swReg = await navigator.serviceWorker.getRegistration();
    } catch (e) { console.warn("SW registration failed", e); }
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data?.type === "reminder" && document.visibilityState === "visible") showAlert(e.data.data);
      if (e.data?.type === "open") showAlert(e.data.data, { quiet: true });
      if (e.data?.type === "done") {
        const d = e.data.data;
        if (d?.slot) { setDone(d.reminderId, d.slot.date, d.slot.time, true); render({ animated: false }); }
      }
    });
  }

  // Opened from a notification tap: show that reminder with Done / Snooze.
  const opened = new URLSearchParams(location.search).get("open");
  if (opened) {
    try { showAlert(JSON.parse(opened), { quiet: true }); } catch {}
    history.replaceState(null, "", "/");
  }

  await loadConfig();
  updateStatus();
  doSync();

  navigator.clearAppBadge?.().catch(() => {});
  setInterval(localTick, 15000);
  setInterval(() => { cleanupFinished(); render({ animated: false }); }, 60000); // day change + fresh labels
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { cleanupFinished(); render({ animated: false }); doSync(); navigator.clearAppBadge?.().catch(() => {}); } });
}

boot();

// expose for debugging in the console
window.remindme = { showAlert, reminders: () => reminders, deviceId };
