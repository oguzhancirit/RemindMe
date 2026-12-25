// Calendar screen. The month grid follows Kokonut UI's "Stay Picker"
// (https://kokonutui.com/docs/inputs/stay-picker, MIT, @dorianbaffier): month title
// and grid slide in the direction you move, Monday-first week rows, round day cells
// with a small second line. Instead of prices, each day shows how many reminders
// fall on it; tapping a day lists that day's reminders below.
import { animate } from "./vendor/motion.js";
import { occursOnDay, isDone, localParts, ymd, daysInMonth, ALERT_LABELS, ALL_DAY_TIME, EVENT_DAY } from "./schedule.js";
import { springCheck, setSpringCheck } from "./fx.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FADE = { duration: 0.22, ease: [0.23, 1, 0.32, 1] };
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

export function initCalendar({ getReminders, getDone, tz, onToggleSlot, onAddEvent, onDeleteEvent, onToggleEvent }) {
  const $ = (s) => document.querySelector(s);
  const today = () => localParts(new Date(), tz).date;
  const t0 = today().split("-").map(Number);
  const view = { y: t0[0], m: t0[1] };   // month shown (1-12)
  let selected = today();

  const remindersOn = (date) => {
    const [y, m, d] = date.split("-").map(Number);
    return getReminders().filter((r) => r.active !== false && occursOnDay(r, y, m, d));
  };

  function renderGrid() {
    const grid = $("#calGrid");
    grid.replaceChildren();
    const lead = (new Date(Date.UTC(view.y, view.m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
    const n = daysInMonth(view.y, view.m);
    for (let i = 0; i < lead; i++) grid.append(Object.assign(document.createElement("span"), { className: "cal-blank" }));
    const t = today();
    for (let d = 1; d <= n; d++) {
      const date = ymd(view.y, view.m, d);
      const on = remindersOn(date);
      const count = on.length;
      const hasEvent = on.some((r) => r.kind === "event");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cal-day" + (date === t ? " today" : "") + (date === selected ? " selected" : "") + (date < t ? " past" : "") + (hasEvent ? " has-event" : "");
      b.dataset.date = date;
      b.setAttribute("aria-pressed", String(date === selected));
      b.setAttribute("aria-label", `${d} ${MONTHS[view.m - 1]}, ${count ? `${count} reminder${count > 1 ? "s" : ""}` : "no reminders"}`);
      b.innerHTML = `<span class="cal-cell"><span class="cal-num">${d}</span><span class="cal-sub">${count ? count : ""}</span></span>`;
      b.onclick = () => select(date);
      grid.append(b);
    }
    $("#calTitle").textContent = `${MONTHS[view.m - 1]} ${view.y}`;
  }

  function renderDay(animated = false) {
    const [y, m, d] = selected.split("-").map(Number);
    const t = today();
    const label = selected === t ? "Today" : `${d} ${MONTHS[m - 1]}${y !== t0[0] ? " " + y : ""}`;
    $("#dayTitle").textContent = label;
    const items = remindersOn(selected);
    $("#dayCount").textContent = items.length ? String(items.length) : "";
    const box = $("#dayItems");
    box.replaceChildren();
    if (!items.length) {
      box.append(Object.assign(document.createElement("p"), { className: "empty", textContent: "Nothing to remember this day." }));
    }
    const done = getDone();
    for (const r of items) {
      if (r.kind === "event") { box.append(eventCard(r)); continue; }
      const card = document.createElement("article");
      card.className = "card day-item";
      const title = document.createElement("div");
      title.className = "day-item-text";
      title.textContent = r.text;
      const times = document.createElement("div");
      times.className = "slots";
      for (const time of [...r.times].sort()) {
        const isToday = selected === t;
        const ok = isDone(done, r.id, selected, time);
        const chip = document.createElement(isToday ? "button" : "span");
        chip.className = "slot" + (ok ? " done" : "") + (isToday ? "" : " static");
        if (isToday) {
          chip.type = "button";
          chip.setAttribute("aria-pressed", String(ok));
          chip.onclick = () => { onToggleSlot(r, selected, time); renderDay(); };
        }
        chip.innerHTML = `<span class="tick" aria-hidden="true"></span>${time}`;
        times.append(chip);
      }
      card.append(title, times);
      box.append(card);
    }
    if (animated && !reduced) animate(box, { opacity: [0, 1], y: [6, 0] }, FADE);
  }

  // A calendar event: name, time (or all day), chosen alerts, yearly mark, delete.
  function eventCard(ev) {
    const card = document.createElement("article");
    card.className = "card day-item event-item";
    const [ey] = ev.date.split("-").map(Number);
    const sy = Number(selected.slice(0, 4));
    const age = ev.yearly && sy > ey ? ` · ${sy - ey} years` : "";
    const alerts = (ev.alerts || []).slice().sort((a, b) => b - a).map((m) => ALERT_LABELS[m]).join(" · ");
    const date = selected;
    const completed = isDone(getDone(), ev.id, date, EVENT_DAY);
    card.classList.toggle("complete", completed);
    card.innerHTML = `
      <div class="ev-head"><span class="ev-check"></span>
        <button type="button" class="del" aria-label="Delete"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg></button></div>
      <div class="ev-meta"></div>`;
    // Tick it off (Spring Check): strikes it through and stops its remaining alerts.
    // A one-time event leaves the calendar once its day is over.
    const check = springCheck({
      label: ev.text,
      checked: completed,
      onToggle: (on) => {
        onToggleEvent?.(ev, date, on);
        setSpringCheck(check, on).then(() => renderDay());
      },
    });
    check.setAttribute("aria-label", `${ev.text}: mark as done`);
    card.querySelector(".ev-check").replaceWith(check);
    const when = `${ev.time ? ev.time : "All day"}${ev.yearly ? " · every year" + age : ""}`;
    card.querySelector(".ev-meta").textContent = completed
      ? `${when} · Completed ✓${ev.yearly ? "" : " · leaves the calendar after today"}`
      : `${when}${alerts ? " · 🔔 " + alerts : " · no alert"}`;
    card.querySelector(".del").onclick = () => { if (confirm(`Delete “${ev.text}”?`)) { onDeleteEvent?.(ev); renderGrid(); renderDay(); } };
    return card;
  }

  // ---- "+ Add to this day" form
  const form = $("#eventForm");
  const evState = { time: null, alerts: new Set(), yearly: false };
  function resetForm() {
    $("#evText").value = "";
    $("#evTime").value = "";
    Object.assign(evState, { time: null, alerts: new Set(), yearly: false });
    paintForm();
  }
  function paintForm() {
    $("#evAllDay").classList.toggle("on", !evState.time);
    $("#evAllDay").setAttribute("aria-pressed", String(!evState.time));
    $("#evTimeLabel").textContent = evState.time || "Set time";
    document.querySelector(".ev-time-pick").classList.toggle("on", !!evState.time);
    for (const b of $("#evAlerts").children) {
      const on = evState.alerts.has(Number(b.dataset.m));
      b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
    }
    $("#evYearly").classList.toggle("on", evState.yearly);
    $("#evYearly").setAttribute("aria-pressed", String(evState.yearly));
    const ref = evState.time || ALL_DAY_TIME;
    $("#evHint").textContent = evState.alerts.size
      ? `Alerts are based on ${ref}${evState.time ? "" : " (all-day events)"}.`
      : "No alert: it will just be shown on the calendar.";
    $("#evSave").disabled = !$("#evText").value.trim();
  }
  function openForm() {
    resetForm();
    form.hidden = false;
    $("#addEventBtn").hidden = true;
    if (!reduced) animate(form, { opacity: [0, 1], y: [8, 0] }, FADE);
    setTimeout(() => $("#evText").focus(), 50);
  }
  function closeForm() { form.hidden = true; $("#addEventBtn").hidden = false; }
  $("#addEventBtn").onclick = openForm;
  $("#evCancel").onclick = closeForm;
  $("#evText").addEventListener("input", paintForm);
  $("#evAllDay").onclick = () => { evState.time = null; $("#evTime").value = ""; paintForm(); };
  const takeTime = () => { const v = $("#evTime").value; if (/^\d{2}:\d{2}/.test(v)) { evState.time = v.slice(0, 5); paintForm(); } };
  $("#evTime").addEventListener("change", takeTime);
  $("#evTime").addEventListener("blur", takeTime);
  $("#evAlerts").onclick = (e) => {
    const m = e.target.closest("[data-m]")?.dataset.m;
    if (m == null) return;
    const n = Number(m);
    evState.alerts.has(n) ? evState.alerts.delete(n) : evState.alerts.add(n);
    paintForm();
  };
  $("#evYearly").onclick = () => { evState.yearly = !evState.yearly; paintForm(); };
  form.onsubmit = (e) => {
    e.preventDefault();
    const text = $("#evText").value.trim();
    if (!text) return;
    onAddEvent?.({
      kind: "event", text, date: selected, time: evState.time, alerts: [...evState.alerts].sort((a, b) => a - b),
      yearly: evState.yearly, tz, times: [], repeat: "none", weekdays: [], monthDays: [], dates: [], startDate: null, endDate: null,
    });
    closeForm();
    renderGrid();
    renderDay(true);
  };

  function select(date) {
    closeForm();
    if (date === selected) return;
    selected = date;
    for (const b of document.querySelectorAll(".cal-day")) {
      const on = b.dataset.date === date;
      b.classList.toggle("selected", on);
      b.setAttribute("aria-pressed", String(on));
      if (on && !reduced) animate(b.querySelector(".cal-cell"), { scale: [0.86, 1] }, { type: "spring", visualDuration: 0.25, bounce: 0.35 });
    }
    renderDay(true);
  }

  // Month change: the old month slides out, the new one slides in from the side you move toward.
  async function go(delta) {
    const total = view.y * 12 + (view.m - 1) + delta;
    view.y = Math.floor(total / 12);
    view.m = (total % 12) + 1;
    const grid = $("#calGrid"), title = $("#calTitle");
    if (!reduced) {
      await Promise.all([
        animate(grid, { opacity: 0, x: -16 * delta }, FADE),
        animate(title, { opacity: 0, x: -12 * delta }, FADE),
      ]);
    }
    renderGrid();
    if (!reduced) {
      animate(grid, { opacity: [0, 1], x: [16 * delta, 0] }, FADE);
      animate(title, { opacity: [0, 1], x: [12 * delta, 0] }, FADE);
    }
  }

  $("#calPrev").onclick = () => go(-1);
  $("#calNext").onclick = () => go(1);

  // Swipe left/right on the grid to change month.
  let sx = null;
  $("#calGrid").addEventListener("pointerdown", (e) => { sx = e.clientX; });
  $("#calGrid").addEventListener("pointerup", (e) => {
    if (sx === null) return;
    const dx = e.clientX - sx; sx = null;
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  });

  return {
    refresh() { renderGrid(); renderDay(); },
    goToday() {
      const t = today().split("-").map(Number);
      view.y = t[0]; view.m = t[1]; selected = today();
      renderGrid(); renderDay();
    },
  };
}
