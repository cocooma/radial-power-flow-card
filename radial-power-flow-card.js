/*
 * Radial Power Flow Card
 * Home in the middle, any number of devices around it.
 * Bubble size follows the device's current power.
 */
const RPF_VERSION = "0.2.0";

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

// accepts "sensor.x" or { entity: "sensor.x", ... }
const norm = (c) => (!c ? null : typeof c === "string" ? { entity: c } : { ...c });

// greedy word wrap, max 4 lines
const wrap = (text, maxW, size) => {
  const maxChars = Math.max(4, Math.floor(maxW / (size * 0.56)));
  const lines = [];
  let cur = "";
  for (const word of String(text).split(/\s+/)) {
    if (!cur) cur = word;
    else if ((cur + " " + word).length <= maxChars) cur += " " + word;
    else { lines.push(cur); cur = word; }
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
      devices: c.devices.map((d, i) => {
        const n = norm(d);
        return { ...n, key: `d${i}`, color: n.color || PALETTE[i % PALETTE.length] };
      }),
      min_radius: c.min_radius ?? 28,
      max_radius: c.max_radius ?? 60,
      max_power: c.max_power ?? 3000,
      scale: c.scale || "sqrt",
      hide_zero: !!c.hide_zero,
      zero_threshold: c.zero_threshold ?? 1,
      show_other: !!c.show_other,
      zoom: c.zoom !== false,
      max_zoom: c.max_zoom ?? 4,
      other_name: c.other_name || "Other",
      device_line_color: c.device_line_color || "home",
      spoke: c.spoke_length ?? 45,
    };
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
    const { min_radius: lo, max_radius: hi, max_power: m, scale } = this._config;
    const f = clamp(Math.max(p || 0, 0) / m, 0, 1);
    const t =
      scale === "linear" ? f :
      scale === "log" ? Math.log10(1 + 9 * f) :
      scale === "fixed" ? 0 :
      Math.sqrt(f); // area roughly follows power
    return lo + (hi - lo) * t;
  }

  // split grid / solar / battery into the individual flows
  _flows(G, B, S, home) {
    const charge = Math.max(-B, 0), discharge = Math.max(B, 0);
    const imp = Math.max(G, 0);
    const solarToBattery = Math.min(S, charge);
    const solarLeft = S - solarToBattery;
    const solarToHome = Math.min(solarLeft, home);
    const solarToGrid = Math.max(solarLeft - solarToHome, 0);
    const gridToBattery = Math.max(charge - solarToBattery, 0);
    const batteryToHome = Math.min(discharge, Math.max(home - solarToHome, 0));
    const batteryToGrid = Math.max(discharge - batteryToHome, 0);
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
    this._els.set("home", this._bubble("home", COLORS.home, c.home?.entity, ICONS.home));
    if (c.grid) this._els.set("grid", this._bubble("grid", COLORS.grid, c.grid.entity, ICONS.flash));
    if (c.solar) this._els.set("solar", this._bubble("solar", COLORS.solar, c.solar.entity));
    if (c.battery) this._els.set("battery", this._batteryEl(c.battery.entity));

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
    const line = el("line", { class: "line", stroke: color }, g);
    const flow = el("line", { class: "flow idle", stroke: color }, g);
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
    if (entity) g.addEventListener("click", () => this._moreInfo(entity));
    return { g, fill, soc, val };
  }

  _moreInfo(entityId) {
    const ev = new Event("hass-more-info", { bubbles: true, composed: true });
    ev.detail = { entityId };
    this.dispatchEvent(ev);
  }

  _setBubbleText(e, value, name, r, iconSize = 0) {
    const vs = clamp(r * 0.36, 9, 20);
    const ns = clamp(r * 0.25, 7, 12);
    const lines = name ? wrap(name, r * 1.55, ns) : [];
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
    const fixed = [{ x: HOME.x, y: HOME.y, r: HOME.r + 4 }];
    const segs = [];
    for (const k of ["grid", "solar", "battery"]) {
      if (!c[k]) continue;
      const m = MAIN[k];
      fixed.push({ x: m.x, y: m.y, r: m.r + 4 });
      segs.push([HOME.x, HOME.y, m.x, m.y]);
    }

    // shrink everything if the bubbles can't fit
    const avail = VB_W * VB_H * 0.5 - fixed.reduce((s, f) => s + Math.PI * f.r * f.r, 0);
    const need = items.reduce((s, it) => s + Math.PI * (it.r + GAP / 2) ** 2, 0);
    const shrink = need > avail ? Math.sqrt(avail / need) : 1;

    const n = items.length;
    const nodes = items.map((it, i) => {
      const r = it.r * shrink;
      let p = this._pos.get(it.key);
      if (!p) {
        const a = ((-140 + (280 * (i + 0.5)) / n) * Math.PI) / 180;
        const d = HOME.r + c.spoke + r + (i % 2 ? 85 : 0);
        p = { x: HOME.x + Math.cos(a) * d, y: HOME.y + Math.sin(a) * d };
      }
      return { key: it.key, r, x: p.x, y: p.y };
    });

    for (let iter = 0; iter < 300; iter++) {
      // gentle pull toward home
      for (const a of nodes) {
        const dx = a.x - HOME.x, dy = a.y - HOME.y;
        const d = Math.hypot(dx, dy) || 1e-3;
        const k = (d - (HOME.r + a.r + c.spoke)) * 0.03;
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
        const lines = segs.concat(nodes.filter((b) => b !== a).map((b) => [HOME.x, HOME.y, b.x, b.y]));
        for (const [ax, ay, bx, by] of lines) {
          const s = segDist(a.x, a.y, ax, ay, bx, by);
          const min = a.r + 5;
          if (s.d >= min || s.t >= 1) continue;
          let dx = a.x - s.cx, dy = a.y - s.cy;
          let d = s.d;
          if (d < 1e-3) { dx = -(by - ay); dy = bx - ax; d = Math.hypot(dx, dy) || 1; }
          const push = (min - d) * 0.5;
          a.x += (dx / d) * push;
          a.y += (dy / d) * push;
        }
      }
      for (const a of nodes) {
        a.x = clamp(a.x, a.r + 4, VB_W - a.r - 4);
        a.y = clamp(a.y, a.r + 4, VB_H - a.r - 4);
      }
    }

    for (const a of nodes) this._pos.set(a.key, { x: a.x, y: a.y });
    return nodes;
  }

  // ---------- update ----------

  _update() {
    if (!this._built) this._build();
    const c = this._config;

    const G = this._watts(c.grid) ?? 0;
    const B = this._watts(c.battery) ?? 0;
    const S = Math.max(this._watts(c.solar) ?? 0, 0);
    const homeW = c.home ? this._watts(c.home) ?? 0 : Math.max(G + B + S, 0);

    // device values
    let tracked = 0;
    const devs = c.devices.map((d) => {
      if (d.other) return { d, w: null };
      const w = this._watts(d);
      if (w != null) tracked += Math.max(w, 0);
      return { d, w };
    });
    const other = devs.find((x) => x.d.other);
    if (other) other.w = Math.max(homeW - tracked, 0);

    const visible = devs.filter(({ w }) => !(c.hide_zero && (w ?? 0) < c.zero_threshold));
    const placed = this._layout(visible.map(({ d, w }) => ({ key: d.key, r: this._radius(w) })));

    // targets for animation
    const target = (key, x, y, r) => {
      const a = this._anim.get(key);
      if (!a) this._anim.set(key, { cur: { x, y, r }, target: { x, y, r } });
      else a.target = { x, y, r };
    };
    target("home", HOME.x, HOME.y, HOME.r);
    for (const k of ["grid", "solar", "battery"]) if (c[k]) target(k, MAIN[k].x, MAIN[k].y, MAIN[k].r);
    const shown = new Set();
    for (const p of placed) { target(p.key, p.x, p.y, p.r); shown.add(p.key); }

    // values and text
    this._values = { homeW, G, B, S };
    for (const { d, w } of devs) {
      const e = this._els.get(d.key);
      const on = shown.has(d.key);
      e.g.classList.toggle("hidden", !on);
      this._links.get(d.key).g.classList.toggle("hidden", !on);
      e.g.classList.toggle("unavailable", w == null);
      e.text = { value: fmt(w), name: d.name || this._friendly(d.entity) };
      this._setFlow(d.key, w ?? 0);
    }

    const f = this._flows(G, B, S, homeW);
    this._setFlow("grid-home", f.gridToHome);
    this._setFlow("battery-home", f.batteryToHome);
    this._setFlow("grid-battery", f.gridToBattery - f.batteryToGrid);
    this._setFlow("solar-home", f.solarToHome);
    this._setFlow("solar-battery", f.solarToBattery);
    this._setFlow("solar-grid", f.solarToGrid);

    // battery state
    if (c.battery) {
      const e = this._els.get("battery");
      const soc = this._soc(c.battery);
      e.soc.textContent = soc == null ? "" : `${Math.round(soc)}%`;
      e.val.textContent = B === 0 ? fmt(0) : `${B < 0 ? "↓" : "↑"} ${fmt(B)}`;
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
    const on = a >= (this._config.zero_threshold || 1);
    l.line.classList.toggle("idle", !on);
    l.flow.classList.toggle("idle", !on);
    l.reverse = w < 0;
    if (on) {
      // ~80 units/s at 10 W up to ~400 units/s at 10 kW
      const dur = clamp(2.4 - Math.log10(a) * 0.45, 0.4, 2.2);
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
    const { homeW, G, S } = this._values;

    // home
    const h = this._els.get("home");
    h.g.setAttribute("transform", `translate(${HOME.x},${HOME.y})`);
    h.circle.setAttribute("r", HOME.r);
    this._setBubbleText(h, fmt(homeW), "House", HOME.r, 18);

    if (c.grid) {
      const e = this._els.get("grid"), m = MAIN.grid;
      e.g.setAttribute("transform", `translate(${m.x},${m.y})`);
      e.circle.setAttribute("r", m.r);
      const arrow = G > 0 ? "→ " : G < 0 ? "← " : "";
      this._setBubbleText(e, arrow + fmt(G), "Grid", m.r, 16);
    }
    if (c.solar) {
      const e = this._els.get("solar"), m = MAIN.solar;
      e.g.setAttribute("transform", `translate(${m.x},${m.y})`);
      e.circle.setAttribute("r", m.r);
      this._setBubbleText(e, fmt(S), "Solar", m.r);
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
      this._placeLink(d.key, HOME, p);
    }

    const pt = (k) => (k === "home" ? HOME : MAIN[k]);
    for (const key of ["grid-home", "battery-home", "grid-battery", "solar-home", "solar-battery", "solar-grid"]) {
      if (!this._links.has(key)) continue;
      const [from, to] = key.split("-");
      this._placeLink(key, pt(from), pt(to));
    }
  }

  _placeLink(key, a, b) {
    const l = this._links.get(key);
    if (!l) return;
    const [s, t] = l.reverse ? [b, a] : [a, b];
    for (const line of [l.line, l.flow]) {
      line.setAttribute("x1", s.x.toFixed(1));
      line.setAttribute("y1", s.y.toFixed(1));
      line.setAttribute("x2", t.x.toFixed(1));
      line.setAttribute("y2", t.y.toFixed(1));
    }
  }
}

if (!customElements.get("radial-power-flow-card")) {
  customElements.define("radial-power-flow-card", RadialPowerFlowCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "radial-power-flow-card",
    name: "Radial Power Flow Card",
    description: "Home in the middle, every device around it, bubbles sized by power.",
  });
  console.info(`%c RADIAL-POWER-FLOW-CARD %c v${RPF_VERSION} `,
    "background:#4f7cff;color:#fff", "background:#222;color:#fff");
}
