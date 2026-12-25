// Settings: morning summary and recovery code.
import { render } from "./list.js";
import { mergeTombstones, pruneDone } from "./schedule.js";
import { LS, S, doSync, today } from "./state.js";
import { $, toast } from "./ui.js";

// ---------- morning summary & recovery code ----------
export let paintDigest = () => {};
export function initSettingsExtras() {
  paintDigest = () => {
    const d = LS.get("rm.digest", null);
    $("#digestLabel").textContent = d || "Off";
    $("#digestOff").hidden = !d;
    document.querySelector(".digest-pick").classList.toggle("on", !!d);
  };
  const setDigest = (v) => { LS.set("rm.digest", v); paintDigest(); doSync(); if (v) toast(`Morning summary at ${v}`); };
  const dt = $("#digestTime");
  const take = () => { if (/^\d{2}:\d{2}/.test(dt.value)) { setDigest(dt.value.slice(0, 5)); dt.value = ""; } };
  dt.addEventListener("change", () => setTimeout(() => { if (document.activeElement !== dt) take(); }, 0));
  dt.addEventListener("blur", take);
  $("#digestOff").onclick = () => setDigest(null);
  paintDigest();

  $("#recoveryCode").textContent = S.deviceId;
  $("#copyCode").onclick = async () => {
    try { await navigator.clipboard.writeText(S.deviceId); toast("Recovery code copied"); }
    catch { getSelection().selectAllChildren($("#recoveryCode")); toast("Select and copy the code"); }
  };
  $("#restoreBtn").onclick = restoreFromCode;
}

export async function restoreFromCode() {
  const code = $("#restoreInput").value.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) return toast("That code doesn’t look right");
  if (code === S.deviceId) return toast("That is this phone’s own code");
  let data;
  try {
    const res = await fetch(`/api/device/${code}`, { cache: "no-store" });
    if (!res.ok) return toast(res.status === 404 ? "No reminders found for this code" : "Couldn’t reach the server");
    data = await res.json();
  } catch { return toast("Couldn’t reach the server"); }
  const n = (data.reminders || []).length;
  if (!confirm(`Restore ${n} reminder${n === 1 ? "" : "s"}? This replaces what is on this phone.`)) return;
  S.deviceId = code;
  LS.set("rm.deviceId", code);
  S.reminders = data.reminders || [];
  S.tombstones = mergeTombstones({}, data.deleted || {});
  LS.set("rm.deleted", S.tombstones);
  S.done = pruneDone(data.done || {}, today());
  LS.set("rm.reminders", S.reminders);
  LS.set("rm.done", S.done);
  if (data.digest !== undefined) LS.set("rm.digest", data.digest);
  $("#restoreInput").value = "";
  $("#recoveryCode").textContent = S.deviceId;
  paintDigest();
  render({ animated: false });
  await doSync(); // this phone now receives the notifications for that code
  toast(`Restored ${n} reminder${n === 1 ? "" : "s"} ✓`);
}

