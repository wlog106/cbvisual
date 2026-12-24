// Where the viewer stands: world point at the top-left corner and pixels per world unit.
import { fileOf } from './graph.js';
import { LINE, boxOf, linesBox } from './layout.js';

const MAX_EM = 44; // the code font never needs to be larger than this, in pixels

export class Camera {
  constructor() {
    this.x = 0;
    this.y = 0;
    this.k = 1;
    this.w = 1; // viewport, in pixels
    this.h = 1;
    this.root = null;
    this.smallest = 1; // smallest code font on the map, in world units
    this.inset = { l: 0, t: 0, r: 0, b: 0 }; // parts of the viewport under panels
    this.trip = null;
  }

  sx(x) {
    return (x - this.x) * this.k;
  }
  sy(y) {
    return (y - this.y) * this.k;
  }
  boxOf(n) {
    return boxOf(n);
  }
  rect(n) {
    const b = boxOf(n);
    return { x: this.sx(b.x), y: this.sy(b.y), w: b.w * this.k, h: b.h * this.k };
  }
  /** World point under a pixel. */
  at(px, py) {
    return [this.x + px / this.k, this.y + py / this.k];
  }
  /** Centre of the part of the viewport not covered by panels, in pixels. */
  middle() {
    const i = this.inset;
    return [i.l + (this.w - i.l - i.r) / 2, i.t + (this.h - i.t - i.b) / 2];
  }

  /** The whole view as [centre x, centre y, k]. */
  get() {
    return [this.x + this.w / 2 / this.k, this.y + this.h / 2 / this.k, this.k];
  }
  set([x, y, k]) {
    this.k = k;
    this.x = x - this.w / 2 / k;
    this.y = y - this.h / 2 / k;
  }

  clampK(k) {
    const min = 0.4 * Math.min(this.w / this.root.w, this.h / this.root.h);
    return Math.min(MAX_EM / this.smallest, Math.max(min, k));
  }
  /** Zoom by a factor, but not until the screen shows a few huge letters, or the gap between two files. */
  closer(factor, was, x, y) {
    const k = this.clampK(was * factor);
    if (factor <= 1) return k;
    let near = null;
    let least = Infinity;
    const look = (n) => {
      const d = Math.hypot(Math.max(n.x - x, 0, x - n.x - n.w), Math.max(n.y - y, 0, y - n.y - n.h));
      if (d >= least) return;
      if (n.type === 'dir') n.kids.forEach(look);
      else [near, least] = [n, d];
    };
    look(this.root);
    if (!near) return k;
    const limit = Math.min(MAX_EM / near.text.em, (Math.min(this.w, this.h) * 0.3) / least);
    return Math.min(k, Math.max(was, limit));
  }

  /** The view that fits a box between the panels. */
  fit(b, k = null, share = 0.94) {
    const i = this.inset;
    const w = Math.max(80, this.w - i.l - i.r);
    const h = Math.max(80, this.h - i.t - i.b);
    k = this.clampK(k ?? share * Math.min(w / b.w, h / b.h));
    // Too big to fit at a given scale: start at its top left, where reading starts.
    const cx = b.w * k > w * 0.96 ? b.x + (w * 0.48) / k : b.x + b.w / 2;
    const cy = b.h * k > h * 0.86 ? b.y + (h * 0.44) / k : b.y + b.h / 2;
    return [cx + (i.r - i.l) / 2 / k, cy + (i.b - i.t) / 2 / k, k];
  }
  /** Where to stand to look at a node: folders and files fit, symbols come up at reading size. */
  viewOf(n, line = null) {
    if (n.type === 'dir' || (n.type === 'file' && line === null)) return this.fit(n);
    const f = fileOf(n);
    // From its top, unless a line further down is meant.
    const box = n.type === 'sym' && (line === null || line === n.line) ? boxOf(n) : linesBox(f, line, line)[0];
    return this.fit(box, (this.w < 700 ? 11 : 13) / f.text.em);
  }

  zoomAt(px, py, factor) {
    const [x, y] = this.at(px, py);
    this.trip = null;
    this.k = this.closer(factor, this.k, x, y);
    this.x = x - px / this.k;
    this.y = y - py / this.k;
    this.hold();
  }
  /** The view after zooming by a factor around a pixel, or around the visible centre. */
  zoomed(factor, [px, py] = this.middle()) {
    // Pressed again in mid-flight: go on from where that flight is heading.
    const [cx, cy, was] = this.goal();
    const k = this.closer(factor, was, cx + (px - this.w / 2) / was, cy + (py - this.h / 2) / was);
    const away = 1 / k - 1 / was;
    return this.held([cx + (this.w / 2 - px) * away, cy + (this.h / 2 - py) * away, k]);
  }
  /** The view we are in, or on the way to. */
  goal() {
    return this.trip ? this.trip.to : this.get();
  }
  pan(dx, dy) {
    this.trip = null;
    this.x -= dx / this.k;
    this.y -= dy / this.k;
    this.hold();
  }
  hold() {
    this.set(this.held(this.get()));
  }
  /** The nearest view that has a quarter of the viewport on the map. */
  held([x, y, k]) {
    const { root } = this;
    const [vw, vh] = [this.w / k / 4, this.h / k / 4];
    return [clamp(x, root.x - vw, root.x + root.w + vw), clamp(y, root.y - vh, root.y + root.h + vh), k];
  }

  fly(to) {
    const [x, y, k] = this.get();
    const path = zoomPath([x, y, this.w / k], [to[0], to[1], this.w / to[2]]);
    this.trip = { to, path, start: null, ms: Math.min(1500, 320 + path.length * 260) };
  }
  land() {
    if (this.trip) this.set(this.trip.to);
    this.trip = null;
  }
  /** Advance a flight. Returns true while it is still going. */
  tick(now) {
    if (!this.trip) return false;
    const { path, ms } = this.trip;
    this.trip.start ??= now;
    const t = (now - this.trip.start) / ms;
    if (t >= 1) {
      this.land();
      return false;
    }
    const [x, y, w] = path.at(t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
    this.set([x, y, this.w / w]);
    return true;
  }

  /** Height of a line of a file's text, in pixels. */
  lineHeight(f) {
    return f.text.em * LINE * this.k;
  }
}

function clamp(v, a, b) {
  return Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b));
}

/** Smooth zoom-and-pan path (van Wijk and Nuij, 2003): pull back, travel, close in. */
export function zoomPath([x0, y0, w0], [x1, y1, w1]) {
  const rho = 1.25;
  const r2 = rho * rho;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = Math.hypot(dx, dy);
  if (d < 1e-6 * Math.min(w0, w1)) {
    const s = Math.log(w1 / w0) / rho;
    return { length: Math.abs(s), at: (t) => [x0 + t * dx, y0 + t * dy, w0 * Math.exp(rho * t * s)] };
  }
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d * d) / (2 * w0 * r2 * d);
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d * d) / (2 * w1 * r2 * d);
  const a0 = -Math.asinh(b0);
  const a1 = -Math.asinh(b1);
  const s = (a1 - a0) / rho;
  const at = (t) => {
    if (t >= 1) return [x1, y1, w1];
    const u = (w0 / (r2 * d)) * (Math.cosh(a0) * Math.tanh(rho * t * s + a0) - Math.sinh(a0));
    return [x0 + u * dx, y0 + u * dy, (w0 * Math.cosh(a0)) / Math.cosh(rho * t * s + a0)];
  };
  return { length: Math.abs(s), at };
}
