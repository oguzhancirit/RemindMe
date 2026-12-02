import { nextOccurrence, isDue, localParts, addDays, addMonths, ymd, daysInMonth, pad } from "./schedule.js";

// ---------- state ----------
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const deviceId = LS.get("rm.deviceId", null) || (() => {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[b % 64]).join("");
  LS.set("rm.deviceId", id);
  return id;
})();

let reminders = LS.get("rm.reminders", []);
let server = { ok: false, vapidPublicKey: null };
let swReg = null;
let editingId = null;

const today = () => localParts(new Date(), TZ).date;
const draft = {
  times: ["09:00"],
  repeat: "daily",
  weekdays: [],
  monthDays: [],
  dates: [],
  duration: "month",
  startDate: today(),
  endDate: null,
};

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
  const s = start || today();
  const [y, m] = s.split("-").map(Number);
  switch (duration) {
    case "week": return addDays(s, 6);
    case "month": return addDays(addMonths(s, 1), -1);
    case "eom": return ymd(y, m, daysInMonth(y, m));
    case "year": return addDays(addMonths(s, 12), -1);
    case "eoy": return ymd(y, 12, 31);
    case "forever": return null;
    case "custom": return draft.endDate || addDays(addMonths(s, 1), -1);
  }
  return null;
}

// ---------- composer ----------
function renderTimes() {
  const box = $("#times"); box.replaceChildren();
  for (const t of [...draft.times].sort()) {
    box.append(el("span", { class: "chip" }, t,
      el("button", { type: "button", "aria-label": `Remove ${t}`, onclick: () => { draft.times = draft.times.filter((x) => x !== t); renderTimes(); } }, "×")));
  }
}

function renderDates() {
  const box = $("#dates"); box.replaceChildren();
  for (const d of [...draft.dates].sort()) {
    box.append(el("span", { class: "chip" }, fmtDate(d),
      el("button", { type: "button", "aria-label": `Remove ${d}`, onclick: () => { draft.dates = draft.dates.filter((x) => x !== d); renderDates(); } }, "×")));
  }
}

function renderRepeat() {
  for (const b of $("#repeat").children) b.classList.toggle("on", b.dataset.v === draft.repeat);
  for (const s of document.querySelectorAll(".sub")) s.hidden = s.dataset.for !== draft.repeat;
  $("#durationField").hidden = draft.repeat === "dates";
  for (const b of $("#weekdays").children) b.classList.toggle("on", draft.weekdays.includes(+b.dataset.v));
  for (const b of $("#monthDays").children) b.classList.toggle("on", draft.monthDays.includes(+b.dataset.v));
}

function renderDuration() {
  for (const b of $("#duration").children) b.classList.toggle("on", b.dataset.v === draft.duration);
  $("#startDate").value = draft.startDate;
  $("#endWrap").hidden = draft.duration !== "custom";
  const end = endDateFor(draft.duration, draft.startDate);
  if (draft.duration === "custom") $("#endDate").value = end;
  $("#durationHint").textContent = end ? `Runs ${fmtDate(draft.startDate)} → ${fmtDate(end)}` : `Runs from ${fmtDate(draft.startDate)}, no end date`;
}

function renderComposer() { renderTimes(); renderDates(); renderRepeat(); renderDuration(); }

function buildComposer() {
  // weekday toggles (Mon-first)
  for (const i of [1, 2, 3, 4, 5, 6, 0]) {
    $("#weekdays").append(el("button", { type: "button", "data-v": i, onclick: () => toggle(draft.weekdays, i) }, DOW[i].slice(0, 2)));
  }
  for (let d = 1; d <= 31; d++) {
    $("#monthDays").append(el("button", { type: "button", "data-v": d, onclick: () => toggle(draft.monthDays, d) }, String(d)));
  }
  function toggle(arr, v) { const i = arr.indexOf(v); i >= 0 ? arr.splice(i, 1) : arr.push(v); renderRepeat(); }

  $("#addTime").onclick = () => {
    const t = $("#timeInput").value;
    if (!t) return;
    if (!draft.times.includes(t)) draft.times.push(t);
    renderTimes();
  };
  for (const b of document.querySelectorAll("[data-preset]")) {
    b.onclick = () => { draft.times = b.dataset.preset === "3" ? ["09:00", "14:00", "20:00"] : ["09:00"]; renderTimes(); };
  }
  $("#addDate").onclick = () => {
    const d = $("#dateInput").value;
    if (!d) return;
    if (!draft.dates.includes(d)) draft.dates.push(d);
    renderDates();
  };
  $("#dateInput").value = today();
  $("#repeat").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { draft.repeat = v; renderRepeat(); } };
  $("#duration").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { draft.duration = v; renderDuration(); } };
  $("#startDate").onchange = (e) => { draft.startDate = e.target.value || today(); renderDuration(); };
  $("#endDate").onchange = (e) => { draft.endDate = e.target.value || null; renderDuration(); };
  $("#cancelEdit").onclick = resetComposer;
  $("#form").onsubmit = onSubmit;
}

function onSubmit(e) {
  e.preventDefault();
  const text = $("#text").value.trim();
  if (!text) return $("#text").focus();
  if (!draft.times.length) return toast("Add at least one time");
  if (draft.repeat === "weekly" && !draft.weekdays.length) return toast("Pick at least one weekday");
  if (draft.repeat === "monthly" && !draft.monthDays.length) return toast("Pick at least one day of the month");
  if (draft.repeat === "dates" && !draft.dates.length) return toast("Add at least one date");

  const isDates = draft.repeat === "dates";
  const rem = {
    id: editingId || crypto.randomUUID(),
    text,
    active: true,
    times: [...draft.times].sort(),
    repeat: draft.repeat,
    weekdays: [...draft.weekdays].sort(),
    monthDays: [...draft.monthDays].sort((a, b) => a - b),
    dates: [...draft.dates].sort(),
    startDate: isDates ? null : draft.startDate,
    endDate: isDates ? null : endDateFor(draft.duration, draft.startDate),
    duration: draft.duration,
    tz: TZ,
    createdAt: Date.now(),
  };
  if (rem.endDate && rem.startDate && rem.endDate < rem.startDate) return toast("End date is before start date");

  if (editingId) reminders = reminders.map((r) => (r.id === editingId ? { ...rem, createdAt: r.createdAt } : r));
  else reminders.unshift(rem);
  const wasEditing = !!editingId;
  resetComposer();
  save();
  const n = nextOccurrence(rem);
  toast(wasEditing ? "Reminder updated" : n ? `Set! Next: ${relDay(n.date)} at ${n.time}` : "Saved");
  if (window.Notification?.permission !== "granted") maybeAskPermission();
}

function resetComposer() {
  editingId = null;
  $("#text").value = "";
  Object.assign(draft, { times: ["09:00"], repeat: "daily", weekdays: [], monthDays: [], dates: [], duration: "month", startDate: today(), endDate: null });
  $("#formTitle").textContent = "What do you want to remember?";
  $("#submitBtn").textContent = "Remind me";
  $("#cancelEdit").hidden = true;
  renderComposer();
}

function edit(r) {
  editingId = r.id;
  $("#text").value = r.text;
  Object.assign(draft, {
    times: [...r.times], repeat: r.repeat, weekdays: [...(r.weekdays || [])], monthDays: [...(r.monthDays || [])],
    dates: [...(r.dates || [])], duration: r.duration || (r.endDate ? "custom" : "forever"),
    startDate: r.startDate || today(), endDate: r.endDate,
  });
  $("#formTitle").textContent = "Edit reminder";
  $("#submitBtn").textContent = "Save changes";
  $("#cancelEdit").hidden = false;
  renderComposer();
  scrollTo({ top: 0, behavior: "smooth" });
  $("#text").focus({ preventScroll: true });
}

// ---------- list ----------
function relDay(date) {
  const t = today();
  if (date === t) return "today";
  if (date === addDays(t, 1)) return "tomorrow";
  return fmtDate(date);
}

function describe(r) {
  const times = r.times.join(" · ");
  let when;
  switch (r.repeat) {
    case "daily": when = "Every day"; break;
    case "weekly": {
      const w = [...r.weekdays].sort();
      when = w.join() === "1,2,3,4,5" ? "Weekdays" : w.join() === "0,6" ? "Weekends" : w.length === 7 ? "Every day"
        : [1, 2, 3, 4, 5, 6, 0].filter((d) => w.includes(d)).map((d) => DOW[d]).join(", ");
      break;
    }
    case "monthly": when = `Monthly on ${r.monthDays.map((d) => d + ordinal(d)).join(", ")}`; break;
    case "dates": when = r.dates.length <= 3 ? r.dates.map(fmtDate).join(", ") : `${r.dates.length} dates`; break;
  }
  const until = r.repeat === "dates" ? "" : r.endDate ? ` · until ${fmtDate(r.endDate)}` : " · forever";
  return `${when} at ${times}${until}`;
}
const ordinal = (n) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");

const ICON_EDIT = '<svg viewBox="0 0 24 24" width="17" height="17"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25Zm17.7-10.2a1 1 0 0 0 0-1.42l-2.33-2.33a1 1 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.83-1.83Z"/></svg>';
const ICON_DEL = '<svg viewBox="0 0 24 24" width="17" height="17"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg>';

function render() {
  const list = $("#list");
  list.replaceChildren();
  $("#empty").hidden = reminders.length > 0;
  $("#count").textContent = reminders.length ? `${reminders.filter((r) => r.active).length} active` : "";

  for (const r of reminders) {
    const n = nextOccurrence(r);
    const editBtn = el("button", { "aria-label": "Edit", onclick: () => edit(r) }); editBtn.innerHTML = ICON_EDIT;
    const delBtn = el("button", { class: "del", "aria-label": "Delete", onclick: () => remove(r) }); delBtn.innerHTML = ICON_DEL;
    const sw = el("label", { class: "switch", "aria-label": "Active" },
      el("input", { type: "checkbox", ...(r.active ? { checked: true } : {}), onchange: (e) => { r.active = e.target.checked; save(); } }),
      el("span"));
    list.append(el("article", { class: `card item${r.active ? "" : " off"}` },
      el("div", { class: "dot" }),
      el("div", { class: "item-main" },
        el("div", { class: "item-text" }, r.text),
        el("div", { class: "item-meta" }, describe(r)),
        el("span", { class: "item-next" }, !r.active ? "Paused" : n ? `Next: ${relDay(n.date)}, ${n.time}` : "Finished")),
      el("div", { class: "item-side" }, sw, el("div", { class: "item-btns" }, editBtn, delBtn))));
  }
}

function remove(r) {
  if (!confirm(`Delete “${r.text}”?`)) return;
  reminders = reminders.filter((x) => x.id !== r.id);
  if (editingId === r.id) resetComposer();
  save();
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
      body: JSON.stringify({ subscription: sub ? sub.toJSON() : null, tz: TZ, reminders }),
    });
    LS.set("rm.lastSync", res.ok ? Date.now() : 0);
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
  ss.textContent = !server.ok ? "Offline mode (app must be open)" : last ? "Connected ✓" : "Not synced";
  ss.className = `status ${server.ok && last ? "good" : !server.ok ? "bad" : ""}`;
  $("#tzStatus").textContent = TZ;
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

// ---------- in-app alert ----------
let alertData = null, vibeTimer = null, audioCtx = null;

function beep() {
  if (!LS.get("rm.sound", true)) return;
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

function showAlert(data) {
  alertData = data;
  $("#alertText").textContent = data.body || "";
  $("#alert").hidden = false;
  const buzz = () => { navigator.vibrate?.([400, 150, 400, 150, 800]); beep(); };
  buzz();
  clearInterval(vibeTimer);
  let n = 0;
  vibeTimer = setInterval(() => { if (++n > 5) return clearInterval(vibeTimer); buzz(); }, 3000);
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
      body: JSON.stringify({ reminderId: data.reminderId, text: data.body, minutes }),
    }).catch(() => {});
  } else {
    setTimeout(() => fire({ title: "RemindMe · snoozed", body: data.body, reminderId: data.reminderId }), minutes * 60000);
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
  for (const r of reminders) {
    if (isDue(r, now)) {
      const k = firedKey(r, now);
      if (!fired.has(k)) { fired.add(k); fire({ title: "RemindMe", body: r.text, reminderId: r.id }); }
    }
  }
}

// ---------- boot ----------
async function boot() {
  buildComposer();
  renderComposer();
  render();

  $("#settingsBtn").onclick = () => { updateStatus(); $("#settings").showModal(); };
  $("#closeSettings").onclick = () => $("#settings").close();
  $("#settings").onclick = (e) => { if (e.target === $("#settings")) $("#settings").close(); };
  $("#enableNotif").onclick = enableNotifications;
  $("#testNotif").onclick = testNotification;
  $("#soundToggle").checked = LS.get("rm.sound", true);
  $("#soundToggle").onchange = (e) => LS.set("rm.sound", e.target.checked);
  $("#alertDone").onclick = closeAlert;
  $("#alertSnooze").onclick = () => { const d = alertData; closeAlert(); if (d) snooze(d); };

  if ("serviceWorker" in navigator) {
    try {
      swReg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      swReg = await navigator.serviceWorker.getRegistration();
    } catch (e) { console.warn("SW registration failed", e); }
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data?.type === "reminder" && document.visibilityState === "visible") showAlert(e.data.data);
    });
  }

  await loadConfig();
  updateStatus();
  doSync();

  navigator.clearAppBadge?.().catch(() => {});
  setInterval(localTick, 15000);
  setInterval(render, 60000); // keep "Next:" labels fresh
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { render(); navigator.clearAppBadge?.().catch(() => {}); } });
}

boot();

// expose for debugging in the console
window.remindme = { showAlert, reminders: () => reminders, deviceId };
