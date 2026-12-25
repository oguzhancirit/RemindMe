// Folders, reminder cards and ticking things off.
import { bump, layoutStack, setSpringCheck, springCheck } from "./fx.js";
import { isDone, isEvent, nextOccurrence, todaySlots } from "./schedule.js";
import { S, forget, hooks, persist, setDone, sync, touch } from "./state.js";
import { $, describe, el, relDay, toast } from "./ui.js";

// ---------- folders (React Bits "Folder") ----------
// Every reminder lands in exactly one folder: Forever = repeating with no end date;
// Daily / Weekly / Monthly = repeating until a date; Once; Notes.
export const FOLDERS = [
  { key: "forever", label: "Forever", color: "#7c5cff" },
  { key: "daily", label: "Daily", color: "#ff5e87" },
  { key: "weekly", label: "Weekly", color: "#22b8a0" },
  { key: "monthly", label: "Monthly", color: "#f0a030" },
  { key: "once", label: "Once", color: "#3d8bff" },
  { key: "notes", label: "Notes", color: "#8a86a3" },
];
export const folderOf = (r) => r.repeat === "none" ? "notes" : r.repeat === "dates" ? "once" : !r.endDate ? "forever" : r.repeat;
export let openFolder = null;
export const folderMounts = new Map();
export let folderLib = null;
export let folderError = null;
// The folder library loads in the background. A failed module import is remembered by the
// browser for that URL, so a retry uses a fresh URL; it is tried again a few times and
// whenever the app comes back to the foreground. The last error is shown in Settings.
let folderTries = 0, folderLoading = false;
export function loadFolders() {
  if (folderLib || folderLoading || folderTries >= 6) return;
  folderLoading = true;
  const url = folderTries ? `./vendor/folder.js?retry=${Date.now()}` : "./vendor/folder.js";
  folderTries++;
  import(url)
    .then((m) => { folderLib = m; folderError = null; render({ animated: false }); })
    .catch((e) => { folderError = String(e?.message || e); console.warn("folders unavailable", e); setTimeout(loadFolders, 1500 * folderTries); })
    .finally(() => { folderLoading = false; });
}
loadFolders();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { if (folderTries >= 6) folderTries = 3; loadFolders(); } });

export function renderFolders(shown) {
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

export function focusCard(id) {
  if (!id) return;
  setStackOpen(true);
  setTimeout(() => {
    const card = document.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (card) bump(card);
  }, 350);
}


export let stackOpen = false;

export const ICON_DEL = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg>';

export const homeCount = () => S.reminders.filter((r) => !isEvent(r)).length;

export function render({ enter = null, animated = true } = {}) {
  const list = $("#list");
  list.replaceChildren();
  // Calendar events live on the calendar screen only.
  const all = S.reminders.filter((r) => !isEvent(r));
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
    const slots = todaySlots(r, S.done);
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
  hooks.afterRender();
}


export const dayComplete = (r) => { const sl = todaySlots(r, S.done); return sl.length > 0 && sl.every((x) => x.done); };

// Per-time tick (unchanged behaviour). If it completes or un-completes the day,
// the card's spring check animates to match.
export function toggleSlot(r, date, time) {
  const before = dayComplete(r);
  const value = !isDone(S.done, r.id, date, time);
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
export const NAG_STEPS = [0, 5, 10, 15];
export function nagPill(r) {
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

export function toggleNote(r, on, check) {
  r.checked = on;
  touch(r);
  persist();
  setSpringCheck(check, on).then(() => render({ animated: false }));
}

// Whole-day check: ticks (or clears) all of today's times for this reminder.
export function toggleDay(r, on, check) {
  for (const x of todaySlots(r, S.done)) setDone(r.id, x.date, x.time, on);
  navigator.vibrate?.(on ? [12, 40, 18] : 0);
  sync();
  // Update the time pills and status right away, without replacing the animating check.
  const card = check.closest(".item");
  const slots = todaySlots(r, S.done);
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

export function setStackOpen(open) {
  stackOpen = open;
  $("#collapseBtn").hidden = !open || homeCount() < 2;
  layoutStack($("#list"), open || homeCount() < 2);
}

export function remove(r) {
  if (!confirm(`Delete “${r.text}”?`)) return;
  forget([r.id]);
  persist();
  render();
}

