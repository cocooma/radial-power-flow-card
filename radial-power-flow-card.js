/*
 * Radial Power Flow Card / Radial Energy Flow Card
 * Home in the middle, any number of devices around it.
 * Bubble size follows the device's current power, or its energy for a period.
 */
const RPF_VERSION = "0.6.1";

const VB_W = 540;
const VB_H = 560;
const GAP = 8;

const HOME = { x: 305, y: 285, r: 48 };
const MAIN = {
  solar: { x: 72, y: 100, r: 38 },
  grid: { x: 72, y: 285, r: 38 },
  battery: { x: 72, y: 468, w: 78, h: 108, r: 60 },
};

const COLORS = {
  home: "#4f7cff",
  grid: "#5b8def",
  solar: "#ffb300",
  battery: "#3ddc63",
};

const PALETTE = [
  "#e05cd0", "#d4e157", "#b388ff", "#4dd0e1", "#ff8a65", "#80cbc4",
  "#64b5f6", "#ffd54f", "#aed581", "#f06292", "#9fa8da", "#ffb74d",
];

const ICONS = {
  home: "M10,20V14H14V20H19V12H22L12,3L2,12H5V20H10Z",
  flash: "M7,2V13H10V22L17,10H13L17,2H7Z",
};

const NS = "http://www.w3.org/2000/svg";

const CSS = `
  ha-card { padding: 12px 8px 8px; overflow: hidden; }
  .title { font-size: 22px; font-weight: 500; padding: 2px 12px 0; color: var(--primary-text-color); }
  .stage { position: relative; }
  svg { width: 100%; height: auto; display: block; touch-action: pan-y; user-select: none; }
  svg.zoomed { touch-action: none; cursor: grab; }
  svg.panning { cursor: grabbing; }
  .zoom { position: absolute; top: 4px; right: 4px; display: flex; gap: 4px;
          opacity: 0.35; transition: opacity 0.2s; }
  .stage:hover .zoom, .zoom.active { opacity: 1; }
  .zoom button { width: 28px; height: 28px; border-radius: 50%; cursor: pointer; padding: 0;
                 border: 1px solid var(--divider-color, #888); font-size: 16px; line-height: 1;
                 background: var(--card-background-color, #1c1c1c); color: var(--primary-text-color, #fff); }
  text { fill: var(--primary-text-color, #fff); font-family: inherit; dominant-baseline: middle; }
  .name { fill: var(--secondary-text-color, #bbb); }
  .val { font-weight: 600; }
  .node { cursor: pointer; }
  .bubble { fill: var(--rpf-bubble-background, var(--card-background-color, #1c1c1c)); stroke-width: 4; }
  .glow { filter: drop-shadow(0 0 5px var(--c)); }
  .line { stroke-width: 2.5; opacity: 0.45; }
  .line.idle { opacity: 0.18; }
  .flow { stroke-width: 5; stroke-linecap: round; stroke-dasharray: 0 16;
          animation: rpf-flow 1s linear infinite; }
  .flow.idle, .hidden { display: none; }
  .unavailable { opacity: 0.4; }
  @keyframes rpf-flow { to { stroke-dashoffset: -160; } }
  @media (prefers-reduced-motion: reduce) { .flow { animation: none; } }
`;

const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

const fmt = (w) => {
  if (w == null) return "—";
  const a = Math.abs(w);
  return a < 1000 ? `${Math.round(a)} W` : `${(a / 1000).toFixed(1)} kW`;
};

const fmtEnergy = (kwh) => {
  if (kwh == null) return "—";
  const a = Math.abs(kwh);
  if (a < 1) return `${Math.round(a * 1000)} Wh`;
  return a < 100 ? `${a.toFixed(1)} kWh` : `${Math.round(a)} kWh`;
};

// nested `children` become flat entries pointing at their parent
const flattenDevices = (list) => {
  const out = [];
  let colour = 0;
  const walk = (items, parent, prefix) => items.forEach((d, i) => {
    const { children, ...n } = norm(d);
    const key = `${prefix}${i}`;
    out.push({ ...n, key, parent, color: n.color || PALETTE[colour++ % PALETTE.length] });
    if (Array.isArray(children)) walk(children, key, `${key}_`);
  });
  walk(list, null, "d");
  return out;
};

// accepts "sensor.x" or { entity: "sensor.x", ... }
const norm = (c) => (!c ? null : typeof c === "string" ? { entity: c } : { ...c });

// greedy word wrap, max 4 lines; long names can break after / - _
const wrap = (text, maxW, size) => {
  const maxChars = Math.max(4, Math.floor(maxW / (size * 0.56)));
  const tokens = [];
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const parts = word.split(/(?<=[/_-])/);
    parts.forEach((part, i) => {
      // still too long: hard split
      for (let j = 0; j < part.length; j += maxChars) {
        tokens.push({ t: part.slice(j, j + maxChars), glue: i > 0 || j > 0 });
      }
    });
  }
  const lines = [];
  let cur = "";
  for (const { t, glue } of tokens) {
    const next = cur ? cur + (glue ? "" : " ") + t : t;
    if (!cur || next.length <= maxChars) cur = next;
    else { lines.push(cur); cur = t; }
  }
  if (cur) lines.push(cur);
  if (lines.length > 4) { lines.length = 4; lines[3] += "…"; }
  return lines;
};

// distance from point p to segment ab, plus the closest point
const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-6;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  const cx = ax + t * dx, cy = ay + t * dy;
  return { d: Math.hypot(px - cx, py - cy), cx, cy, t };
};

class RadialPowerFlowCard extends HTMLElement {
  static getStubConfig() {
    return { title: "House Consumption", grid: { entity: "" }, devices: [] };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._pos = new Map();   // settled layout positions (warm start)
    this._anim = new Map();  // key -> { cur, target }
    this._raf = null;
    this._home = { ...HOME };
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.devices)) {
      throw new Error("devices: a list of power sensors is required");
    }
    const c = config;
    this._config = {
      title: c.title,
      grid: norm(c.grid),
      battery: norm(c.battery),
      solar: norm(c.solar),
      home: norm(c.home),
      devices: flattenDevices(c.devices),
      min_radius: c.min_radius ?? 28,
      max_radius: c.max_radius ?? 60,
      scale: c.scale || "sqrt",
      hide_zero: !!c.hide_zero,
      show_other: !!c.show_other,
      zoom: c.zoom !== false,
      max_zoom: c.max_zoom ?? 4,
      other_name: c.other_name || "Other",
      device_line_color: c.device_line_color || "home",
      spoke: c.spoke_length ?? 45,
      show_house_sources: c.show_house_sources !== false,
      ...this._defaults(c),
    };
    const cc = this._config;
    // house breakdown only makes sense with more than one source
    cc.house_sources = cc.show_house_sources && !!(cc.solar || cc.battery);
    this._home = { ...HOME, r: cc.house_sources ? (cc.battery ? 70 : 58) : HOME.r };
    if (this._config.show_other) {
      this._config.devices.push({
        key: "other", name: this._config.other_name, color: "#9e9e9e", other: true,
      });
    }
    this._pos.clear();
    this._anim.clear();
    this._built = false;
    if (this._hass) this._update();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._config) this._update();
  }

  // what differs between the power and energy cards
  _defaults(c) {
    return { max_value: c.max_power ?? 3000, zero_threshold: c.zero_threshold ?? 1 };
  }

  _fmt(v) { return fmt(v); }

  _speedValue(v) { return v; }

  _deviceValue(d) { return this._watts(d); }

  _sources() {
    const c = this._config;
    const G = this._watts(c.grid) ?? 0;
    const B = this._watts(c.battery) ?? 0;
    const solar = Math.max(this._watts(c.solar) ?? 0, 0);
    const imp = Math.max(G, 0), exp = Math.max(-G, 0);
    const charge = Math.max(-B, 0), discharge = Math.max(B, 0);
    const home = c.home ? this._watts(c.home) ?? 0 : Math.max(G + B + solar, 0);
    const fromGrid = c.battery?.charge_from_grid;
    const gridCharge = fromGrid ? Math.max(this._watts({ entity: fromGrid }) ?? 0, 0) : null;
    return { imp, exp, charge, discharge, solar, home, gridCharge, soc: this._soc(c.battery) };
  }

  _gridLabel(s) {
    const net = s.imp - s.exp;
    return { value: (net > 0 ? "→ " : net < 0 ? "← " : "") + this._fmt(net), name: "Grid" };
  }

  _batteryLabel(s) {
    const net = s.discharge - s.charge;
    return {
      top: s.soc == null ? "" : `${Math.round(s.soc)}%`,
      topSize: 22,
      bottom: net === 0 ? this._fmt(0) : `${net < 0 ? "↓" : "↑"} ${this._fmt(net)}`,
    };
  }

  getCardSize() { return 8; }
  getGridOptions() { return { columns: 12, rows: 8, min_rows: 6 }; }

  // ---------- data ----------

  _watts(cfg) {
    if (!cfg?.entity) return null;
    const s = this._hass.states[cfg.entity];
    if (!s) return null;
    let v = parseFloat(s.state);
    if (!Number.isFinite(v)) return null;
    const unit = String(s.attributes?.unit_of_measurement || "W").toLowerCase();
    if (unit === "kw") v *= 1000;
    else if (unit === "mw") v *= 1e6;
    return cfg.invert ? -v : v;
  }

  _soc(cfg) {
    const id = cfg?.state_of_charge;
    const v = id ? parseFloat(this._hass.states[id]?.state) : NaN;
    return Number.isFinite(v) ? v : null;
  }

  _radius(p) {
    const { min_radius: lo, max_radius: hi, max_value: m, scale } = this._config;
    const f = clamp(Math.max(p || 0, 0) / m, 0, 1);
    const t =
      scale === "linear" ? f :
      scale === "log" ? Math.log10(1 + 9 * f) :
      scale === "fixed" ? 0 :
      Math.sqrt(f); // area roughly follows power
    return lo + (hi - lo) * t;
  }

  // split grid / solar / battery into the individual flows
  _flows({ imp, exp, charge, discharge, solar, gridCharge }) {
    // without a measured grid -> battery value, assume solar charges the battery first
    const known = gridCharge != null ? clamp(gridCharge, 0, charge) : null;
    const solarToBattery = Math.min(solar, charge - (known ?? 0));
    const solarLeft = solar - solarToBattery;
    const solarToGrid = Math.min(solarLeft, exp);
    const solarToHome = Math.max(solarLeft - solarToGrid, 0);
    const gridToBattery = known ?? Math.max(charge - solarToBattery, 0);
    const batteryToGrid = Math.max(Math.min(exp - solarToGrid, discharge), 0);
    const batteryToHome = Math.max(discharge - batteryToGrid, 0);
    const gridToHome = Math.max(imp - gridToBattery, 0);
    return { solarToBattery, solarToHome, solarToGrid, gridToBattery, batteryToHome, batteryToGrid, gridToHome };
  }

  // ---------- DOM ----------

  _build() {
    const c = this._config;
    this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card></ha-card>`;
    const card = this.shadowRoot.querySelector("ha-card");
    if (c.title) {
      const t = document.createElement("div");
      t.className = "title";
      t.textContent = c.title;
      card.appendChild(t);
    }
    const stage = document.createElement("div");
    stage.className = "stage";
    card.appendChild(stage);
    this._svg = el("svg", { viewBox: `0 0 ${VB_W} ${VB_H}` });
    stage.appendChild(this._svg);
    this._view = { x: 0, y: 0, w: VB_W, h: VB_H };
    if (c.zoom) this._setupZoom(stage);
    this._linesLayer = el("g", {}, this._svg);
    this._nodesLayer = el("g", {}, this._svg);
    this._links = new Map();
    this._els = new Map();

    // main nodes
    const home = this._bubble("home", COLORS.home, c.home?.entity, ICONS.home);
    if (c.house_sources) {
      // share of each source as arcs around the house, plus a line each inside
      home.sources = [["solar", COLORS.solar], ["grid", COLORS.grid], ["battery", COLORS.battery]]
        .filter(([k]) => c[k])
        .map(([key, color]) => ({
          key,
          arc: el("circle", { fill: "none", stroke: color, "stroke-width": 4, transform: "rotate(-90)" }, home.g),
          dot: el("circle", { cx: -25, r: 3.5, fill: color }, home.g),
          txt: el("text", { x: -18, "font-size": 10.5, class: "name" }, home.g),
        }));
      if (c.battery) {
        // what is charging the battery: solar / grid, on one line
        const t = el("text", { "text-anchor": "middle", "font-size": 9.5, class: "name hidden" }, home.g);
        const part = (fill) => el("tspan", fill ? { fill } : {}, t);
        home.charge = { t, arrow: part(), sd: part(COLORS.solar), sv: part(), gd: part(COLORS.grid), gv: part() };
      }
      home.tip = el("title", {}, home.g);
    }
    this._els.set("home", home);
    if (c.grid) this._els.set("grid", this._bubble("grid", COLORS.grid, c.grid.entity ?? c.grid.import, ICONS.flash));
    if (c.solar) this._els.set("solar", this._bubble("solar", COLORS.solar, c.solar.entity));
    if (c.battery) this._els.set("battery", this._batteryEl(c.battery.entity ?? c.battery.discharge));

    // main links
    if (c.grid) this._link("grid-home", COLORS.grid);
    if (c.battery) this._link("battery-home", COLORS.battery);
    if (c.grid && c.battery) this._link("grid-battery", COLORS.grid);
    if (c.solar) this._link("solar-home", COLORS.solar);
    if (c.solar && c.battery) this._link("solar-battery", COLORS.solar);
    if (c.solar && c.grid) this._link("solar-grid", COLORS.solar);

    for (const d of c.devices) {
      const color = c.device_line_color === "device" ? d.color : COLORS.home;
      this._link(d.key, color);
      this._els.set(d.key, this._bubble(d.key, d.color, d.entity));
    }
    this._built = true;
  }

  // ---------- zoom / pan ----------

  _setupZoom(stage) {
    const svg = this._svg;
    const bar = document.createElement("div");
    bar.className = "zoom";
    for (const [label, title, fn] of [
      ["+", "Zoom in", () => this._zoomAt(1.5)],
      ["−", "Zoom out", () => this._zoomAt(1 / 1.5)],
      ["⟲", "Reset zoom", () => this._resetZoom()],
    ]) {
      const b = document.createElement("button");
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
      bar.appendChild(b);
    }
    stage.appendChild(bar);
    this._zoomBar = bar;

    // pinch on a trackpad arrives as ctrl+wheel; plain wheel keeps scrolling the page
    svg.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // mouse wheel ticks are big and few, trackpad pinch deltas small and many
      const f = Math.abs(e.deltaY) >= 40 ? (e.deltaY < 0 ? 1.2 : 1 / 1.2) : Math.exp(-e.deltaY * 0.01);
      this._zoomAt(f, e.clientX, e.clientY);
    }, { passive: false });

    svg.addEventListener("dblclick", (e) => {
      e.preventDefault();
      if (this._view.w < VB_W - 0.5) this._resetZoom();
      else this._zoomAt(2, e.clientX, e.clientY);
    });

    const pts = new Map();
    let last = null;    // previous centre/spread of the active pointers
    let moved = 0;

    const snapshot = () => {
      const p = [...pts.values()];
      const cx = p.reduce((s, q) => s + q.x, 0) / p.length;
      const cy = p.reduce((s, q) => s + q.y, 0) / p.length;
      const spread = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
      return { cx, cy, spread, n: p.length };
    };

    svg.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      last = snapshot();
      if (pts.size === 1) moved = 0;
    });

    svg.addEventListener("pointermove", (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const now = snapshot();
      if (!last || now.n !== last.n) { last = now; return; }
      const zoomed = this._view.w < VB_W - 0.5;
      if (now.n === 1 && !zoomed) { last = now; return; } // let the page scroll
      moved += Math.hypot(now.cx - last.cx, now.cy - last.cy) + Math.abs(now.spread - last.spread);
      if (moved > 4) {
        if (!svg.hasPointerCapture(e.pointerId)) svg.setPointerCapture(e.pointerId);
        svg.classList.add("panning");
      }
      if (now.n > 1 && last.spread > 0) this._zoomAt(now.spread / last.spread, now.cx, now.cy);
      this._panBy(now.cx - last.cx, now.cy - last.cy);
      last = now;
    });

    const end = (e) => {
      pts.delete(e.pointerId);
      last = pts.size ? snapshot() : null;
      if (!pts.size) svg.classList.remove("panning");
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);

    // a drag shouldn't count as a click on a bubble
    svg.addEventListener("click", (e) => {
      if (moved > 4) { e.stopPropagation(); e.preventDefault(); moved = 0; }
    }, true);
  }

  _zoomAt(factor, clientX, clientY) {
    const v = this._view;
    const rect = this._svg.getBoundingClientRect();
    if (!rect.width) return;
    const fx = clientX == null ? 0.5 : (clientX - rect.left) / rect.width;
    const fy = clientY == null ? 0.5 : (clientY - rect.top) / rect.height;
    const px = v.x + fx * v.w, py = v.y + fy * v.h;
    const w = clamp(v.w / factor, VB_W / this._config.max_zoom, VB_W);
    const h = (w * VB_H) / VB_W;
    this._view = { x: px - fx * w, y: py - fy * h, w, h };
    this._applyView();
  }

  _panBy(dxClient, dyClient) {
    const rect = this._svg.getBoundingClientRect();
    if (!rect.width) return;
    const v = this._view;
    v.x -= (dxClient / rect.width) * v.w;
    v.y -= (dyClient / rect.height) * v.h;
    this._applyView();
  }

  _resetZoom() {
    this._view = { x: 0, y: 0, w: VB_W, h: VB_H };
    this._applyView();
  }

  _applyView() {
    const v = this._view;
    v.x = clamp(v.x, 0, VB_W - v.w);
    v.y = clamp(v.y, 0, VB_H - v.h);
    this._svg.setAttribute("viewBox", `${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.w.toFixed(1)} ${v.h.toFixed(1)}`);
    const zoomed = v.w < VB_W - 0.5;
    this._svg.classList.toggle("zoomed", zoomed);
    this._zoomBar?.classList.toggle("active", zoomed);
  }

  _link(key, color) {
    const g = el("g", {}, this._linesLayer);
    const line = el("path", { class: "line", stroke: color, fill: "none" }, g);
    const flow = el("path", { class: "flow idle", stroke: color, fill: "none" }, g);
    flow.style.setProperty("--c", color);
    this._links.set(key, { g, line, flow });
  }

  _bubble(key, color, entity, icon) {
    const g = el("g", { class: "node" }, this._nodesLayer);
    const circle = el("circle", { class: "bubble glow", r: 30, stroke: color }, g);
    circle.style.setProperty("--c", color);
    const iconEl = icon ? el("path", { d: icon }, g) : null;
    if (iconEl) iconEl.style.fill = "var(--primary-text-color, #fff)";
    const val = el("text", { class: "val", "text-anchor": "middle" }, g);
    const name = el("text", { class: "name", "text-anchor": "middle" }, g);
    if (entity) g.addEventListener("click", () => this._moreInfo(entity));
    return { g, circle, val, name, icon: iconEl, nameKey: "" };
  }

  _batteryEl(entity) {
    const { w, h } = MAIN.battery;
    const g = el("g", { class: "node" }, this._nodesLayer);
    el("rect", { x: -w / 2 + w * 0.3, y: -h / 2 - 7, width: w * 0.4, height: 9, rx: 3,
                 fill: COLORS.battery }, g);
    const body = el("rect", { class: "bubble glow", x: -w / 2, y: -h / 2, width: w, height: h,
                              rx: 12, stroke: COLORS.battery }, g);
    body.style.setProperty("--c", COLORS.battery);
    const fill = el("rect", { x: -w / 2 + 7, width: w - 14, rx: 6, fill: "#9b6bff", opacity: 0.85 }, g);
    const soc = el("text", { class: "val", "text-anchor": "middle", y: -14, "font-size": 22 }, g);
    const val = el("text", { class: "val", "text-anchor": "middle", y: 12, "font-size": 13 }, g);
    // where the charge came from: solar, grid
    const split = [COLORS.solar, COLORS.grid].map((color) => ({
      dot: el("circle", { cx: -25, r: 3.5, fill: color, class: "hidden" }, g),
      txt: el("text", { x: -18, "font-size": 10.5, class: "name hidden" }, g),
    }));
    const tip = el("title", {}, g);
    if (entity) g.addEventListener("click", () => this._moreInfo(entity));
    return { g, fill, soc, val, split, tip };
  }

  _moreInfo(entityId) {
    const ev = new Event("hass-more-info", { bubbles: true, composed: true });
    ev.detail = { entityId };
    this.dispatchEvent(ev);
  }

  _setBubbleText(e, value, name, r, iconSize = 0) {
    const vs = clamp(r * 0.36, 9, 20);
    const ns = clamp(r * 0.25, 7, 12);
    const lines = Array.isArray(name) ? name : name ? wrap(name, r * 1.55, ns) : [];
    const iconH = iconSize ? iconSize + 2 : 0;
    const block = iconH + vs + (lines.length ? 3 + lines.length * ns * 1.1 : 0);
    let y = -block / 2;
    if (e.icon) {
      const s = iconSize / 24;
      e.icon.setAttribute("transform", `translate(${-iconSize / 2},${y}) scale(${s})`);
      y += iconH;
    }
    e.val.setAttribute("font-size", vs.toFixed(1));
    e.val.setAttribute("y", (y + vs / 2).toFixed(1));
    e.val.textContent = value;
    y += vs + 3;

    const key = `${name}|${ns.toFixed(1)}|${r.toFixed(0)}`;
    if (key !== e.nameKey) {
      e.nameKey = key;
      e.name.textContent = "";
      e.name.setAttribute("font-size", ns.toFixed(1));
      for (const line of lines) {
        const ts = el("tspan", { x: 0 }, e.name);
        ts.textContent = line;
      }
    }
    [...e.name.children].forEach((ts, i) => ts.setAttribute("y", (y + ns * 0.55 + i * ns * 1.1).toFixed(1)));
  }

  // ---------- layout ----------

  _layout(items) {
    const c = this._config;
    const fixed = [{ x: this._home.x, y: this._home.y, r: this._home.r + 4 }];
    const segs = [];
    for (const k of ["grid", "solar", "battery"]) {
      if (!c[k]) continue;
      const m = MAIN[k];
      fixed.push({ x: m.x, y: m.y, r: m.r + 4 });
      segs.push([this._home.x, this._home.y, m.x, m.y]);
    }

    // shrink everything if the bubbles can't fit
    const avail = VB_W * VB_H * 0.5 - fixed.reduce((s, f) => s + Math.PI * f.r * f.r, 0);
    const need = items.reduce((s, it) => s + Math.PI * (it.r + GAP / 2) ** 2, 0);
    const shrink = need > avail ? Math.sqrt(avail / need) : 1;

    const n = items.length;
    const top = items.filter((it) => !it.parent).length;
    const byKey = new Map();
    const kids = new Map();
    let ti = 0;
    const nodes = items.map((it) => {
      const r = it.r * shrink;
      let p = this._pos.get(it.key);
      const parent = it.parent ? byKey.get(it.parent) : null;
      if (!p && parent) {
        // start just beyond the parent, fanning out if it has several children
        const k = kids.get(parent.key) || 0;
        kids.set(parent.key, k + 1);
        const base = Math.atan2(parent.y - this._home.y, parent.x - this._home.x);
        const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.6;
        const d = parent.r + r + c.spoke * 0.9;
        p = { x: parent.x + Math.cos(a) * d, y: parent.y + Math.sin(a) * d };
      } else if (!p) {
        const a = ((-140 + (280 * (ti + 0.5)) / top) * Math.PI) / 180;
        const d = this._home.r + c.spoke + r + (ti % 2 ? 85 : 0);
        p = { x: this._home.x + Math.cos(a) * d, y: this._home.y + Math.sin(a) * d };
      }
      if (!it.parent) ti++;
      const node = { key: it.key, r, x: p.x, y: p.y, parent };
      byKey.set(it.key, node);
      return node;
    });
    const home = { x: this._home.x, y: this._home.y, r: this._home.r };
    const anchor = (a) => a.parent || home;

    for (let iter = 0; iter < 300; iter++) {
      // gentle pull toward home, or toward the parent for children
      for (const a of nodes) {
        const h = anchor(a);
        const dx = a.x - h.x, dy = a.y - h.y;
        const d = Math.hypot(dx, dy) || 1e-3;
        const gap = a.parent ? c.spoke * 0.9 : c.spoke;
        const k = (d - (h.r + a.r + gap)) * (a.parent ? 0.06 : 0.03);
        a.x -= (dx / d) * k;
        a.y -= (dy / d) * k;
      }
      // bubbles don't overlap each other
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = nodes[i], b = nodes[j];
          let dx = b.x - a.x, dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          const min = a.r + b.r + GAP;
          if (d >= min) continue;
          if (d < 1e-3) { dx = Math.cos(i + j); dy = Math.sin(i + j); d = 1; }
          const push = (min - d) / 2;
          a.x -= (dx / d) * push; a.y -= (dy / d) * push;
          b.x += (dx / d) * push; b.y += (dy / d) * push;
        }
      }
      // ...or the fixed nodes
      for (const a of nodes) {
        for (const f of fixed) {
          const dx = a.x - f.x, dy = a.y - f.y;
          const d = Math.hypot(dx, dy) || 1e-3;
          const min = a.r + f.r + GAP;
          if (d < min) { a.x += (dx / d) * (min - d); a.y += (dy / d) * (min - d); }
        }
      }
      // keep bubbles off other lines
      for (const a of nodes) {
        const lines = segs.concat(nodes
          .filter((b) => b !== a && b.parent !== a)
          .map((b) => [anchor(b).x, anchor(b).y, b.x, b.y]));
        lines.forEach(([ax, ay, bx, by], i) => {
          const main = i < segs.length; // grid/solar/battery lines push harder
          const s = segDist(a.x, a.y, ax, ay, bx, by);
          const min = a.r + (main ? 8 : 5);
          if (s.d >= min || s.t >= 1) return;
          let dx = a.x - s.cx, dy = a.y - s.cy;
          let d = s.d;
          if (d < 1e-3) { dx = -(by - ay); dy = bx - ax; d = Math.hypot(dx, dy) || 1; }
          const push = (min - d) * (main ? 1 : 0.5);
          a.x += (dx / d) * push;
          a.y += (dy / d) * push;
        });
      }
      for (const a of nodes) {
        a.x = clamp(a.x, a.r + 4, VB_W - a.r - 4);
        a.y = clamp(a.y, a.r + 4, VB_H - a.r - 4);
      }
    }

    for (const a of nodes) this._pos.set(a.key, { x: a.x, y: a.y });
    return nodes.map(({ parent, ...rest }) => rest);
  }

  // ---------- update ----------

  _update() {
    if (!this._built) this._build();
    const c = this._config;

    const src = this._sources();

    // device values
    let tracked = 0;
    const devs = c.devices.map((d) => {
      if (d.other) return { d, w: null };
      const w = this._deviceValue(d);
      // children are already inside their parent's reading
      if (w != null && !d.parent) tracked += Math.max(w, 0);
      return { d, w };
    });
    const other = devs.find((x) => x.d.other);
    if (other) other.w = Math.max(src.home - tracked, 0);

    const hidden = new Set();
    for (const { d, w } of devs) {
      if ((d.parent && hidden.has(d.parent)) || (c.hide_zero && (w ?? 0) < c.zero_threshold)) hidden.add(d.key);
    }
    const visible = devs.filter(({ d }) => !hidden.has(d.key));
    const placed = this._layout(visible.map(({ d, w }) => ({ key: d.key, parent: d.parent, r: this._radius(w) })));

    // targets for animation
    const target = (key, x, y, r) => {
      const a = this._anim.get(key);
      if (!a) this._anim.set(key, { cur: { x, y, r }, target: { x, y, r } });
      else a.target = { x, y, r };
    };
    target("home", this._home.x, this._home.y, this._home.r);
    for (const k of ["grid", "solar", "battery"]) if (c[k]) target(k, MAIN[k].x, MAIN[k].y, MAIN[k].r);
    const shown = new Set();
    for (const p of placed) { target(p.key, p.x, p.y, p.r); shown.add(p.key); }

    // values and text
    const f = this._flows(src);
    this._values = {
      home: src.home, solar: src.solar, grid: this._gridLabel(src),
      homeSources: { solar: f.solarToHome, grid: f.gridToHome, battery: f.batteryToHome },
      batteryCharge: {
        total: src.charge, solar: f.solarToBattery, grid: f.gridToBattery,
        estimated: src.gridCharge == null,
      },
    };
    for (const { d, w } of devs) {
      const e = this._els.get(d.key);
      const on = shown.has(d.key);
      e.g.classList.toggle("hidden", !on);
      this._links.get(d.key).g.classList.toggle("hidden", !on);
      e.g.classList.toggle("unavailable", w == null);
      e.text = { value: this._fmt(w), name: d.name || this._friendly(d.entity) };
      this._setFlow(d.key, w ?? 0);
    }

    this._setFlow("grid-home", f.gridToHome);
    this._setFlow("battery-home", f.batteryToHome);
    this._setFlow("grid-battery", f.gridToBattery - f.batteryToGrid);
    this._setFlow("solar-home", f.solarToHome);
    this._setFlow("solar-battery", f.solarToBattery);
    this._setFlow("solar-grid", f.solarToGrid);

    // battery state
    if (c.battery) {
      const e = this._els.get("battery");
      const soc = src.soc;
      const label = this._batteryLabel(src, f);
      const parts = label.split || [];
      e.soc.textContent = label.top;
      e.soc.setAttribute("font-size", label.topSize);
      e.soc.setAttribute("y", parts.length ? -32 : -14);
      e.val.textContent = label.bottom;
      e.val.setAttribute("y", parts.length ? 32 : 12);
      e.split.forEach((p, i) => {
        const text = parts[i];
        p.dot.classList.toggle("hidden", text == null);
        p.txt.classList.toggle("hidden", text == null);
        if (text == null) return;
        const y = -9 + i * 17;
        p.dot.setAttribute("cy", y);
        p.txt.setAttribute("y", y);
        p.txt.textContent = text;
      });
      e.tip.textContent = label.tip || "";
      const { h } = MAIN.battery;
      const fh = (h - 14) * clamp((soc ?? 0) / 100, 0, 1);
      e.fill.setAttribute("height", fh.toFixed(1));
      e.fill.setAttribute("y", (h / 2 - 7 - fh).toFixed(1));
      e.fill.setAttribute("opacity", fh > 0 ? 0.85 : 0);
    }

    this._kick();
  }

  _friendly(id) {
    return this._hass.states[id]?.attributes?.friendly_name || id || "";
  }

  // flow > 0 runs dots from first to second node, < 0 the other way
  _setFlow(key, w) {
    const l = this._links.get(key);
    if (!l) return;
    const a = Math.abs(w);
    const on = a > 0 && a >= this._config.zero_threshold;
    l.line.classList.toggle("idle", !on);
    l.flow.classList.toggle("idle", !on);
    l.reverse = w < 0;
    if (on) {
      // ~80 units/s at 10 W up to ~400 units/s at 10 kW
      const dur = clamp(2.4 - Math.log10(Math.max(this._speedValue(a), 1)) * 0.45, 0.4, 2.2);
      l.flow.style.animationDuration = `${dur.toFixed(2)}s`;
    }
  }

  _kick() {
    if (!this._raf) this._raf = requestAnimationFrame(() => this._frame());
  }

  _frame() {
    this._raf = null;
    let moving = false;
    for (const a of this._anim.values()) {
      for (const k of ["x", "y", "r"]) {
        const diff = a.target[k] - a.cur[k];
        if (Math.abs(diff) > 0.05) { a.cur[k] += diff * 0.18; moving = true; }
        else a.cur[k] = a.target[k];
      }
    }
    this._draw();
    if (moving) this._kick();
  }

  _draw() {
    const c = this._config;
    const cur = (k) => this._anim.get(k)?.cur;
    const { home, solar, grid } = this._values;

    // home
    const h = this._els.get("home");
    h.g.setAttribute("transform", `translate(${this._home.x},${this._home.y})`);
    h.circle.setAttribute("r", this._home.r);
    if (h.sources) this._drawHouseSources(h, home, this._values.homeSources, this._values.batteryCharge);
    else this._setBubbleText(h, this._fmt(home), "House", this._home.r, 18);

    if (c.grid) {
      const e = this._els.get("grid"), m = MAIN.grid;
      e.g.setAttribute("transform", `translate(${m.x},${m.y})`);
      e.circle.setAttribute("r", m.r);
      this._setBubbleText(e, grid.value, grid.name, m.r, 16);
    }
    if (c.solar) {
      const e = this._els.get("solar"), m = MAIN.solar;
      e.g.setAttribute("transform", `translate(${m.x},${m.y})`);
      e.circle.setAttribute("r", m.r);
      this._setBubbleText(e, this._fmt(solar), "Solar", m.r);
    }
    if (c.battery) {
      const m = MAIN.battery;
      this._els.get("battery").g.setAttribute("transform", `translate(${m.x},${m.y})`);
    }

    for (const d of c.devices) {
      const p = cur(d.key);
      if (!p) continue;
      const e = this._els.get(d.key);
      e.g.setAttribute("transform", `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
      e.circle.setAttribute("r", p.r.toFixed(1));
      if (e.text) this._setBubbleText(e, e.text.value, e.text.name, p.r);
      this._placeLink(d.key, (d.parent && cur(d.parent)) || this._home, p);
    }

    const pt = (k) => (k === "home" ? this._home : MAIN[k]);
    for (const key of ["grid-home", "battery-home", "grid-battery", "solar-home", "solar-battery", "solar-grid"]) {
      if (!this._links.has(key)) continue;
      const [from, to] = key.split("-");
      // solar -> battery would run straight through the grid bubble, so bend it out left
      this._placeLink(key, pt(from), pt(to), key === "solar-battery" && c.grid ? 110 : 0);
    }
  }

  _drawHouseSources(h, total, by, chg) {
    const r = this._home.r;
    const icon = 16, vs = 18, ls = 14;
    const n = h.sources.length;
    const charging = !!h.charge && chg.total >= this._config.zero_threshold;
    let y = -(icon + 2 + vs + 4 + (n + (charging ? 1 : 0)) * ls) / 2;
    h.icon.setAttribute("transform", `translate(${-icon / 2},${y}) scale(${icon / 24})`);
    y += icon + 2;
    h.val.setAttribute("font-size", vs);
    h.val.setAttribute("y", (y + vs / 2).toFixed(1));
    h.val.textContent = this._fmt(total);
    h.name.textContent = "";
    h.nameKey = "";
    y += vs + 4;

    const sum = h.sources.reduce((acc, s) => acc + Math.max(by[s.key] || 0, 0), 0);
    const circ = 2 * Math.PI * r;
    let start = 0;
    const tip = [];
    h.sources.forEach((s, i) => {
      const v = Math.max(by[s.key] || 0, 0);
      const ly = y + ls / 2 + i * ls;
      s.dot.setAttribute("cy", ly.toFixed(1));
      s.txt.setAttribute("y", ly.toFixed(1));
      s.txt.textContent = this._fmt(v);
      const len = sum > 0 ? (circ * v) / sum : 0;
      s.arc.setAttribute("r", r);
      s.arc.setAttribute("stroke-dasharray", `${len.toFixed(1)} ${(circ - len).toFixed(1)}`);
      s.arc.setAttribute("stroke-dashoffset", (-start).toFixed(1));
      start += len;
      tip.push(`${this._fmt(v)} from ${s.key}`);
    });
    let text = `House ${this._fmt(total)}: ${tip.join(", ")}`;
    if (h.charge) {
      const c = h.charge;
      c.t.classList.toggle("hidden", !charging);
      if (charging) {
        const ly = y + ls / 2 + n * ls + 2;
        c.t.setAttribute("y", ly.toFixed(1));
        c.arrow.textContent = "↓";
        c.sd.textContent = "● ";
        c.sv.textContent = `${this._fmt(chg.solar)} `;
        c.gd.textContent = "● ";
        c.gv.textContent = this._fmt(chg.grid);
        text += `. Battery charging ${this._fmt(chg.total)}: ${this._fmt(chg.solar)} from solar, ` +
          `${this._fmt(chg.grid)} from grid${chg.estimated ? " (estimated)" : ""}`;
      }
    }
    h.tip.textContent = text;
  }

  // bend > 0 curves the line to the left of a -> b
  _placeLink(key, a, b, bend = 0) {
    const l = this._links.get(key);
    if (!l) return;
    const [s, t] = l.reverse ? [b, a] : [a, b];
    let d = `M${s.x.toFixed(1)},${s.y.toFixed(1)} `;
    if (bend) {
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const cx = (a.x + b.x) / 2 + ((b.y - a.y) / len) * bend;
      const cy = (a.y + b.y) / 2 - ((b.x - a.x) / len) * bend;
      d += `Q${cx.toFixed(1)},${cy.toFixed(1)} `;
    } else {
      d += "L";
    }
    d += `${t.x.toFixed(1)},${t.y.toFixed(1)}`;
    l.line.setAttribute("d", d);
    l.flow.setAttribute("d", d);
  }
}

// statistics periods for the energy card
const PERIODS = {
  today: { period: "day" },
  yesterday: { period: "day", offset: -1 },
  this_week: { period: "week" },
  last_week: { period: "week", offset: -1 },
  this_month: { period: "month" },
  last_month: { period: "month", offset: -1 },
  this_year: { period: "year" },
};

// Same card, but kWh over a period, from Home Assistant's long-term statistics.
class RadialEnergyFlowCard extends RadialPowerFlowCard {
  static getStubConfig() {
    return { title: "Daily Consumption", grid: { import: "", export: "" }, devices: [] };
  }

  _defaults(c) {
    if (c.period && !PERIODS[c.period]) {
      throw new Error(`period must be one of: ${Object.keys(PERIODS).join(", ")}`);
    }
    return {
      max_value: c.max_energy ?? 10,
      zero_threshold: c.zero_threshold ?? 0.01,
      period: c.period || "today",
      refresh: Math.max(c.refresh_interval ?? 60, 10) * 1000,
    };
  }

  setConfig(config) {
    this._stats = new Map();
    this._fetched = false;
    super.setConfig(config);
    this._restartTimer();
    if (this._hass) this._fetch();
  }

  set hass(hass) {
    super.hass = hass;
    if (!this._fetched && this._config) this._fetch();
  }

  connectedCallback() {
    this._restartTimer();
    if (this._hass && this._config) this._fetch();
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    this._timer = null;
  }

  _restartTimer() {
    clearInterval(this._timer);
    if (this.isConnected && this._config) {
      this._timer = setInterval(() => this._fetch(), this._config.refresh);
    }
  }

  // every energy sensor the card reads, with whether to use its state as-is
  _energyIds() {
    const c = this._config;
    const ids = new Map();
    const add = (id, useState) => { if (id) ids.set(id, !!useState); };
    add(c.grid?.import ?? c.grid?.entity, c.grid?.use_state);
    add(c.grid?.export, c.grid?.use_state);
    add(c.battery?.charge, c.battery?.use_state);
    add(c.battery?.discharge, c.battery?.use_state);
    add(c.battery?.charge_from_grid, c.battery?.use_state);
    add(c.solar?.entity, c.solar?.use_state);
    add(c.home?.entity, c.home?.use_state);
    for (const d of c.devices) if (!d.other) add(d.entity, d.use_state);
    return ids;
  }

  _stateKwh(id) {
    const s = this._hass.states[id];
    let v = parseFloat(s?.state);
    if (!Number.isFinite(v)) return null;
    const unit = String(s.attributes?.unit_of_measurement || "kWh").toLowerCase();
    if (unit === "wh") v /= 1000;
    else if (unit === "mwh") v *= 1000;
    return v;
  }

  async _fetch() {
    if (!this._hass || !this._config || this._fetching) return;
    this._fetching = true;
    this._fetched = true;
    const calendar = PERIODS[this._config.period];
    try {
      const results = await Promise.all([...this._energyIds()].map(async ([id, useState]) => {
        if (useState) return [id, this._stateKwh(id)];
        try {
          const r = await this._hass.callWS({
            type: "recorder/statistic_during_period",
            statistic_id: id,
            calendar,
            types: ["change"],
            units: { energy: "kWh" },
          });
          return [id, r?.change ?? null];
        } catch (err) {
          return [id, null];
        }
      }));
      this._stats = new Map(results);
    } finally {
      this._fetching = false;
    }
    this._update();
  }

  _kwh(id) {
    const v = id ? this._stats.get(id) : null;
    return v == null ? null : v;
  }

  _fmt(v) { return fmtEnergy(v); }

  // treat 1 kWh like 1 kW for dot speed
  _speedValue(v) { return v * 1000; }

  _deviceValue(d) { return this._kwh(d.entity); }

  _sources() {
    const c = this._config;
    const k = (id) => Math.max(this._kwh(id) ?? 0, 0);
    const imp = k(c.grid?.import ?? c.grid?.entity);
    const exp = k(c.grid?.export);
    const charge = k(c.battery?.charge);
    const discharge = k(c.battery?.discharge);
    const solar = k(c.solar?.entity);
    const home = c.home ? k(c.home.entity) : Math.max(imp + solar + discharge - exp - charge, 0);
    const gridCharge = c.battery?.charge_from_grid ? k(c.battery.charge_from_grid) : null;
    return { imp, exp, charge, discharge, solar, home, gridCharge, soc: this._soc(c.battery) };
  }

  _gridLabel(s) {
    return {
      value: `→ ${this._fmt(s.imp)}`,
      name: s.exp >= this._config.zero_threshold ? [`← ${this._fmt(s.exp)}`, "Grid"] : "Grid",
    };
  }

  _batteryLabel(s, f) {
    const out = { top: `↓ ${this._fmt(s.charge)}`, topSize: 13, bottom: `↑ ${this._fmt(s.discharge)}` };
    if (s.charge >= this._config.zero_threshold && (this._config.solar || s.gridCharge != null)) {
      out.split = [this._fmt(f.solarToBattery), this._fmt(f.gridToBattery)];
      out.tip = `Charged ${this._fmt(s.charge)}: ${this._fmt(f.solarToBattery)} from solar, ` +
        `${this._fmt(f.gridToBattery)} from grid${s.gridCharge == null ? " (estimated)" : ""}`;
    }
    return out;
  }
}

const register = (type, cls, name, description) => {
  if (customElements.get(type)) return;
  customElements.define(type, cls);
  window.customCards = window.customCards || [];
  window.customCards.push({ type, name, description });
};

register("radial-power-flow-card", RadialPowerFlowCard, "Radial Power Flow Card",
  "Home in the middle, every device around it, bubbles sized by power.");
register("radial-energy-flow-card", RadialEnergyFlowCard, "Radial Energy Flow Card",
  "Same radial layout, bubbles sized by energy used today (or another period).");
console.info(`%c RADIAL-POWER-FLOW-CARD %c v${RPF_VERSION} `,
  "background:#4f7cff;color:#fff", "background:#222;color:#fff");
