// Hour / minute wheel picker (scroll-snap), styled after the time wheel in the user's
// Üçdefter "Dersi taşı" screen: the centre row is highlighted, neighbours fade out.
// createWheel(el, { onChange }) -> { set("HH:MM"), get() }
const ITEM = 44;           // px per row
const VISIBLE = 5;         // rows shown
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

export function createWheel(root, { onChange } = {}) {
  root.classList.add("wheel");
  root.innerHTML = "";
  const band = Object.assign(document.createElement("div"), { className: "wheel-band" });
  const cols = [makeCol(HOURS, "Hour"), sep(), makeCol(MINUTES, "Minute")];
  root.append(band, ...cols);
  const [hCol, , mCol] = cols;
  let silent = false;
  let value = "09:00";

  function sep() { return Object.assign(document.createElement("div"), { className: "wheel-sep", textContent: ":" }); }

  function makeCol(values, label) {
    const col = document.createElement("div");
    col.className = "wheel-col";
    col.tabIndex = 0;
    col.setAttribute("role", "listbox");
    col.setAttribute("aria-label", label);
    col.style.height = `${ITEM * VISIBLE}px`;
    const pad = () => Object.assign(document.createElement("div"), { className: "wheel-pad" });
    col.append(pad());
    for (const v of values) {
      const it = document.createElement("div");
      it.className = "wheel-item";
      it.setAttribute("role", "option");
      it.textContent = v;
      it.dataset.v = v;
      it.addEventListener("click", () => scrollToValue(col, v, true));
      col.append(it);
    }
    col.append(pad());
    col.values = values;
    let t = 0;
    col.addEventListener("scroll", () => {
      paint(col);
      clearTimeout(t);
      t = setTimeout(() => settle(col), 110); // fires once the momentum has stopped
    }, { passive: true });
    col.addEventListener("keydown", (e) => {
      const i = index(col);
      if (e.key === "ArrowUp") { e.preventDefault(); scrollToIndex(col, i - 1, true); }
      if (e.key === "ArrowDown") { e.preventDefault(); scrollToIndex(col, i + 1, true); }
    });
    return col;
  }

  const index = (col) => Math.max(0, Math.min(col.values.length - 1, Math.round(col.scrollTop / ITEM)));
  function scrollToIndex(col, i, smooth) {
    i = Math.max(0, Math.min(col.values.length - 1, i));
    col.scrollTo({ top: i * ITEM, behavior: smooth ? "smooth" : "auto" });
    if (!smooth) paint(col);
  }
  function scrollToValue(col, v, smooth) {
    let i = col.values.indexOf(v);
    if (i < 0) { // minutes not on the 5-minute grid (e.g. a quick pick at 16:08): nearest row
      const n = Number(v);
      i = col.values.reduce((best, x, k) => (Math.abs(Number(x) - n) < Math.abs(Number(col.values[best]) - n) ? k : best), 0);
    }
    scrollToIndex(col, i, smooth);
  }
  // neighbours fade and shrink with distance from the centre row
  function paint(col) {
    const c = col.scrollTop / ITEM;
    col.querySelectorAll(".wheel-item").forEach((it, k) => {
      const d = Math.min(Math.abs(k - c), 3);
      it.style.opacity = String(1 - d * 0.3);
      it.style.transform = `scale(${1 - d * 0.08})`;
      it.classList.toggle("on", d < 0.5);
    });
  }
  function settle(col) {
    const i = index(col);
    if (Math.abs(col.scrollTop - i * ITEM) > 1) col.scrollTo({ top: i * ITEM, behavior: "smooth" });
    const next = `${hCol.values[index(hCol)]}:${mCol.values[index(mCol)]}`;
    const changed = next !== value;
    value = next;
    if (changed && !silent) onChange?.(value);
  }

  return {
    // Set without firing onChange (programmatic). Minutes off the grid keep their exact value.
    set(v) {
      if (!/^\d{2}:\d{2}$/.test(v)) return;
      silent = true;
      value = v;
      const [h, m] = v.split(":");
      scrollToValue(hCol, h, false);
      scrollToValue(mCol, m, false);
      setTimeout(() => { silent = false; }, 200);
    },
    get: () => value,
    repaint() { paint(hCol); paint(mCol); },
  };
}
