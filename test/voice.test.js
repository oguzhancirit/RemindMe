import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSpoken } from "../public/voice.js";

// Friday 25 Dec 2026, 10:15 in Istanbul
const opt = { tz: "Europe/Istanbul", now: new Date("2026-12-25T07:15:00Z") };
const P = (s) => parseSpoken(s, opt);
const pick = (r) => ({ title: r.title, date: r.date, times: r.times, repeat: r.repeat });

const cases = [
  // the user's own example
  ["Çarşamba için 16:50 iş toplantısı kaydet", { title: "İş toplantısı", date: "2026-12-30", times: ["16:50"], repeat: null }],
  ["Çarşamba 16.50 iş toplantısı", { title: "İş toplantısı", date: "2026-12-30", times: ["16:50"], repeat: null }],
  ["çarşamba 16 50 iş toplantısı kaydet", { title: "İş toplantısı", date: "2026-12-30", times: ["16:50"], repeat: null }],
  ["Yarın saat 9'da dişçi", { title: "Dişçi", date: "2026-12-26", times: ["09:00"], repeat: null }],
  ["yarın sabah 8:30 ilaç iç", { title: "İlaç iç", date: "2026-12-26", times: ["08:30"], repeat: null }],
  ["Bugün akşam 7'de annemi ara", { title: "Annemi ara", date: "2026-12-25", times: ["19:00"], repeat: null }],
  ["15 Ocak 14:00 Ali'nin doğum günü", { title: "Ali'nin doğum günü", date: "2027-01-15", times: ["14:00"], repeat: null }],
  ["3 gün sonra saat 4'te kargo", { title: "Kargo", date: "2026-12-28", times: ["16:00"], repeat: null }],
  ["1 saat sonra çamaşırı as", { title: "Çamaşırı as", date: "2026-12-25", times: ["11:15"], repeat: null }],
  ["yarım saat sonra fırını kapat", { title: "Fırını kapat", date: "2026-12-25", times: ["10:45"], repeat: null }],
  ["haftaya cuma 10:00 sunum hatırlat", { title: "Sunum", date: "2027-01-01", times: ["10:00"], repeat: null }],
  ["cuma 9 buçukta kahvaltı", { title: "Kahvaltı", date: "2027-01-01", times: ["09:30"], repeat: null }],
  ["Her pazartesi saat 7 spor", { title: "Spor", date: "2026-12-28", times: ["19:00"], repeat: "weekly" }],
  ["her gün 9'da vitamin", { title: "Vitamin", date: "2026-12-26", times: ["09:00"], repeat: "daily" }],
  ["öbür gün öğlen faturayı öde", { title: "Faturayı öde", date: "2026-12-27", times: ["12:00"], repeat: null }],
  // English
  ["Remind me tomorrow at 9 to call mom", { title: "Call mom", date: "2026-12-26", times: ["09:00"], repeat: null }],
  ["Wednesday 4:50 pm work meeting", { title: "Work meeting", date: "2026-12-30", times: ["16:50"], repeat: null }],
  ["Save a reminder for next Friday at 10 am called team review", { title: "Team review", date: "2027-01-01", times: ["10:00"], repeat: null }],
  ["Dentist on January 15th at 2 pm", { title: "Dentist", date: "2027-01-15", times: ["14:00"], repeat: null }],
  ["in 30 minutes take out the trash", { title: "Take out the trash", date: "2026-12-25", times: ["10:45"], repeat: null }],
  ["every monday at 7 pm gym", { title: "Gym", date: "2026-12-28", times: ["19:00"], repeat: "weekly" }],
  ["Today at noon lunch with Deniz", { title: "Lunch with Deniz", date: "2026-12-25", times: ["12:00"], repeat: null }],
  // only a day, or only a name: the sheet opens to fill in the rest
  ["Cuma günü kuaför", { title: "Kuaför", date: "2027-01-01", times: [], repeat: null }],
  ["Ekmek al", { title: "Ekmek al", date: null, times: [], repeat: null }],
  // today's weekday: today if the time is still ahead, else next week
  ["cuma 18:00 sinema", { title: "Sinema", date: "2026-12-25", times: ["18:00"], repeat: null }],
  ["cuma 08:00 koşu", { title: "Koşu", date: "2027-01-01", times: ["08:00"], repeat: null }],
];
for (const [input, want] of cases) test(input, () => assert.deepEqual(pick(P(input)), want));

// "haftaya" on another weekday: the Friday of next week, not this week
test("haftaya cuma on a Monday", () => {
  const r = parseSpoken("haftaya cuma 10:00 sunum", { tz: "Europe/Istanbul", now: new Date("2026-12-28T07:00:00Z") });
  assert.equal(r.date, "2027-01-08");
});
