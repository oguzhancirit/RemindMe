import { nextOccurrence, isDue, localParts, addDays, addMonths, todaySlots, mergeDone, pruneDone, slotKey, isDone, FOLLOW_UP_MINUTES, isEvent, dueEventAlert, alertPhrase, isFinished, mergeReminders, mergeTombstones, EVENT_DAY } from "./schedule.js";
import { typeText, setTab, flyToStack, bump, layoutStack, springCheck, setSpringCheck } from "./fx.js";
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
// onceDate: set by the "In 1 hour"-style quick picks (a one-off on that exact day).
// Nagging is on by default (every 10 min until ticked); it can be turned off per reminder.
const DEFAULT_NAG = 10;
const draft = { times: [], repeat: null, weekdays: [], monthDays: [], duration: null, onceDate: null, nag: DEFAULT_NAG };
const EMPTY_DRAFT = () => ({ times: [], repeat: null, weekdays: [], monthDays: [], duration: null, onceDate: null, nag: DEFAULT_NAG });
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

function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

function save() { LS.set("rm.reminders", reminders); render(); sync(); }

function endDateFor(duration, start) {
  if (duration === "month") return addDays(addMonths(start, 1), -1);
  if (duration === "year") return addDays(addMonths(start, 12), -1);
  return null;
}

// ---------- composer ----------
const DURATION_TEXT = { month: "for 1 month", year: "for 1 year", forever: "forever" };

// Only the text is required. Without a time it is a note; with a time but no repeat
// it fires once; with a repeat but no duration it runs until you delete it.
function missing() {
  if (!$("#text").value.trim()) return "Type what to remember";
  if (draft.repeat && !draft.times.length) return "Add a time";
  if (draft.repeat === "weekly" && !draft.weekdays.length) return "Pick the days";
  if (draft.repeat === "monthly" && !draft.monthDays.length) return "Pick the days";
  return null;
}

// Day a one-off fires: the quick-pick day, else today if a time is still ahead, else tomorrow.
function onceDay(times) {
  if (draft.onceDate) return draft.onceDate;
  const now = localParts(new Date(), TZ);
  return times.some((t) => t > now.time) ? now.date : addDays(now.date, 1);
}

function renderComposer() {
  // time chips (the "+ Add time" picker stays last)
  const box = $("#times"), add = box.querySelector(".add-chip");
  box.querySelectorAll(".chip").forEach((c) => c.remove());
  for (const t of [...draft.times].sort()) {
    box.insertBefore(el("span", { class: "chip" }, t,
      el("button", { type: "button", "aria-label": `Remove ${t}`, onclick: () => { draft.times = draft.times.filter((x) => x !== t); if (!draft.times.length) draft.onceDate = null; renderComposer(); } }, "×")), add);
  }
  add.querySelector("span").textContent = draft.times.length ? "+ Add" : "+ Add time";

  const shown = (ul) => !ul.closest("[hidden]");
  setTab($("#repeat"), draft.repeat, { animated: shown($("#repeat")) });
  $("#weekdays").hidden = draft.repeat !== "weekly";
  $("#monthDays").hidden = draft.repeat !== "monthly";
  for (const b of $("#weekdays").children) b.classList.toggle("on", draft.weekdays.includes(+b.dataset.v));
  for (const b of $("#monthDays").children) b.classList.toggle("on", draft.monthDays.includes(+b.dataset.v));
  setTab($("#duration"), draft.duration, { animated: shown($("#duration")) });
  setTab($("#nag"), String(draft.nag), { animated: shown($("#nag")) });
  $("#descNag").textContent = draft.nag ? `Every ${draft.nag} min until done` : "Off";

  // Toolbar picks and menu rows show what is chosen so far.
  const repeatText = draft.repeat === "daily" ? "Every day"
    : draft.repeat === "weekly" ? (draft.weekdays.length ? [1, 2, 3, 4, 5, 6, 0].filter((d) => draft.weekdays.includes(d)).map((d) => DOW[d].slice(0, 2)).join(" ") : "Weekdays")
    : draft.repeat === "monthly" ? (draft.monthDays.length ? "Days " + [...draft.monthDays].sort((a, b) => a - b).join(", ") : "Monthly") : null;
  const durText = { month: "1 month", year: "1 year", forever: "Forever" }[draft.duration] || null;
  const timeText = draft.times.length ? [...draft.times].sort().join(", ") : null;
  const setPick = (id, text, fallback) => {
    const b = $(id);
    b.querySelector("span").textContent = text || fallback;
    b.toggleAttribute("data-set", !!text);
  };
  const sortedTimes = [...draft.times].sort();
  setPick("#pickTime", sortedTimes.length > 1 ? `${sortedTimes[0]} +${sortedTimes.length - 1}` : draft.onceDate && timeText ? `${relDay(draft.onceDate) === "today" ? "" : "Tmrw "}${timeText}` : timeText, "Time");
  setPick("#pickRepeat", repeatText, "Repeat");
  setPick("#pickDuration", durText, "Duration");
  $("#descTime").textContent = timeText || "Pick one or more times";
  $("#descRepeat").textContent = repeatText || "How often";
  $("#descDuration").textContent = durText || "How long it runs";

  const need = missing();
  pb?.setReady(!need);
  $("#submitBtn").setAttribute("aria-label", need || "Remind me");
  const dr = draftReminder();
  $("#summary").textContent = need
    ? ($("#text").value.trim() ? `Next: ${need.toLowerCase()} — tap +` : "")
    : dr.repeat === "none" ? "Saved as a note · add a time with + to get notified"
    : dr.repeat === "dates" ? describe(dr) + (draft.nag ? ` · nags every ${draft.nag} min` : "")
    : describe({ ...dr, endDate: null, nag: 0 }).replace(/ · forever$/, "") + " " + DURATION_TEXT[draft.duration || "forever"] + (draft.nag ? ` · nags every ${draft.nag} min` : "");
  $("#summary").classList.toggle("ready", !need);
}

function draftReminder() {
  const start = today();
  const times = [...draft.times].sort();
  const base = { text: $("#text").value.trim(), times, weekdays: [], monthDays: [], dates: [], startDate: start, endDate: null, tz: TZ };
  if (!times.length) return { ...base, repeat: "none" };                       // note
  if (!draft.repeat) return { ...base, nag: draft.nag, repeat: "dates", dates: [onceDay(times)] }; // once
  return {
    ...base,
    nag: draft.nag,
    repeat: draft.repeat,
    weekdays: [...draft.weekdays].sort(),
    monthDays: [...draft.monthDays].sort((a, b) => a - b),
    endDate: endDateFor(draft.duration || "forever", start),
  };
}

function buildComposer() {
  pb = initPromptBar();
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
  for (const i of [1, 2, 3, 4, 5, 6, 0]) {
    $("#weekdays").append(el("button", { type: "button", "data-v": i, onclick: () => toggle(draft.weekdays, i) }, DOW[i].slice(0, 2)));
  }
  for (let d = 1; d <= 31; d++) {
    $("#monthDays").append(el("button", { type: "button", "data-v": d, onclick: () => toggle(draft.monthDays, d) }, String(d)));
  }
  function toggle(arr, v) { const i = arr.indexOf(v); i >= 0 ? arr.splice(i, 1) : arr.push(v); renderComposer(); }

  // The picked time is added once, when the picker closes. iOS fires "change" every time
  // the wheel settles while it is still open, so adding on "change" added the in-between
  // times too. While the picker is open we only remember the latest value.
  const ti = $("#timeInput");
  const commitTime = () => {
    const t = ti.value;
    ti.value = "";
    if (/^\d{2}:\d{2}/.test(t)) {
      const v = t.slice(0, 5);
      if (draft.onceDate) { draft.onceDate = null; draft.times = []; } // exact times replace a quick pick
      if (!draft.times.includes(v)) draft.times.push(v);
      renderComposer();
    }
  };
  ti.addEventListener("blur", commitTime);
  ti.addEventListener("change", () => {
    // Pickers that close as they report (Android's dialog, desktop) leave the input unfocused.
    setTimeout(() => { if (document.activeElement !== ti) commitTime(); }, 0);
  });
  // Tapping "Remind me" while the picker is still open: take its value first.
  $("#submitBtn").addEventListener("pointerdown", () => { if (document.activeElement === ti) ti.blur(); });

  $("#text").addEventListener("input", renderComposer);
  $("#nag").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v != null) { draft.nag = Number(v); renderComposer(); } };

  // "In 30 min / 1 hour / 2 hours": a one-off at that exact moment, no repeat or duration needed.
  $("#quickTimes").onclick = (e) => {
    const mins = Number(e.target.closest("button")?.dataset.in);
    if (!mins) return;
    const at = localParts(new Date(Date.now() + mins * 60000), TZ);
    Object.assign(draft, { times: [at.time], onceDate: at.date, repeat: null, weekdays: [], monthDays: [], duration: null });
    renderComposer();
    pb?.close();
    toast(`One-off at ${at.time}${at.date !== today() ? " tomorrow" : ""}`);
  };
  $("#repeat").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { draft.repeat = v; renderComposer(); } };
  $("#duration").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { draft.duration = v; renderComposer(); } };
  $("#form").onsubmit = onSubmit;
}

// Which menu panel fixes each missing piece.
const PANEL_FOR = { "Add a time": "time", "Choose how often": "repeat", "Pick the days": "repeat", "Choose for how long": "duration" };

function onSubmit(e) {
  e.preventDefault();
  const need = missing();
  if (need) {
    renderComposer();
    if (need === "Type what to remember") $("#text").focus();
    else pb?.open(PANEL_FOR[need] || "root");
    return;
  }
  pb?.goo();
  pb?.close();
  pb?.endCompose();
  const rem = touch({ ...draftReminder(), id: newId(), active: true, createdAt: Date.now() });
  reminders.unshift(rem);
  persist();
  $("#text").blur();
  const flight = flyToStack($("#submitBtn"), $("#stackBtn"), rem.text);
  $("#text").value = "";
  Object.assign(draft, EMPTY_DRAFT());
  renderComposer();
  pb?.grow();
  const n = nextOccurrence(rem);
  flight.then(() => {
    render({ enter: rem.id });
    const cell = document.querySelector(`.folder-cell[data-key="${folderOf(rem)}"]`);
    if (cell) bump(cell); // show which folder it went into
    toast(n ? `Saved ✓  Next: ${relDay(n.date)} at ${n.time}` : "Saved ✓");
    typeText($("#typed"), HEADLINE_AGAIN);
    if (window.Notification?.permission === "default") maybeAskPermission();
  });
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
