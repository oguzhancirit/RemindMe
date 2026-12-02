// Composer behaviour modelled on React Bits "Prompt Bar"
// (https://reactbits.dev/micro/prompt-bar — Copyright (c) 2026 David Haz, MIT + Commons Clause).
// Kept from the original: the auto-growing textarea, the "+" menu that pops up above the
// field with a sliding highlight behind its rows, pill "picks" in the toolbar that open
// their own menu, the send button's goo squash, and the spark particles + glow that the
// original shows at max effort (here: when the reminder is ready to send).
import { animate } from "./vendor/motion.js";

const LINE = 22;
const MAX_ROWS = 4;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

export function initPromptBar({ onPanel } = {}) {
  const $ = (s) => document.querySelector(s);
  const form = $("#form"), menu = $("#pbMenu"), input = $("#text"), plus = $("#pbPlus");
  const glow = $("#pbGlow"), field = $("#pbField");
  let panel = null;

  // ---- auto-grow textarea (same as original: up to maxRows lines, then scroll)
  const grow = () => {
    input.style.height = "0px";
    const max = LINE * MAX_ROWS;
    input.style.height = `${Math.min(input.scrollHeight, max)}px`;
    input.style.overflowY = input.scrollHeight > max ? "auto" : "hidden";
  };
  input.addEventListener("input", () => { grow(); typing.energy = Math.min(1.6, typing.energy + 0.22); typing.strokes = Math.min(4, typing.strokes + 1); close(); });
  grow();

  // ---- menu + panels
  function open(name = "root") {
    panel = name;
    menu.hidden = false;
    for (const p of menu.querySelectorAll(".pb-panel")) p.hidden = p.dataset.panel !== name;
    plus.setAttribute("aria-expanded", "true");
    plus.toggleAttribute("data-on", true);
    for (const b of form.querySelectorAll(".prompt-bar__pick")) b.toggleAttribute("data-on", b.dataset.open === name);
    menu.dataset.kind = name;
    // restart the pop animation
    menu.style.animation = "none"; void menu.offsetHeight; menu.style.animation = "";
    if (name === "root") moveGlow(menu.querySelector(".prompt-bar__row"), true);
    onPanel?.(name);
  }
  function close() {
    if (!panel) return;
    panel = null;
    menu.hidden = true;
    plus.setAttribute("aria-expanded", "false");
    plus.removeAttribute("data-on");
    for (const b of form.querySelectorAll(".prompt-bar__pick")) b.removeAttribute("data-on");
  }
  function moveGlow(row, fresh = false) {
    if (!row) { glow.style.opacity = "0"; return; }
    if (fresh) glow.style.transition = "none";
    glow.style.top = `${row.offsetTop}px`;
    glow.style.height = `${row.offsetHeight}px`;
    glow.style.opacity = "1";
    if (fresh) { void glow.offsetHeight; glow.style.transition = ""; }
  }

  plus.addEventListener("mousedown", (e) => e.preventDefault());
  plus.addEventListener("click", () => (panel ? close() : open("root")));
  form.addEventListener("click", (e) => {
    const go = e.target.closest("[data-open]");
    if (go) { e.preventDefault(); if (panel === go.dataset.open && go.classList.contains("prompt-bar__pick")) close(); else open(go.dataset.open); return; }
    if (e.target.closest(".pb-back")) open("root");
  });
  for (const row of menu.querySelectorAll(".prompt-bar__row")) {
    row.addEventListener("pointerenter", () => moveGlow(row));
    row.addEventListener("focus", () => moveGlow(row));
  }
  // close when tapping outside (like the original)
  document.addEventListener("pointerdown", (e) => { if (panel && !form.contains(e.target)) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });

  // ---- keep the bar above the on-screen keyboard; hide the tab bar while typing
  const vv = window.visualViewport;
  const place = () => {
    const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    document.documentElement.style.setProperty("--kb", `${kb}px`);
    document.body.classList.toggle("keyboard", kb > 80);
  };
  vv?.addEventListener("resize", place);
  vv?.addEventListener("scroll", place);
  input.addEventListener("focus", () => { document.body.classList.add("composing"); close(); });
  // "Composing" (tab bar hidden, bar on the keyboard) lasts only while the text field has focus.
  const endCompose = () => document.body.classList.remove("composing");
  input.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== input) endCompose(); }, 0));

  // ---- send button: squash + tilt "goo" when it fires (from the original SendGlyph)
  const glyph = $("#pbGlyph");
  function goo(dir = -1, squash = 0.12, tilt = 8) {
    if (reduced) return;
    animate(0, 1, {
      duration: 0.24, ease: [0.77, 0, 0.175, 1],
      onUpdate: (v) => {
        const g = Math.sin(v * Math.PI), sx = 1 - squash * g;
        glyph.style.transform = g ? `rotate(${dir * tilt * g}deg) scale(${sx}, ${1 / sx})` : "";
      },
      onComplete: () => { glyph.style.transform = ""; },
    });
  }
  const send = $("#submitBtn");
  send.addEventListener("pointerdown", (e) => { if (e.button === 0 && send.hasAttribute("data-armed")) send.toggleAttribute("data-pressed", true); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) send.addEventListener(ev, () => send.removeAttribute("data-pressed"));

  // ---- sparks (original particle loop), running only while the reminder is ready
  const typing = { energy: 0, strokes: 0 };
  const canvas = $("#pbSparks");
  let stopSparks = null;
  function startSparks() {
    if (stopSparks || reduced) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const sparkColor = getComputedStyle(form).getPropertyValue("--pb-spark").trim() || "#b39dff";
    typing.strokes = 0;
    let raf = 0, last = performance.now(), w = 0, h = 0, due = 0, speed = 1, pulse = 0, resizePending = false;
    const parts = [];
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = rect.width; h = rect.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const spawn = (burst) => parts.push({
      x: Math.random() * w, y: burst ? h * (0.2 + Math.random() * 0.8) : h + 3, r: 0.9 + Math.random() * 1.1,
      vy: -(7 + Math.random() * 9), sway: (Math.random() - 0.5) * 10, phase: Math.random() * Math.PI * 2,
      life: burst ? Math.random() * 1.2 : 0, span: 2.4 + Math.random() * 2.4,
    });
    const tick = (now) => {
      if (resizePending) { resizePending = false; resize(); }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      typing.energy *= Math.exp(-dt / 0.8);
      pulse *= Math.exp(-dt / 0.16);
      if (typing.strokes > 0) { typing.strokes = 0; pulse = 1; }
      const energy = typing.energy;
      speed += (1 + energy * 6 - speed) * (1 - Math.exp(-dt / 0.15));
      due += dt;
      while (due > 0.14) { due -= 0.14; if (parts.length < 30) spawn(false); }
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = sparkColor; ctx.shadowColor = sparkColor;
      ctx.shadowBlur = 6 + energy * 10 + pulse * 6;
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        p.life += dt;
        if (p.life > p.span) { parts.splice(i, 1); continue; }
        const k = p.life / p.span;
        const twinkle = 0.7 + 0.3 * Math.sin((now / 160) * (1 + energy) + p.phase);
        p.y += p.vy * dt * speed;
        if (p.y < -4) { p.y = h + 3; p.x = Math.random() * w; }
        const edge = Math.min(1, Math.max(0, p.y / 14), Math.max(0, (h - p.y) / 14));
        ctx.globalAlpha = Math.min(1, Math.sin(k * Math.PI) * (0.9 + energy * 0.25) * twinkle) * edge;
        ctx.beginPath();
        ctx.arc(p.x + Math.sin((now / 900) * (1 + energy * 0.8) + p.phase) * p.sway, p.y, p.r * twinkle * (1 + energy * 0.35), 0, Math.PI * 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    };
    resize();
    for (let i = 0; i < 26; i += 1) spawn(true);
    const ro = new ResizeObserver(() => { resizePending = true; });
    ro.observe(canvas);
    raf = requestAnimationFrame(tick);
    stopSparks = () => { cancelAnimationFrame(raf); ro.disconnect(); ctx.clearRect(0, 0, w, h); stopSparks = null; };
  }

  return {
    open, close, goo, grow,
    endCompose() { input.blur(); endCompose(); },
    get panel() { return panel; },
    setReady(ready) {
      field.toggleAttribute("data-max", ready);
      send.toggleAttribute("data-armed", ready);
      if (ready) startSparks(); else stopSparks?.();
    },
  };
}
