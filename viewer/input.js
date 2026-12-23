// Pointer, wheel and keyboard on the map, and the tip that follows the pointer.
import { $, h, num } from './dom.js';
import { docOf } from './excerpt.js';
import { refAtPoint } from './highlight.js';
import { fullName } from './search.js';

const DOUBLE_MS = 340;

export class Input {
  constructor(app) {
    this.app = app;
    this.view = app.view;
    this.map = app.map;
    this.tip = $('tip');
    this.fingers = new Map();
    this.press = null; // { p, moved }
    this.pinch = null; // { d, c }
    this.last = null; // the previous tap
    this.timer = 0;
    const on = (type, fn, options) => this.map.addEventListener(type, fn, options);
    on('pointerdown', (e) => this.down(e));
    on('pointermove', (e) => this.move(e));
    on('pointerup', (e) => this.up(e));
    on('pointercancel', (e) => this.up(e));
    on('pointerleave', () => this.leave());
    on('wheel', (e) => this.wheel(e), { passive: false });
    addEventListener('keydown', (e) => this.key(e));
  }

  point(e) {
    const r = this.map.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  /** The clickable reference under a point: { to, file, line, v0, v1 }, or null. */
  linkAt([x, y]) {
    const { view } = this;
    const n = view.pick(x, y);
    const f = n && (n.type === 'sym' ? n.file : n);
    if (!f || f.type !== 'file' || !view.readable(f)) return null;
    const at = view.lineAt(f, ...view.cam.at(x, y));
    if (!at || at.column < 0) return null;
    const ref = refAtPoint(f, at.line, at.column);
    return ref && { ...ref, file: f };
  }

  // ---- hovering -------------------------------------------------------------------------------------
  hover(p) {
    const { app, view } = this;
    const link = this.linkAt(p);
    const n = link ? null : this.newsAt(p);
    if (link?.v0 !== view.link?.v0 || link?.line !== view.link?.line || link?.file !== view.link?.file || n !== view.hover) {
      view.link = link;
      view.hover = n;
      view.redraw();
    }
    this.map.classList.toggle('link', Boolean(link));
    if (link) this.showTip(app.graph.target(link.to), p, true);
    else if (n) this.showTip(n, p, false);
    else this.tip.hidden = true;
  }
  /** What is under the pointer, unless it already fills the view: that would tell nothing new. */
  newsAt([x, y]) {
    const { view, app } = this;
    const n = view.pick(x, y);
    if (!n || n === app.root) return null;
    if (n.type === 'sym' && view.readable(n.file)) return null;
    const r = view.cam.rect(n);
    return r.w > view.cam.w * 0.55 || r.h > view.cam.h * 0.75 ? null : n;
  }
  showTip(n, [x, y], link) {
    const { words } = this.app;
    let facts;
    if (n.type === 'sym') facts = `${n.file.path}:${n.line + 1}`;
    else facts = `${num(n.lines)} ${words.lines}`;
    if (n.type === 'dir') facts = `${num(n.count)} ${words.files}, ${facts}`;
    const doc = n.type === 'sym' ? link && docOf(n) : n.doc;
    this.tip.replaceChildren(
      h('b', {}, n.type === 'sym' ? fullName(n) : n.name),
      h('div', {}, link ? `${words.goTo}: ${facts}` : facts),
      h('span', {}, doc && doc.length > 160 ? `${doc.slice(0, 160)}…` : doc),
    );
    this.tip.hidden = false;
    const r = this.tip.getBoundingClientRect();
    this.tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - r.width - 8))}px`;
    this.tip.style.top = `${y + 20 + r.height > innerHeight ? y - r.height - 12 : y + 18}px`;
  }
  leave() {
    clearTimeout(this.timer);
    this.tip.hidden = true;
    if (!this.view.hover && !this.view.link) return;
    this.view.hover = null;
    this.view.link = null;
    this.view.redraw();
  }

  // ---- pointer -------------------------------------------------------------------------------------
  down(e) {
    if (e.button > 1) return;
    const p = this.point(e);
    this.map.setPointerCapture(e.pointerId);
    document.activeElement?.blur();
    this.fingers.set(e.pointerId, p);
    if (this.fingers.size === 1) this.press = { p, moved: false };
    else {
      if (this.press) this.press.moved = true;
      this.pinch = this.spread();
    }
  }
  spread() {
    const [a, b] = [...this.fingers.values()];
    return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  }
  move(e) {
    const { view } = this;
    const p = this.point(e);
    if (!this.fingers.has(e.pointerId)) {
      if (e.pointerType === 'touch') return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.hover(p), view.link || view.hover ? 0 : 30);
      return;
    }
    const before = this.fingers.get(e.pointerId);
    this.fingers.set(e.pointerId, p);
    if (this.fingers.size > 1) {
      const now = this.spread();
      view.cam.pan(now.c[0] - this.pinch.c[0], now.c[1] - this.pinch.c[1]);
      if (this.pinch.d > 0) view.cam.zoomAt(now.c[0], now.c[1], now.d / this.pinch.d);
      this.pinch = now;
      view.redraw();
      return;
    }
    if (!this.press) return;
    const slack = e.pointerType === 'touch' ? 9 : 4;
    if (!this.press.moved && Math.hypot(p[0] - this.press.p[0], p[1] - this.press.p[1]) < slack) return;
    const from = this.press.moved ? before : this.press.p;
    this.press.moved = true;
    this.leave();
    this.map.classList.add('grab');
    view.cam.pan(p[0] - from[0], p[1] - from[1]);
    view.redraw();
  }
  up(e) {
    if (!this.fingers.delete(e.pointerId)) return;
    this.map.classList.remove('grab');
    if (this.fingers.size < 2) this.pinch = null;
    if (this.fingers.size || !this.press) return;
    const { p, moved } = this.press;
    this.press = null;
    if (!moved && e.type === 'pointerup') this.tap(p, e.timeStamp);
  }
  tap(p, time) {
    const { app, view } = this;
    const twice = this.last && time - this.last.time < DOUBLE_MS && Math.hypot(p[0] - this.last.p[0], p[1] - this.last.p[1]) < 22;
    this.last = twice ? null : { p, time };
    const link = this.linkAt(p);
    if (link) {
      this.last = null;
      this.leave();
      app.go(app.graph.target(link.to));
      return;
    }
    const n = view.pick(...p);
    if (app.finder.from && n && n !== app.root) {
      app.finder.take(n);
      return;
    }
    if (!twice) {
      app.select(n);
      return;
    }
    this.leave();
    if (!n || n === app.root) return;
    const r = view.cam.rect(n);
    if (r.w > view.cam.w || r.h > view.cam.h) {
      view.cam.zoomAt(...p, 2); // already inside it: just come closer
      view.redraw();
    } else app.go(n);
  }
  wheel(e) {
    e.preventDefault();
    const { view } = this;
    const p = this.point(e);
    const unit = [1, 18, 300][e.deltaMode] || 1;
    if (e.shiftKey && !e.ctrlKey) view.cam.pan(-(e.deltaX || e.deltaY) * unit, 0);
    else {
      const turn = Math.max(-160, Math.min(160, e.deltaY * unit));
      view.cam.zoomAt(...p, Math.exp(-turn * (e.ctrlKey ? 0.011 : 0.0022))); // ctrl: a trackpad pinch
    }
    this.leave();
    this.timer = setTimeout(() => this.hover(p), 90);
    view.redraw();
  }

  // ---- keyboard ------------------------------------------------------------------------------------
  key(e) {
    const { app, view } = this;
    if (e.isComposing || e.target === app.finder.input) return;
    if (e.key === '/' || (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      app.finder.open();
      return;
    }
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (e.key === 'ArrowLeft') app.back();
      else app.forward();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const page = view.cam.h * 0.7;
    const pan = {
      ArrowLeft: [90, 0],
      ArrowRight: [-90, 0],
      ArrowUp: [0, 90],
      ArrowDown: [0, -90],
      PageUp: [0, page],
      PageDown: [0, -page],
    }[e.key];
    const free = e.target === this.map || e.target === document.body; // else the keys belong to a control
    if (pan && free) {
      e.preventDefault();
      view.cam.pan(...pan);
      view.redraw();
    } else if (e.key === '+' || e.key === '=') app.zoom(1.8);
    else if (e.key === '-') app.zoom(1 / 1.8);
    else if (e.key === '0') app.home();
    else if (e.key === 'Escape' && app.finder.from) app.finder.leave();
    else if (e.key === 'Escape') app.select(null);
    else if (e.key === 'Enter' && free && view.selected) app.go(view.selected);
  }
}
