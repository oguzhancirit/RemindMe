// The voice reminder sheet (speech recognition or keyboard dictation).
import { applyParsed, missing, openSheet, submitReminder } from "./composer.js";
import { render } from "./list.js";
import { LS, TZ, forget, persist } from "./state.js";
import { $, DOW, dayLabel, el, toast } from "./ui.js";
import { parseSpoken } from "./voice.js";

// ---------- voice reminders ----------
export const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export let voiceLang = LS.get("rm.voiceLang", (navigator.language || "en").toLowerCase().startsWith("tr") ? "tr-TR" : "en-US");
export let rec = null, listening = false, voiceHeard = "";
export const EXAMPLES = {
  "tr-TR": "Örnek: “Çarşamba 16:50 iş toplantısı kaydet” · “Yarın saat 9'da dişçi” · “1 saat sonra çamaşırı as” · “Her pazartesi akşam 7 spor”",
  "en-US": "Try: “Wednesday at 4:50 pm work meeting” · “Remind me tomorrow at 9 to call mom” · “In 30 minutes take out the trash”",
};

export function openVoice() {
  $("#vsText").value = "";
  voiceHeard = "";
  paintVoice();
  $("#voiceSheet").showModal();
  if (SR) startListening();
  else voiceFallback("Voice input isn’t available here. Tap the box and use the 🎤 on your keyboard.");
}
export function closeVoice() { stopListening(); $("#voiceSheet").close(); }
export function voiceFallback(msg) {
  $("#vsStatus").textContent = msg;
  $("#vsMic").classList.remove("on");
  setTimeout(() => $("#vsText").focus(), 150);
}

export function startListening() {
  if (!SR) return voiceFallback("Voice input isn’t available here. Tap the box and use the 🎤 on your keyboard.");
  try {
    rec = new SR();
    rec.lang = voiceLang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let text = "";
      for (const r of e.results) text += r[0].transcript;
      $("#vsText").value = text;
      paintVoice();
      if (e.results[e.results.length - 1].isFinal) voiceHeard = text;
    };
    rec.onerror = (e) => {
      listening = false;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") voiceFallback("Microphone access is off for RemindMe. Use the 🎤 on your keyboard instead, or allow it in Settings.");
      else if (e.error === "no-speech") voiceFallback("Didn’t catch that — tap the microphone and try again.");
      else voiceFallback("Voice input stopped. Tap the microphone to try again, or type it.");
    };
    rec.onend = () => {
      listening = false;
      $("#vsMic").classList.remove("on");
      const text = ($("#vsText").value || voiceHeard).trim();
      if (!text) { if (!$("#vsStatus").textContent.startsWith("Mic") && !$("#vsStatus").textContent.startsWith("Didn")) $("#vsStatus").textContent = "Tap the microphone and speak"; return; }
      $("#vsStatus").textContent = "Got it";
      // a complete sentence (name + time) is created right away, with Undo
      const r = parseSpoken(text, { tz: TZ });
      if (r.title && r.times.length) createFromVoice(text);
    };
    rec.start();
    listening = true;
    $("#vsMic").classList.add("on");
    $("#vsStatus").textContent = voiceLang === "tr-TR" ? "Dinliyorum… gün, saat ve adını söyle" : "Listening… say the day, time and name";
  } catch { voiceFallback("Voice input isn’t available here. Tap the box and use the 🎤 on your keyboard."); }
}
export function stopListening() { try { rec?.abort(); } catch {} listening = false; $("#vsMic").classList.remove("on"); }

export function paintVoice() {
  $("#vsLang").textContent = voiceLang === "tr-TR" ? "TR" : "EN";
  $("#vsExamples").textContent = EXAMPLES[voiceLang];
  const text = $("#vsText").value.trim();
  const r = text ? parseSpoken(text, { tz: TZ }) : null;
  const chip = (label, value, ok) => el("div", { class: `vs-chip${ok ? "" : " missing"}` }, el("span", {}, label), el("b", {}, value));
  $("#vsPreview").replaceChildren(...(r ? [
    chip("Name", r.title || "—", !!r.title),
    chip("Day", r.date ? dayLabel(r.date) : "Today", true),
    chip("Time", r.times.length ? r.times.join(", ") : "Not heard", r.times.length > 0),
    ...(r.repeat ? [chip("Repeat", r.repeat === "daily" ? "Every day" : `Every ${r.weekdays.map((d) => DOW[d]).join(", ")}`, true)] : []),
  ] : []));
  $("#vsSave").disabled = !r?.title;
  $("#vsSave").textContent = r && r.title && !r.times.length ? "Pick a time…" : "Create reminder";
}

export function createFromVoice(text) {
  const r = parseSpoken(text, { tz: TZ });
  if (!r.title) return;
  applyParsed(r);
  closeVoice();
  // no time heard: open the sheet on the time wheel (day and name already filled in)
  if (!r.times.length || missing()) { openSheet(r.times.length ? "day" : "time"); return; }
  submitReminder({
    onSaved: (rem) => toast(`Added “${rem.text}” · ${dayLabel(rem.dates?.[0] || rem.startDate)} ${rem.times.join(", ")}`, 6000, {
      label: "Undo",
      run: () => { forget([rem.id]); persist(); render({ animated: false }); toast("Removed"); },
    }),
  });
}

// Wires the voice sheet's buttons (called once from buildComposer).
export function bindVoice() {
  $("#micBtn").addEventListener("click", openVoice);
  $("#vsCancel").onclick = closeVoice;
  $("#voiceSheet").addEventListener("click", (e) => { if (e.target === $("#voiceSheet")) closeVoice(); });
  $("#vsMic").onclick = () => (listening ? stopListening() : startListening());
  $("#vsLang").onclick = () => {
    voiceLang = voiceLang === "tr-TR" ? "en-US" : "tr-TR";
    LS.set("rm.voiceLang", voiceLang);
    paintVoice();
    if (listening) { stopListening(); startListening(); }
  };
  $("#vsText").addEventListener("input", paintVoice);
  $("#vsSave").onclick = () => createFromVoice($("#vsText").value);
}
