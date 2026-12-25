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
// One voice sheet opening saves at most one reminder. iPhone fires "end" again when a
// finished recognizer is stopped, which used to save the same sentence several times.
let saved = false;
export const EXAMPLES = {
  "tr-TR": "Örnek: “Çarşamba 16:50 iş toplantısı kaydet” · “Yarın saat 9'da dişçi” · “1 saat sonra çamaşırı as” · “Her pazartesi akşam 7 spor”",
  "en-US": "Try: “Wednesday at 4:50 pm work meeting” · “Remind me tomorrow at 9 to call mom” · “In 30 minutes take out the trash”",
};

export function openVoice() {
  $("#vsText").value = "";
  voiceHeard = "";
  saved = false;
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
  stopListening(); // never two recognizers at once
  try {
    const me = new SR();
    rec = me;
    me.lang = voiceLang;
    me.interimResults = true;
    me.continuous = false;
    me.maxAlternatives = 1;
    me.onresult = (e) => {
      if (rec !== me) return;
      let text = "";
      for (const r of e.results) text += r[0].transcript;
      $("#vsText").value = text;
      paintVoice();
      if (e.results[e.results.length - 1].isFinal) voiceHeard = text;
    };
    me.onerror = (e) => {
      if (rec !== me) return;
      listening = false;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") voiceFallback("Microphone access is off for RemindMe. Use the 🎤 on your keyboard instead, or allow it in Settings.");
      else if (e.error === "no-speech") voiceFallback("Didn’t catch that — tap the microphone and try again.");
      else voiceFallback("Voice input stopped. Tap the microphone to try again, or type it.");
    };
    me.onend = () => {
      if (rec !== me) return; // a recognizer we stopped: ignore its late events
      rec = null;
      listening = false;
      $("#vsMic").classList.remove("on");
      const text = ($("#vsText").value || voiceHeard).trim();
      if (!text) { if (!$("#vsStatus").textContent.startsWith("Mic") && !$("#vsStatus").textContent.startsWith("Didn")) $("#vsStatus").textContent = "Tap the microphone and speak"; return; }
      $("#vsStatus").textContent = "Got it";
      // a complete sentence (name + time) is created right away, with Undo
      const r = parseSpoken(text, { tz: TZ });
      if (r.title && r.times.length) createFromVoice(text);
    };
    me.start();
    listening = true;
    $("#vsMic").classList.add("on");
    $("#vsStatus").textContent = voiceLang === "tr-TR" ? "Dinliyorum… gün, saat ve adını söyle" : "Listening… say the day, time and name";
  } catch { voiceFallback("Voice input isn’t available here. Tap the box and use the 🎤 on your keyboard."); }
}
export function stopListening() {
  const old = rec;
  rec = null; // detach first, so its "end" event does nothing
  if (old) { old.onresult = old.onerror = old.onend = null; try { old.abort(); } catch {} }
  listening = false;
  $("#vsMic").classList.remove("on");
}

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
  if (saved) return;
  const r = parseSpoken(text, { tz: TZ });
  if (!r.title) return;
  saved = true;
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
