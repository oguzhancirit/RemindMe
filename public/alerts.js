// Notification permission, the in-app alert, snooze and the local fallback scheduler.
import { FOLLOW_UP_MINUTES, alertPhrase, dueEventAlert, isDone, isDue, isEvent, localParts } from "./schedule.js";
import { LS, S, doSync } from "./state.js";
import { $, isIOS, isStandalone, toast } from "./ui.js";
import { folderError, folderLib } from "./list.js";

export async function enableNotifications() {
  if (!("Notification" in window)) {
    toast(isIOS && !isStandalone ? "First add RemindMe to your Home Screen" : "Notifications aren't supported here");
    return;
  }
  const p = await Notification.requestPermission();
  if (p === "granted") {
    await doSync();
    toast(S.server.ok ? "Notifications on ✓" : "Notifications on (app must stay open: server not configured)");
  } else {
    toast("Notifications blocked. Enable them in your phone's settings.");
  }
  updateStatus();
}

export function maybeAskPermission() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  enableNotifications();
}

export async function testNotification() {
  if (window.Notification?.permission !== "granted") return enableNotifications();
  if (S.server.ok) {
    await doSync();
    const res = await fetch(`/api/test/${S.deviceId}`, { method: "POST" }).catch(() => null);
    toast(res?.ok ? "Test sent — lock your phone to see it" : "Test failed. Try enabling notifications again.");
  } else {
    S.swReg?.active?.postMessage({ type: "local-notify", data: { title: "RemindMe", body: "Notifications are working 🎉", test: true } });
  }
}

export function updateStatus() {
  const perm = "Notification" in window ? Notification.permission : "unsupported";
  const ns = $("#notifStatus");
  ns.textContent = { granted: "On", denied: "Blocked", default: "Off", unsupported: isIOS && !isStandalone ? "Add to Home Screen first" : "Not supported" }[perm];
  ns.className = `status ${perm === "granted" ? "good" : perm === "denied" ? "bad" : ""}`;
  const ss = $("#syncStatus");
  const last = LS.get("rm.lastSync", 0);
  ss.textContent = !S.server.ok ? "Not reachable" : last ? "Connected ✓" : "Not synced";
  ss.className = `status ${S.server.ok && last ? "good" : !S.server.ok ? "bad" : ""}`;
  $("#enableNotif").hidden = perm === "granted";
  // Only shown when the folder library failed to load (helps tell what went wrong).
  $("#folderRow").hidden = !!folderLib || !folderError;
  if (folderError && !folderLib) $("#folderStatus").textContent = `Not loaded: ${folderError.slice(0, 80)}`;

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
  } else if (perm === "granted" && !S.server.ok) {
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
export let alertData = null, vibeTimer = null, audioCtx = null;

export function beep() {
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

export function showAlert(data, { quiet = false } = {}) {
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

export function closeAlert() {
  $("#alert").hidden = true;
  clearInterval(vibeTimer);
  navigator.vibrate?.(0);
  navigator.clearAppBadge?.().catch(() => {});
}

export async function snooze(data, minutes = 10) {
  if (S.server.ok) {
    await fetch(`/api/snooze/${S.deviceId}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ reminderId: data.reminderId, text: data.body, minutes, slot: data.slot }),
    }).catch(() => {});
  } else {
    setTimeout(() => {
      if (data.slot && isDone(S.done, data.reminderId, data.slot.date, data.slot.time)) return;
      fire({ title: "RemindMe · snoozed", body: data.body, reminderId: data.reminderId, slot: data.slot });
    }, minutes * 60000);
  }
  toast(`Snoozed for ${minutes} min`);
}

// Fires a reminder locally (used only when there is no push server).
export function fire(data) {
  if (window.Notification?.permission === "granted" && S.swReg?.active) {
    S.swReg.active.postMessage({ type: "local-notify", data }); // SW notifies + posts back to show the alert
  } else {
    showAlert(data);
  }
}

// Local fallback scheduler: checks every 15 s while the app is open.
export const firedKey = (r, d) => `${r.id}@${localParts(d, r.tz).date} ${localParts(d, r.tz).time}`;
export const fired = new Set();
export function localTick() {
  if (S.server.ok && window.Notification?.permission === "granted") return; // the server handles it
  const now = new Date();
  const later = new Date(now.getTime() - FOLLOW_UP_MINUTES * 60000);
  for (const r of S.reminders) {
    if (isEvent(r)) {
      const hit = dueEventAlert(r, now);
      const k = hit && `ev:${r.id}@${hit.date}-${hit.minutesBefore}@${localParts(now, r.tz).time}`;
      if (hit && !fired.has(k)) { fired.add(k); fire({ title: "RemindMe · calendar", body: `${r.text} · ${alertPhrase(hit.minutesBefore)}`, reminderId: r.id }); }
      continue;
    }
    if (isDue(r, now)) {
      const lp = localParts(now, r.tz), k = firedKey(r, now);
      if (!fired.has(k) && !isDone(S.done, r.id, lp.date, lp.time)) {
        fired.add(k);
        fire({ title: "RemindMe", body: r.text, reminderId: r.id, slot: { date: lp.date, time: lp.time } });
      }
    }
    if (isDue(r, later)) {
      const lp = localParts(later, r.tz), k = "fu:" + firedKey(r, later);
      if (!fired.has(k) && !isDone(S.done, r.id, lp.date, lp.time)) {
        fired.add(k);
        fire({ title: `Still not done · ${lp.time}`, body: r.text, reminderId: r.id, slot: { date: lp.date, time: lp.time }, followUp: true });
      }
    }
  }
}

