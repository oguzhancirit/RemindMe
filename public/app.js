// RemindMe — boot, screens and background effects.
import { alertData, closeAlert, enableNotifications, localTick, maybeAskPermission, showAlert, snooze, testNotification, updateStatus } from "./alerts.js";
import { initCalendar } from "./calendar.js";
import { HEADLINE, buildComposer, pb, renderComposer } from "./composer.js";
import { bump, layoutStack, setTab, typeText } from "./fx.js";
import { mountHoloMosaic } from "./holo-mosaic.js";
import { mountLineSpiral } from "./line-spiral.js";
import { homeCount, openFolder, render, setStackOpen, stackOpen, toggleSlot } from "./list.js";
import { EVENT_DAY } from "./schedule.js";
import { initSettingsExtras } from "./settings.js";
import { S, TZ, cleanupFinished, hooks, doSync, forget, loadConfig, newId, persist, setDone, sync, touch } from "./state.js";
import { $, toast } from "./ui.js";
import { animate } from "./vendor/motion.js";

let spiral = null;


let calendar = null;
let screen = "home";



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


// ---------- boot ----------
async function boot() {
  // state.js stays free of UI imports; it calls back into the UI through these.
  hooks.render = render;
  hooks.updateStatus = updateStatus;
  hooks.afterRender = () => { if (screen === "cal") calendar?.refresh(); };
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
    getReminders: () => S.reminders,
    getDone: () => S.done,
    tz: TZ,
    onToggleSlot: (r, date, time) => toggleSlot(r, date, time),
    onAddEvent: (ev) => {
      S.reminders.push(touch({ ...ev, id: newId(), active: true, createdAt: Date.now() }));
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
      S.swReg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      S.swReg = await navigator.serviceWorker.getRegistration();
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
window.remindme = { showAlert, reminders: () => S.reminders, get deviceId() { return S.deviceId; } };
