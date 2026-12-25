// Voice reminders: turns a spoken (or dictated) sentence into a reminder, in Turkish or English.
// The pattern is "day + time + name", in any order, e.g.
//   "Çarşamba için 16:50 iş toplantısı kaydet"   -> Wed, 16:50, "İş toplantısı"
//   "Yarın saat 9'da dişçi"                        -> tomorrow 09:00, "Dişçi"
//   "15 Ocak 14:00 Ali'nin doğum günü"            -> 15 Jan 14:00
//   "1 saat sonra çamaşırı as"                     -> in one hour
//   "Remind me tomorrow at 9 to call mom"         -> tomorrow 09:00, "Call mom"
//   "Every Monday at 7 pm gym"                    -> weekly on Monday 19:00
// parseSpoken(text, { tz, now }) -> { title, date, times, repeat, weekdays, found: {day, time} }
import { localParts, addDays, pad, daysInMonth } from "./schedule.js";

const TR_DAYS = [["pazartesi", 1], ["salı", 2], ["sali", 2], ["çarşamba", 3], ["carsamba", 3], ["perşembe", 4], ["persembe", 4], ["cumartesi", 6], ["cuma", 5], ["pazar", 0]];
const EN_DAYS = [["monday", 1], ["tuesday", 2], ["wednesday", 3], ["thursday", 4], ["friday", 5], ["saturday", 6], ["sunday", 0], ["mon", 1], ["tue", 2], ["tues", 2], ["wed", 3], ["thu", 4], ["thur", 4], ["thurs", 4], ["fri", 5], ["sat", 6], ["sun", 0]];
const TR_MONTHS = ["ocak", "şubat", "mart", "nisan", "mayıs", "haziran", "temmuz", "ağustos", "eylül", "ekim", "kasım", "aralık"];
const TR_MONTHS_ASCII = ["ocak", "subat", "mart", "nisan", "mayis", "haziran", "temmuz", "agustos", "eylul", "ekim", "kasim", "aralik"];
const EN_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const NUM_WORDS = { bir: 1, iki: 2, üç: 3, dört: 4, beş: 5, altı: 6, yedi: 7, sekiz: 8, dokuz: 9, on: 10, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
// Command words: never part of the name, removed wherever they are.
const COMMAND = new Set([
  "kaydet", "kaydeder", "kaydedin", "hatırlat", "hatırlatır", "hatırlatıcı", "hatırlatıcısı", "hatırlatma", "hatırlatmasını",
  "ekle", "oluştur", "kur", "lütfen", "remind", "reminder", "save", "add", "create", "set", "please",
]);
// Linking words: removed only at the start or end of the name ("take out the trash" keeps "the").
const EDGE = new Set([
  "için", "diye", "olarak", "adıyla", "isimli", "adında", "bana", "beni", "saat", "saatte", "tarihinde", "tarihine", "de", "da", "te", "ta", "ve",
  "me", "to", "a", "for", "on", "at", "the", "called", "named", "about", "and", "of", "in",
]);

function tokenize(text) {
  const out = [];
  const re = /[^\s,;!?]+/g;
  let m;
  while ((m = re.exec(text))) {
    const raw = m[0].replace(/[.]+$/, (x) => (/\d[.:]\d/.test(m[0]) ? x : ""));
    if (!raw) continue;
    out.push({ raw, norm: raw.toLocaleLowerCase("tr").replace(/[’`]/g, "'"), used: false });
  }
  return out;
}

// "16:50", "16.50", "4'te", "21'de", "9", "8am", "7pm", "1st", "15'inde"
const NUM_RE = /^(\d{1,2})(?:[:.](\d{2}))?(?:'?([a-zçğıöşü]*))$/;
const numOf = (t) => {
  if (!t) return null;
  const m = NUM_RE.exec(t.norm);
  if (m) return { n: Number(m[1]), mm: m[2] != null ? Number(m[2]) : null, suf: m[3] || "" };
  if (NUM_WORDS[t.norm] != null) return { n: NUM_WORDS[t.norm], mm: null, suf: "", word: true };
  return null;
};
const LOC = /^(d|t)[ae]$|^(d|t)[ae]n$/;          // 'de 'da 'te 'ta (+'den/'dan)
const ORD = /^(st|nd|rd|th|i|ı|u|ü|si|sı|inde|ında|unda|ünde|nde|nda|ne|na|ine|ına|ünde)$/;

function dayOf(name) {
  const tr = TR_DAYS.find(([d]) => name.startsWith(d));
  if (tr) return tr[1];
  const en = EN_DAYS.find(([d]) => name === d || name === d + "s" || name === d + "'s");
  return en ? en[1] : null;
}
function monthOf(name) {
  let i = TR_MONTHS.findIndex((mo) => name.startsWith(mo));
  if (i < 0) i = TR_MONTHS_ASCII.findIndex((mo) => name.startsWith(mo));
  if (i < 0) i = EN_MONTHS.findIndex((mo) => name === mo || (name.length >= 3 && mo.startsWith(name)));
  return i >= 0 ? i + 1 : null;
}

export function parseSpoken(input, { tz = "UTC", now = new Date() } = {}) {
  const toks = tokenize(input);
  const n = toks.length;
  const w = (i) => toks[i]?.norm ?? "";
  const use = (...ts) => ts.forEach((t) => t && (t.used = true));
  const lp = localParts(now, tz);
  const res = { title: "", date: null, times: [], repeat: null, weekdays: [], found: { day: false, time: false } };
  let weekdayRef = null, nextWeek = false;

  // ---- relative: "1 saat sonra", "yarım saat sonra", "30 dakika sonra", "in 2 hours", "in 30 minutes"
  for (let i = 0; i < n; i++) {
    let mins = null, span = [];
    if (w(i) === "yarım" && /^saat/.test(w(i + 1))) { mins = 30; span = [i, i + 1]; }
    else if (w(i) === "half" && /^(an?|hour)$/.test(w(i + 1))) { mins = 30; span = w(i + 1) === "hour" ? [i, i + 1] : [i, i + 1, i + 2]; }
    else {
      const q = numOf(toks[i]);
      if (q && q.mm == null && /^(saat|hours?|hrs?)$/.test(w(i + 1))) { mins = q.n * 60; span = [i, i + 1]; }
      else if (q && q.mm == null && /^(dakika|dk|minutes?|mins?)$/.test(w(i + 1))) { mins = q.n; span = [i, i + 1]; }
    }
    if (mins == null) continue;
    const last = span[span.length - 1];
    if (/^(sonra|later)$/.test(w(last + 1)) || w(i - 1) === "in") {
      if (/^(sonra|later)$/.test(w(last + 1))) span.push(last + 1);
      if (w(i - 1) === "in") span.push(i - 1);
      span.forEach((k) => use(toks[k]));
      const at = localParts(new Date(now.getTime() + mins * 60000), tz);
      res.date = at.date; res.times = [at.time];
      res.found.day = res.found.time = true;
      break;
    }
  }

  // ---- repeat words: "her gün", "every day", "daily", "her çarşamba", "every monday"
  for (let i = 0; i < n; i++) {
    if ((w(i) === "her" || w(i) === "every") && /^(gün|day)$/.test(w(i + 1))) { use(toks[i], toks[i + 1]); res.repeat = "daily"; }
    else if (/^(hergün|daily|everyday)$/.test(w(i))) { use(toks[i]); res.repeat = "daily"; }
    else if ((w(i) === "her" || w(i) === "every") && dayOf(w(i + 1)) != null) {
      use(toks[i], toks[i + 1]); res.repeat = "weekly"; res.weekdays.push(dayOf(w(i + 1)));
    }
  }

  // ---- day words
  for (let i = 0; i < n; i++) {
    if (res.found.day) break;
    const t = w(i);
    if (/^(bugün|bugun|today|tonight)$/.test(t)) { use(toks[i]); res.date = lp.date; res.found.day = true; if (t === "tonight") res.tonight = true; }
    else if (/^(öbür|obur)$/.test(t) && /^gün/.test(w(i + 1))) { use(toks[i], toks[i + 1]); res.date = addDays(lp.date, 2); res.found.day = true; }
    else if (/^(yarından|yarindan)$/.test(t) && /^sonra/.test(w(i + 1))) { use(toks[i], toks[i + 1]); res.date = addDays(lp.date, 2); res.found.day = true; }
    else if (t === "day" && w(i + 1) === "after" && w(i + 2) === "tomorrow") { use(toks[i], toks[i + 1], toks[i + 2]); if (w(i - 1) === "the") use(toks[i - 1]); res.date = addDays(lp.date, 2); res.found.day = true; }
    else if (/^(yarın|yarin|tomorrow)/.test(t)) { use(toks[i]); res.date = addDays(lp.date, 1); res.found.day = true; }
  }
  // "3 gün sonra", "in 3 days"
  for (let i = 0; i < n && !res.found.day; i++) {
    const q = numOf(toks[i]);
    if (q && q.mm == null && /^(gün|days?)$/.test(w(i + 1)) && (/^sonra/.test(w(i + 2)) || w(i - 1) === "in")) {
      use(toks[i], toks[i + 1]);
      if (/^sonra/.test(w(i + 2))) use(toks[i + 2]);
      if (w(i - 1) === "in") use(toks[i - 1]);
      res.date = addDays(lp.date, q.n); res.found.day = true;
    }
  }
  // "15 Aralık", "15 aralıkta", "December 15", "Dec 15th", "15 of december"
  for (let i = 0; i < n && !res.found.day; i++) {
    const mo = monthOf(w(i));
    if (!mo) continue;
    let day = null, k = null;
    const before = numOf(toks[i - 1]), before2 = numOf(toks[i - 2]);
    const after = numOf(toks[i + 1]);
    if (before && !before.word && before.mm == null && before.n >= 1 && before.n <= 31 && (before.suf === "" || ORD.test(before.suf))) { day = before.n; k = i - 1; }
    else if (w(i - 1) === "of" && before2 && before2.n <= 31) { day = before2.n; k = i - 2; use(toks[i - 1]); }
    else if (after && !after.word && after.mm == null && after.n >= 1 && after.n <= 31 && (after.suf === "" || ORD.test(after.suf))) { day = after.n; k = i + 1; }
    if (!day) continue;
    use(toks[i], toks[k]);
    let y = lp.y;
    const ymdOf = (yy) => `${yy}-${pad(mo)}-${pad(Math.min(day, daysInMonth(yy, mo)))}`;
    if (ymdOf(y) < lp.date) y += 1; // a date that has passed this year means next year
    res.date = ymdOf(y); res.found.day = true;
  }
  // "15.12", "15/12", "15/12/2027"
  for (let i = 0; i < n && !res.found.day; i++) {
    const m = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/.exec(w(i));
    if (!m) continue;
    const [d, mo] = [Number(m[1]), Number(m[2])];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
    // "16.50" is a time, not 16 Dec... only treat as a date if the second part is a month and no ':'-time pattern fits better
    if (Number(m[2]) > 12 || /^(saat|at)$/.test(w(i - 1))) continue;
    let y = m[3] ? Number(m[3].length === 2 ? "20" + m[3] : m[3]) : lp.y;
    const date = `${y}-${pad(mo)}-${pad(Math.min(d, daysInMonth(y, mo)))}`;
    if (!m[3] && date < lp.date) y += 1;
    use(toks[i]);
    res.date = `${y}-${pad(mo)}-${pad(Math.min(d, daysInMonth(y, mo)))}`; res.found.day = true;
  }
  // weekday names: "çarşamba", "çarşamba için", "çarşambaya", "on wednesday", "next friday", "haftaya cuma"
  for (let i = 0; i < n && !res.found.day && res.repeat !== "weekly"; i++) {
    const d = dayOf(w(i));
    if (d == null) continue;
    use(toks[i]);
    if (/^(haftaya|next)$/.test(w(i - 1))) { use(toks[i - 1]); nextWeek = true; }
    if (/^günü$/.test(w(i + 1))) use(toks[i + 1]);
    weekdayRef = d; res.found.day = true;
  }

  // ---- times: "16:50", "16.50", "saat 9", "9'da", "akşam 7", "sabah 8:30", "4 buçukta", "7 pm", "at 4", "noon"
  if (!res.times.length) {
    let period = null;
    for (let i = 0; i < n; i++) {
      if (toks[i].used) continue;
      const t = w(i);
      if (/^(sabah|sabahleyin|morning)$/.test(t)) { period = "am"; use(toks[i]); continue; }
      if (/^(akşam|aksam|akşamüstü|evening|tonight)$/.test(t)) { period = "pm"; use(toks[i]); continue; }
      if (/^(öğleden|ogleden)$/.test(t) && /^sonra/.test(w(i + 1))) { period = "pm"; use(toks[i], toks[i + 1]); continue; }
      if (/^(gece|night)$/.test(t)) { period = "night"; use(toks[i]); continue; }
      if (/^(öğlen|öğle|oglen|ogle|noon|midday)$/.test(t)) { use(toks[i]); if (!numOf(toks[i + 1])) res.times.push("12:00"); period = "noon"; continue; }
      if (t === "afternoon") { period = "pm"; use(toks[i]); if (w(i - 1) === "in" || w(i - 1) === "the") use(toks[i - 1]); continue; }
      const q = numOf(toks[i]);
      if (!q || q.word) continue;
      // "16 50" (speech engines often drop the colon): two numbers, the second a minute
      const q2 = numOf(toks[i + 1]);
      let h = q.n, mm = q.mm;
      let ap = /^(am|a)$/.test(q.suf) ? "am" : /^(pm|p)$/.test(q.suf) ? "pm" : null;
      let span = [i];
      if (mm == null && q2 && !q2.word && q2.mm == null && q2.n >= 0 && q2.n <= 59 && h <= 23 && String(toks[i + 1].raw).length === 2) { mm = q2.n; span.push(i + 1); }
      if (/^(buçuk|bucuk|buçukta|bucukta)/.test(w(i + 1))) { mm = 30; span.push(i + 1); }
      if (/^(am|pm|a\.m|p\.m)$/.test(w(span[span.length - 1] + 1))) { ap = w(span[span.length - 1] + 1).startsWith("a") ? "am" : "pm"; span.push(span[span.length - 1] + 1); }
      const sig = mm != null || LOC.test(q.suf) || ap || /^(saat|at|@)$/.test(w(i - 1)) || period != null || /^(buçuk|bucuk)/.test(w(i + 1));
      if (!sig) continue;
      if (h > 23 || (mm ?? 0) > 59) continue;
      if (/^(saat|at|@)$/.test(w(i - 1))) use(toks[i - 1]);
      span.forEach((k) => use(toks[k]));
      mm = mm ?? 0;
      if (ap === "pm" && h < 12) h += 12;
      else if (ap === "am" && h === 12) h = 0;
      else if (!ap && period === "pm" && h < 12) h += 12;
      else if (!ap && period === "night" && h >= 6 && h < 12) h += 12;
      else if (!ap && period === "noon" && h < 6) h += 12;
      else if (!ap && !period && h >= 1 && h <= 7 && q.mm == null) h += 12; // "saat 4'te toplantı" means 16:00
      res.times.push(`${pad(h)}:${pad(mm)}`);
    }
    res.times = [...new Set(res.times)].sort();
    if (res.times.length) res.found.time = true;
  }

  // ---- resolve a weekday to a date: the next one ahead (today only if its time is still ahead)
  if (weekdayRef != null) {
    let d = (weekdayRef - lp.dow + 7) % 7;
    if (d === 0 && !(res.times.length && res.times.some((x) => x > lp.time))) d = 7;
    if (nextWeek && d < 7) d += 7;
    res.date = addDays(lp.date, d);
  }
  if (res.repeat === "weekly" && !res.date) {
    let d = (res.weekdays[0] - lp.dow + 7) % 7;
    if (d === 0 && !(res.times.length && res.times.some((x) => x > lp.time))) d = 7;
    res.date = addDays(lp.date, d);
  }
  if (!res.date && res.times.length) { // time only: today if still ahead, else tomorrow
    res.date = res.times.some((x) => x > lp.time) ? lp.date : addDays(lp.date, 1);
  }

  // ---- the name: whatever is left, without the command words
  const kept = toks.filter((t) => !t.used && !COMMAND.has(t.norm));
  while (kept.length && EDGE.has(kept[0].norm)) kept.shift();
  while (kept.length && EDGE.has(kept[kept.length - 1].norm)) kept.pop();
  const title = kept.map((t) => t.raw.replace(/^['"]|['"]$/g, "")).join(" ").replace(/\s+/g, " ").trim();
  res.title = title ? title.charAt(0).toLocaleUpperCase("tr") + title.slice(1) : "";
  return res;
}
