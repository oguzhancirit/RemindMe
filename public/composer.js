// The prompt bar, the add-reminder sheet and saving a reminder.
import { maybeAskPermission } from "./alerts.js";
import { mountElectricBorder } from "./electric-border.js";
import { bump, flyToStack, setTab, typeText } from "./fx.js";
import { folderOf, render } from "./list.js";
import { initPromptBar } from "./promptbar.js";
import { addDays, addMonths, localParts, nextOccurrence, occursOnDay } from "./schedule.js";
import { DEFAULT_NAG, LS, S, TZ, newId, persist, today, touch } from "./state.js";
import { $, DOW, MON, dayLabel, describe, dowOf, el, ordinal, relDay, toast } from "./ui.js";
import { animate } from "./vendor/motion.js";
import { bindVoice } from "./voice-ui.js";
import { createWheel } from "./wheel.js";

export let spark = null; // Electric Border around the prompt bar


export let pb = null;
export const HEADLINE = "What do you want to remember today?";
export const HEADLINE_AGAIN = "Anything else to remember?";

// Nothing is preselected: the user picks every part explicitly.
// date / dateTouched: the day picked in the add sheet (today until the user picks one).
// Nagging is on by default (every 10 min until ticked); it can be turned off per reminder.
export const EMPTY_DRAFT = () => ({ times: [], repeat: null, weekdays: [], monthDays: [], duration: null, date: today(), dateTouched: false, nag: DEFAULT_NAG });
export const draft = EMPTY_DRAFT();

export function endDateFor(duration, start) {
  if (duration === "month") return addDays(addMonths(start, 1), -1);
  if (duration === "year") return addDays(addMonths(start, 12), -1);
  return null;
}

// ---------- composer ----------
export const DURATION_TEXT = { month: "for 1 month", year: "for 1 year", forever: "forever" };
// Only the text is required. Without a time it is a note; with a time but no repeat it fires
// once on the chosen day; with a repeat it starts on the chosen day and runs for the duration
// (forever if none is chosen).
export function missing() {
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
export function onceDay(times) {
  if (draft.dateTouched) return draft.date;
  const now = localParts(new Date(), TZ);
  return times.some((t) => t > now.time) ? now.date : addDays(now.date, 1);
}

export function repeatText() {
  if (draft.repeat === "daily") return "Every day";
  if (draft.repeat === "weekly") return draft.weekdays.length ? [1, 2, 3, 4, 5, 6, 0].filter((d) => draft.weekdays.includes(d)).map((d) => DOW[d].slice(0, 2)).join(" ") : "Weekly";
  if (draft.repeat === "monthly") return draft.monthDays.length ? "Days " + [...draft.monthDays].sort((a, b) => a - b).join(", ") : "Monthly";
  return null;
}

export function summaryText() {
  const need = missing();
  if (need) return { need, text: $("#text").value.trim() ? `Next: ${need.toLowerCase()}` : "" };
  const dr = draftReminder();
  const nag = draft.nag ? ` · nags every ${draft.nag} min` : "";
  if (dr.repeat === "none") return { text: "Saved as a note · add a time to get notified" };
  if (dr.repeat === "dates") return { text: `${dayLabel(dr.dates[0])} at ${dr.times.join(", ")}${nag}` };
  const from = draft.date !== today() ? ` · from ${dayLabel(draft.date)}` : "";
  return { text: `${describe({ ...dr, endDate: null }).replace(/ · forever$/, "")} ${DURATION_TEXT[draft.duration || "forever"]}${from}${nag}` };
}

export function renderComposer() {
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

export function draftReminder() {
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
export let wheel = null;
export let editVal = null;            // the time the wheel is editing
export let weekStart = null;          // Monday of the week strip
export let monthView = null;          // "YYYY-MM" while the month grid is open
export const mondayOf = (date) => addDays(date, -((dowOf(date) + 6) % 7));
export const nextHour = () => { const lp = localParts(new Date(Date.now() + 3600000), TZ); return `${lp.time.slice(0, 2)}:00`; };

export function openSheet(section = null) {
  const sheet = $("#addSheet");
  $("#asText").value = $("#text").value;
  weekStart = mondayOf(draft.date);
  monthView = null;
  renderSheet();
  if (!sheet.open) sheet.showModal();
  expand(section);
  if (!section && !$("#asText").value.trim()) setTimeout(() => $("#asText").focus(), 250);
}
export function closeSheet() { $("#addSheet").close(); }

// one section open at a time (like an accordion)
export function expand(section) {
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

export function renderSheet() {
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
  const busy = S.reminders.filter((r) => r.active !== false && occursOnDay(r, y, m, d))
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

export const monthTitle = (ym) => { const [y, m] = ym.split("-").map(Number); return `${MON[m - 1]} ${y}`; };
export function renderMonth() {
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
export function shiftMonth(delta) {
  const [y, m] = monthView.split("-").map(Number);
  const t = y * 12 + (m - 1) + delta;
  monthView = `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
  renderSheet();
}

export function pickDay(date) {
  draft.date = date;
  draft.dateTouched = true;
  // a weekly / monthly repeat with no days picked yet follows the chosen day
  if (draft.repeat === "weekly" && !draft.weekdays.length) draft.weekdays = [dowOf(date)];
  if (draft.repeat === "monthly" && !draft.monthDays.length) draft.monthDays = [Number(date.slice(8))];
  renderComposer();
  renderSheet();
}

export function setWheelTime(v) {
  if (editVal && draft.times.includes(editVal)) draft.times = draft.times.map((x) => (x === editVal ? v : x));
  else draft.times = [...draft.times, v];
  draft.times = [...new Set(draft.times)];
  editVal = v;
  renderComposer();
  renderSheet();
}

// quick picks: a one-off at that moment, no repeat
export function quickPick(q) {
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

export function buildSheet() {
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

export function buildComposer() {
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
  bindVoice();
  $("#form").onsubmit = onSubmit;
}

export function onSubmit(e) {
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

export function submitReminder({ onSaved } = {}) {
  pb?.goo();
  pb?.endCompose();
  const rem = touch({ ...draftReminder(), id: newId(), active: true, createdAt: Date.now() });
  S.reminders.unshift(rem);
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


export function applyParsed(r) {
  Object.assign(draft, EMPTY_DRAFT(), {
    date: r.date || today(), dateTouched: !!r.date, times: r.times, repeat: r.repeat,
    weekdays: r.weekdays || [], monthDays: [],
  });
  editVal = r.times[0] || null;
  $("#text").value = r.title;
  pb?.grow();
  renderComposer();
}

