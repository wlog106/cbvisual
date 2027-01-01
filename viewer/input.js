// Pointer, wheel and keyboard on the map, and the tip that follows the pointer.
import { savePicture } from './picture.js';
import { $, h } from './dom.js';
import { docOf, signature } from './excerpt.js';
import { fileOf, within } from './graph.js';
import { lineText, refAtPoint } from './highlight.js';
import { widthOf } from './layout.js';
import { between } from './relations.js';
import { titleOf } from './symbols.js';

export const DOUBLE_MS = 340;
const SETTLE_MS = 120; // once the pointer has stayed for so long, the arrows of what is under it are drawn
const GRIP = 5; // how close to an arrow the pointer has to be, in pixels
const FINGER = 14; // and a finger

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
    this.stay = null; // { n, p, timer }: where the pointer is coming to rest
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
    if (!at || at.column < 0 || at.column >= f.text.room) return null;
    const ref = refAtPoint(f, at.line, at.column);
    return ref && { ...ref, file: f };
  }
  /** The whole of a line that is cut off on the map, when the pointer is near the cut. */
  cutLineAt([x, y]) {
    const { view } = this;
    const n = view.pick(x, y);
    const f = n && (n.type === 'sym' ? n.file : n);
    if (!f || f.type !== 'file' || !view.readable(f)) return null;
    const at = view.lineAt(f, ...view.cam.at(x, y));
    if (!at || at.column < f.text.room * 0.6) return null; // also in the free space behind the cut
    const text = lineText(f, at.line);
    return widthOf(text) > f.text.room ? text.trimStart().slice(0, 2000) : null;
  }

  // ---- hovering -------------------------------------------------------------------------------------
  hover(p) {
    const { app, view } = this;
    const over = app.minimap.rect;
    // It may have come up since the pointer was moved here.
    if (over && p[0] >= over.left && p[0] <= over.right && p[1] >= over.top && p[1] <= over.bottom) return this.leave();
    const turn = view.turnAt(...p);
    const link = turn ? null : this.linkAt(p);
    const arrow = link || turn ? null : view.arrowAt(...p, GRIP);
    const n = link || arrow || turn ? null : this.newsAt(p);
    if (!arrow) this.settle(n, p); // else its arrow would go as soon as one points at it
    const moved = (a, b, keys) => keys.some((k) => a?.[k] !== b?.[k]);
    if (moved(link, view.link, ['v0', 'line', 'file']) || moved(arrow, view.over, ['a', 'b']) || n !== view.hover) {
      view.link = link;
      view.over = arrow;
      view.hover = n;
      view.redraw();
    }
    this.map.classList.toggle('link', Boolean(link || arrow || turn));
    const cut = !link && !turn && this.cutLineAt(p);
    if (link) this.showTip(p, this.aboutNode(app.graph.target(link.to), true));
    else if (cut) this.showTip(p, [h('code', {}, cut)]);
    else if (arrow) this.showTip(p, this.aboutArrow(arrow), view.headOf(arrow));
    else if (n) this.showTip(p, this.aboutNode(n, false));
    else this.tip.hidden = true;
  }
  /** Arrows wait until the pointer stays: they do not follow it to all that it passes over. */
  settle(n, p) {
    const { view, stay } = this;
    if (stay && stay.n === n && Math.hypot(p[0] - stay.p[0], p[1] - stay.p[1]) < 4) return;
    clearTimeout(stay?.timer);
    const show = () => {
      if (view.settled === n) return;
      view.settled = n;
      view.redraw();
    };
    this.stay = { n, p, timer: setTimeout(show, SETTLE_MS) };
  }
  /** After the map was laid out again nothing of the old one is under the pointer. */
  forget() {
    clearTimeout(this.stay?.timer);
    this.stay = null;
  }
  /** What is under the pointer, unless it already fills the view: that would tell nothing new. */
  newsAt([x, y]) {
    const { view, app } = this;
    const n = view.pick(x, y);
    if (!n || n === app.root || n === view.selected) return null;
    if (view.tagAt(x, y)) return n;
    if (n.type === 'sym' && view.readable(n.file)) return null;
    const r = view.cam.rect(n);
    return r.w > view.cam.w * 0.55 || r.h > view.cam.h * 0.75 ? null : n;
  }
  aboutNode(n, link) {
    const { words } = this.app;
    const sym = n.type === 'sym';
    const doc = sym ? docOf(n) : n.doc;
    const brief = doc && (sym ? /^.{20,}?[.!?](?=\s|$)/s.exec(doc)?.[0] || doc : doc);
    let facts = sym ? `${n.file.path}:${n.line + 1}` : words.lines(n.lines);
    if (n.type === 'dir') facts = words.files(n.count) + words.comma + facts;
    if (link) facts = `${words.goTo}: ${facts}`;
    return [
      h('b', {}, titleOf(n)),
      !(sym && !link) && h('div', {}, facts),
      this.view.heat && !sym && h('div', {}, this.app.panel.changedWhen(n)),
      sym && !link && h('code', {}, signature(n).slice(0, 240)),
      brief && h('span', {}, brief.length > 160 ? `${brief.slice(0, 160)}…` : brief),
    ];
  }
  aboutArrow({ a, b }) {
    const { app } = this;
    const { total } = between(app.graph, a, b);
    return [h('b', {}, `${titleOf(a)} → ${titleOf(b)}`), total > 0 && h('div', {}, app.words.references(total))];
  }
  /** `clear` is a point that should stay visible: the head of an arrow. */
  showTip([x, y], content, clear = null) {
    this.tip.replaceChildren(...content.filter(Boolean));
    this.tip.hidden = false;
    const r = this.tip.getBoundingClientRect();
    const { width: wide, height: high } = r;
    const left = Math.max(8, Math.min(x + 14, innerWidth - wide - 8));
    const [below, above] = [y + 18, y - high - 12];
    const spots = [[left, below], [left, above], [x - wide - 14, below], [x - wide - 14, above]]; // prettier-ignore
    const isGood = ([a, b]) => {
      const isIn = a >= 8 && b >= 8 && a + wide <= innerWidth - 8 && b + high <= innerHeight;
      const hides = clear && clear[0] > a - 8 && clear[0] < a + wide + 8 && clear[1] > b - 8 && clear[1] < b + high + 8;
      return isIn && !hides;
    };
    const [px, py] = spots.find(isGood) || [left, below + high > innerHeight ? above : below];
    this.tip.style.left = `${px}px`;
    this.tip.style.top = `${py}px`;
  }
  leave() {
    clearTimeout(this.timer);
    clearTimeout(this.stay?.timer);
    this.stay = null;
    this.tip.hidden = true;
    this.map.classList.remove('link');
    if (!this.view.hover && !this.view.settled && !this.view.link && !this.view.over) return;
    this.view.hover = null;
    this.view.settled = null;
    this.view.link = null;
    this.view.over = null;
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
    // A release that never reached us, as after Ctrl-click on a Mac: no button, no dragging.
    if (e.pointerType === 'mouse' && !e.buttons) {
      this.fingers.delete(e.pointerId);
      this.press = null;
      this.map.classList.remove('grab');
    }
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
    view.anchor = null;
    view.cam.pan(p[0] - from[0], p[1] - from[1]);
    view.redraw();
  }
  up(e) {
    if (!this.fingers.delete(e.pointerId)) return;
    this.map.classList.remove('grab');
    this.pinch = this.fingers.size > 1 ? this.spread() : null; // two of three may be left
    if (this.fingers.size || !this.press) return;
    const { p, moved } = this.press;
    this.press = null;
    if (!moved && e.type === 'pointerup') this.tap(p, e.timeStamp, e.pointerType === 'touch' ? FINGER : GRIP);
  }
  tap(p, time, grip) {
    const { app, view } = this;
    const twice = this.last && time - this.last.time < DOUBLE_MS && Math.hypot(p[0] - this.last.p[0], p[1] - this.last.p[1]) < 22;
    const { was } = this.last || {};
    this.last = twice ? null : { p, time, was: view.selected };
    if (performance.now() - app.jumped < DOUBLE_MS) return; // the second half of a double-click on a link
    if (view.cam.trip && !twice) {
      // What passes under the pointer on the way somewhere is not what was meant: be there at once instead.
      this.last = null;
      view.cam.land();
      view.redraw();
      return;
    }
    const turn = view.turnAt(...p);
    if (turn) {
      this.last = null;
      this.leave();
      app.once(() => view.takeTurn(turn));
      return;
    }
    const link = this.linkAt(p);
    if (link) {
      this.last = null;
      this.leave();
      app.once(() => app.go(app.graph.target(link.to)));
      return;
    }
    const asking = app.finder.from;
    const arrow = !asking && !twice && view.arrowAt(...p, grip); // a double-click means the box behind it
    if (arrow) {
      this.leave();
      app.showArrow(arrow.a, arrow.b);
      return;
    }
    const n = view.pick(...p);
    if (!asking && view.away.has(n) && view.tagAt(...p)) {
      this.last = null; // it is not there any more for a second click
      this.leave();
      app.once(() => app.go(n));
      return;
    }
    if (asking && n && n !== app.root) {
      this.leave();
      app.finder.take(n);
      return;
    }
    if (!twice) {
      if (n === view.hover) this.leave(); // the panel says it all now
      app.select(n);
      return;
    }
    this.leave();
    // On the ground between the boxes: closer to what is selected, which may have been moved away
    // from under the pointer by the double-click before. The first click of the two let go of it.
    const isClose = n && this.isAt(n);
    if (!n || n === app.root || (isClose && was && n.type === 'dir' && within(fileOf(was), n))) {
      if (was) app.select(was);
      view.fly(view.cam.zoomed(2, was ? undefined : p));
    }
    // Already as close as going there would bring us: come closer to this spot instead.
    else if (isClose) view.fly(view.cam.zoomed(2, p));
    else app.go(n);
  }
  /** Would going to a node bring us no closer? The whole map may be as large, but it is not about that node. */
  isAt(n) {
    const { cam } = this.app.view;
    const [x, y, k] = cam.viewOf(n);
    const [cx, cy] = cam.get();
    if (cam.k < k * 0.85) return false;
    return cam.k > k * 1.05 || n.type === 'sym' || Math.hypot(x - cx, y - cy) * cam.k < 20;
  }
  wheel(e) {
    e.preventDefault();
    const { view } = this;
    const p = this.point(e);
    const unit = [1, 18, 300][e.deltaMode] || 1;
    if (e.shiftKey && !e.ctrlKey) {
      const by = -(e.deltaX || e.deltaY) * unit;
      view.cam.pan(...(view.reading > 0.5 ? [0, by] : [by, 0])); // text is read downwards
    } else {
      view.anchor = e.currentTarget === this.map ? p : null;
      const turn = Math.max(-160, Math.min(160, e.deltaY * unit));
      view.cam.zoomAt(...p, Math.exp(-turn * (e.ctrlKey ? 0.011 : 0.0022))); // ctrl: a trackpad pinch
    }
    this.leave();
    if (e.currentTarget === this.map) this.timer = setTimeout(() => this.hover(p), 90); // else over the small map
    view.redraw();
  }

  // ---- keyboard ------------------------------------------------------------------------------------
  key(e) {
    const { app, view } = this;
    if (e.isComposing || e.target === app.finder.input) return;
    if (e.key === '?') {
      e.preventDefault();
      app.keys.toggle();
      return;
    }
    if (app.keys.open) return; // it closes itself with Escape
    if (e.key === '/' || (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      app.finder.open();
      return;
    }
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (e.key === 'ArrowLeft') app.journey.back();
      else app.journey.forward();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.('select')) return; // arrows and letters choose from the list
    const onMap = e.target === this.map || e.target === document.body;
    if (onMap && !app.finder.from && this.walk(e)) {
      e.preventDefault();
      this.leave();
      return;
    }
    if (e.key === 'Escape' && e.target.closest?.('#info')) return app.keys.toMap();
    if (e.key.toLowerCase() === 'm') return app.minimap.toggle();
    if (e.key.toLowerCase() === 'c') return app.nextColour();
    if (e.key.toLowerCase() === 'p') return savePicture(app);
    if (e.key.toLowerCase() === 't') return app.tour.start();
    const page = view.cam.h * 0.7;
    const pan = {
      ArrowLeft: [90, 0],
      ArrowRight: [-90, 0],
      ArrowUp: [0, 90],
      ArrowDown: [0, -90],
      PageUp: [0, page],
      PageDown: [0, -page],
    }[e.key];
    // On the heading of the panel there is nothing to do with them: the map is what one reads on.
    const free = e.target.tagName === 'H1' || !e.target.closest?.('input, #card, #hits'); // else the keys belong to a control
    if ((pan && free) || '+=-0'.includes(e.key)) this.leave(); // what was under the pointer moves away
    if (pan && free) {
      e.preventDefault();
      view.anchor = null;
      // The text goes on in the next column.
      const turn = e.key.startsWith('Page') && view.turnFrom(e.key === 'PageDown');
      if (turn) return view.takeTurn(turn);
      view.cam.pan(...pan);
      view.redraw();
    } else if (e.key === '+' || e.key === '=') app.zoom(1.8);
    else if (e.key === '-') app.zoom(1 / 1.8);
    else if (e.key === '0') app.home();
    else if (e.key === 'Escape' && app.finder.from) app.finder.leave();
    else if (e.key === 'Escape' && !view.selected && !app.pair) app.tour.end();
    else if (e.key === 'Escape') app.select(null);
  }
  /** From box to box. With nothing selected Tab goes on to the buttons, as it does after the last box. */
  walk({ key, shiftKey }) {
    const { keys } = this.app;
    if (key === 'Tab') return keys.step(shiftKey ? -1 : 1);
    if (key === 'Enter') keys.enter();
    else if (key === 'Backspace') keys.leave();
    else if (key.toLowerCase() === 'i') keys.toPanel();
    else return false;
    return true;
  }
}
