// DOM helpers, formatting and the toast.
import { addDays } from "./schedule.js";
import { today } from "./state.js";

export const $ = (s) => document.querySelector(s);
export const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
};
export const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDate = (s) => { const [y, m, d] = s.split("-").map(Number); return `${d} ${MON[m - 1]}${y !== new Date().getFullYear() ? " " + y : ""}`; };
export const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

export function toast(msg, ms = 2600, action = null) {
  const t = $("#toast"), b = $("#toastAction");
  $("#toastText").textContent = msg;
  b.hidden = !action;
  if (action) { b.textContent = action.label; b.onclick = () => { t.hidden = true; action.run(); }; }
  t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), action ? Math.max(ms, 6000) : ms);
}


export const DOW_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const dowOf = (date) => { const [y, m, d] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
export const dayLabel = (date) => {
  const r = relDay(date);
  if (r === "today") return "Today";
  if (r === "tomorrow") return "Tomorrow";
  const [, m, d] = date.split("-").map(Number);
  return `${DOW_FULL[dowOf(date)].slice(0, 3)}, ${d} ${MON[m - 1]}`;
};


export function relDay(date) {
  const t = today();
  if (date === t) return "today";
  if (date === addDays(t, 1)) return "tomorrow";
  return fmtDate(date);
}

export function describe(r) {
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
export const ordinal = (n) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");

