// Motion-powered UI effects: typewriter heading, tab-select indicator,
// arc "fly to the stack" and the iOS-style reminders stack.
import { animate, animateLayout, arc } from "./vendor/motion.js";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- Typewriter ----------------
// Types like a person: uneven key timing, short pauses after spaces and punctuation.
let typeRun = 0;
export async function typeText(el, text, { erase = true } = {}) {
  const run = ++typeRun;
  const caretHost = el.parentElement;
  if (reduced) { el.textContent = text; return; }
  caretHost.classList.add("typing");
  if (erase) {
    // backspace to the longest common prefix
    let cur = el.textContent;
    let common = 0;
    while (common < cur.length && cur[common] === text[common]) common++;
    while (cur.length > common) {
      if (run !== typeRun) return;
      cur = cur.slice(0, -1);
      el.textContent = cur;
      await sleep(22 + Math.random() * 18);
    }
    await sleep(180);
  }
  for (let i = el.textContent.length; i < text.length; i++) {
    if (run !== typeRun) return;
    el.textContent = text.slice(0, i + 1);
    const ch = text[i];
    await sleep(ch === " " ? 70 + Math.random() * 90 : /[?,.!]/.test(ch) ? 220 : 38 + Math.random() * 62);
  }
  caretHost.classList.remove("typing");
}

// ---------------- Tab select ----------------
// Same technique as Motion's "Tab select" example: the indicator is removed from the
// old tab and added to the new one inside animateLayout, sharing a layout id.
const TAB_TRANSITION = { duration: 0.3, ease: [0.4, 0, 0.2, 1] };

export function setTab(ul, value, { animated = true } = {}) {
  const items = [...ul.children];
  const target = items.find((li) => li.querySelector("button").dataset.v === value);
  const current = items.find((li) => li.classList.contains("selected"));
  if (target === current) return;
  const swap = () => {
    if (current) {
      current.classList.remove("selected");
      current.querySelector(".selected-indicator")?.remove();
    }
    if (target) {
      target.classList.add("selected");
      const ind = document.createElement("div");
      ind.className = "selected-indicator";
      ind.dataset.layoutId = `${ul.id}-indicator`;
      target.insertBefore(ind, target.firstChild);
    }
  };
  if (!animated || reduced || !current || !target) {
    swap();
    const ind = target?.querySelector(".selected-indicator");
    if (ind && animated && !reduced) animate(ind, { opacity: [0, 1], scale: [0.92, 1] }, { duration: 0.2 });
    return;
  }
  animateLayout(ul, swap, TAB_TRANSITION);
}

// ---------------- Arc flight ----------------
// A pill with the reminder text flies on a curved path into the stack icon.
export async function flyToStack(fromEl, toEl, text) {
  const a = fromEl.getBoundingClientRect();
  const b = toEl.getBoundingClientRect();
  const pill = document.createElement("div");
  pill.className = "flyer";
  pill.textContent = text.length > 28 ? text.slice(0, 27) + "…" : text;
  document.body.append(pill);
  const p = pill.getBoundingClientRect();
  const startX = a.left + a.width / 2 - p.width / 2;
  const startY = a.top + a.height / 2 - p.height / 2;
  pill.style.left = `${startX}px`;
  pill.style.top = `${startY}px`;
  const dx = b.left + b.width / 2 - (startX + p.width / 2);
  const dy = b.top + b.height / 2 - (startY + p.height / 2);

  if (!reduced) {
    await animate(pill, { scale: [0.6, 1.05] }, { type: "spring", visualDuration: 0.25, bounce: 0.4 });
    animate(pill, { scale: 0.18, opacity: [1, 1, 0.9] }, { duration: 0.75, ease: [0.55, 0, 0.75, 0.2] });
    await animate(pill, { x: dx, y: dy }, { duration: 0.75, ease: [0.45, 0, 0.55, 1], path: arc({ strength: 0.7, peak: 0.4 }) });
  }
  pill.remove();
  bump(toEl);
}

export function bump(el) {
  if (reduced) return;
  animate(el, { scale: [1, 1.28, 1], rotate: [0, -10, 8, 0] }, { duration: 0.5, ease: "easeOut" });
}

// ---------------- Notifications-style stack ----------------
const SPRING = { type: "spring", visualDuration: 0.45, bounce: 0.18 };
const PEEK = 13;      // px each card behind peeks out at the bottom
const SHRINK = 0.05;  // scale step per card behind
const GAP = 10;       // gap between cards when expanded

export function layoutStack(container, open, { animated = true, enter = null } = {}) {
  const cards = [...container.querySelectorAll(".item")];
  container.classList.toggle("open", open);
  if (!cards.length) { container.style.height = "0px"; return; }

  // Natural heights first; when collapsed, cards behind are clipped to the top card's height.
  cards.forEach((c) => { c.style.height = ""; });
  const heights = cards.map((c) => c.offsetHeight);
  if (!open) cards.forEach((c, i) => { if (i > 0) { c.style.height = `${heights[0]}px`; heights[i] = heights[0]; } });
  let total;
  const targets = cards.map((c, i) => {
    c.style.zIndex = String(cards.length - i);
    if (open) return { y: 0, scale: 1, opacity: 1 }; // filled below
    const depth = Math.min(i, 2);
    return {
      y: heights[0] + depth * PEEK - heights[i],
      scale: 1 - depth * SHRINK,
      opacity: i <= 2 ? 1 - depth * 0.18 : 0,
    };
  });
  if (open) {
    let y = 0;
    targets.forEach((t, i) => { t.y = y; y += heights[i] + GAP; });
    total = y - GAP;
  } else {
    total = heights[0] + Math.min(cards.length - 1, 2) * PEEK;
  }

  const opt = (i) => (animated && !reduced ? { ...SPRING, delay: i * (open ? 0.035 : 0.02) } : { duration: 0 });
  cards.forEach((c, i) => {
    if (c === enter && animated && !reduced) {
      animate(c, { y: [targets[i].y - 24, targets[i].y], scale: [0.9, targets[i].scale], opacity: [0, targets[i].opacity] }, SPRING);
    } else {
      animate(c, targets[i], opt(i));
    }
  });
  animate(container, { height: `${total}px` }, animated && !reduced ? SPRING : { duration: 0 });
}

// ---------------- Spring check ----------------
// Vanilla port of React Bits "Spring Check" (https://reactbits.dev/micro/spring-check),
// Copyright (c) 2026 David Haz — MIT + Commons Clause. Tick path: Hugeicons Tick02 (MIT).
// One spring value t (0 → 1) drives the fill, the box swell on overshoot, the tick
// drawing, the label fading and the strike-through rule — exactly as the original.
const SC_VISUAL_DURATION = 0.2;
const SC_RULE_END = 0.84;
const SC_SWELL = 0.35;
const SC_TICK = "M5 14L8.5 17.5L19 6.5";
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const zetaOf = (b) => (b <= 0 ? 1 : -Math.log(b) / Math.sqrt(Math.PI ** 2 + Math.log(b) ** 2));

function scWrite(root, t) {
  const { doneOpacity, strikeLag } = root._sc;
  const held = clamp01(t);
  root._sc.fill.style.transform = `scale(${Math.max(t, 0)})`;
  root._sc.box.style.transform = `scale(${1 + SC_SWELL * Math.max(0, t - 1)})`;
  root._sc.tick.style.strokeDashoffset = String(1 - held);
  root._sc.word.style.opacity = String(1 - (1 - doneOpacity) * held);
  root._sc.rule.style.transform = `scaleX(${clamp01((held - strikeLag) / (SC_RULE_END - strikeLag))})`;
  root._sc.t = t;
}

export function springCheck({ label, checked = false, disabled = false, onToggle, bounce = 0.2, strikeLag = 0.12, doneOpacity = 0.42 }) {
  const root = document.createElement("button");
  root.type = "button";
  root.className = "spring-check";
  root.setAttribute("role", "checkbox");
  root.setAttribute("aria-checked", String(!!checked));
  root.disabled = !!disabled;
  root.innerHTML = `
    <span class="spring-check__press">
      <span class="spring-check__box">
        <span class="spring-check__ring" aria-hidden="true"></span>
        <span class="spring-check__fill"></span>
        <svg class="spring-check__tick" viewBox="0 0 24 24" aria-hidden="true"><path d="${SC_TICK}" pathLength="1" stroke-dasharray="1"></path></svg>
      </span>
    </span>
    <span class="spring-check__label"><span class="spring-check__word"></span><span class="spring-check__rule" aria-hidden="true"></span></span>`;
  const q = (s) => root.querySelector(s);
  q(".spring-check__word").textContent = label;
  root._sc = {
    box: q(".spring-check__box"), fill: q(".spring-check__fill"), tick: q(".spring-check__tick path"),
    word: q(".spring-check__word"), rule: q(".spring-check__rule"), doneOpacity, strikeLag, bounce, on: !!checked, anim: null,
  };
  scWrite(root, checked ? 1 : 0);

  let viaPointer = false;
  root.addEventListener("pointerdown", (e) => { if (e.button !== 0 || root.disabled) return; viaPointer = true; if (!reduced) root.dataset.pressed = ""; });
  const up = () => { delete root.dataset.pressed; };
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", () => { viaPointer = false; up(); });
  root.addEventListener("pointerleave", () => { viaPointer = false; up(); });
  root.addEventListener("click", (e) => {
    e.stopPropagation();
    if (root.disabled) return;
    const next = !root._sc.on;
    setSpringCheck(root, next, { instant: !viaPointer });
    viaPointer = false;
    onToggle?.(next);
  });
  return root;
}

// Animate (or jump) a spring check to on/off. Resolves when the spring settles.
export function setSpringCheck(root, on, { instant = false } = {}) {
  const sc = root._sc;
  sc.on = on;
  root.setAttribute("aria-checked", String(on));
  sc.anim?.stop();
  const target = on ? 1 : 0;
  if (reduced || instant) { scWrite(root, target); return Promise.resolve(); }
  sc.anim = animate(sc.t, target, {
    type: "spring", visualDuration: SC_VISUAL_DURATION, bounce: 1 - zetaOf(sc.bounce),
    onUpdate: (v) => scWrite(root, v),
  });
  return sc.anim.then(() => scWrite(root, target));
}
