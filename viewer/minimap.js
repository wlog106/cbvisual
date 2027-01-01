// The whole map in a corner, with a frame around what is on the screen. Shown once one is deep inside.
import { $, prefs } from './dom.js';
import { DOUBLE_MS } from './input.js';

const DEEP = 2.2; // times closer than the whole map
const [WIDE, HIGH] = [184, 132]; // the most room it takes, in pixels
const SHARE = 0.13; // and the most of the width of the window
const SLACK = 4; // a finger or a mouse that moves less has not dragged
const LEAST = 7; // the frame is never smaller than this, in pixels

export class Minimap {
  constructor(app) {
    this.app = app;
    this.box = $('mini');
    this.base = document.createElement('canvas'); // the map without the frame; drawn once for each map and theme
    this.drawn = null; // { root, theme, heat, dpr, s } of that drawing
    this.held = null; // { id, x, y, moved } the pointer that holds it
    this.since = -Infinity; // when it appeared
    this.mouse = null; // where the mouse was last seen
    this.isPassing = false; // it appeared under the mouse: clicks go to the map until the mouse has left it
    this.isAside = false; // hidden, for it would lie on the very box that one flew to
    this.asked = null; // the box on which it was asked for nevertheless
    this.isWanted = prefs.read().mini !== false;
    const on = (type, fn, options) => this.box.addEventListener(type, fn, options);
    on('wheel', (e) => app.input.wheel(e), { passive: false }); // it may appear under a pointer that is zooming in
    on('pointerdown', (e) => {
      // The second half of a double-click on the map, where this was not a moment ago.
      if (e.button > 0 || this.held || performance.now() - this.since < DOUBLE_MS) return;
      this.box.setPointerCapture(e.pointerId);
      this.held = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      this.move(e, true);
    });
    on('pointermove', (e) => {
      const { held } = this;
      if (held?.id !== e.pointerId) return;
      held.moved ||= Math.hypot(e.clientX - held.x, e.clientY - held.y) >= SLACK;
      if (held.moved) this.move(e, false);
    });
    addEventListener('pointermove', (e) => {
      this.mouse = e.pointerType === 'mouse' ? [e.clientX, e.clientY] : null;
      if (this.isPassing && !this.isUnder()) this.pass(false);
    });
    for (const type of ['pointerup', 'pointercancel'])
      on(type, (e) => {
        if (this.held?.id !== e.pointerId) return;
        this.held = null;
        app.view.redraw();
      });
  }

  toggle() {
    if (this.isAside)
      this.asked = this.app.view.selected.path; // the box itself is another one after an edit
    else {
      this.isWanted = !this.isWanted;
      prefs.save({ mini: this.isWanted });
    }
    this.app.view.redraw();
  }
  isUnder() {
    const { rect, mouse } = this;
    const [x, y] = mouse || [];
    const rim = 2; // the browser rounds, and not always as we would
    return Boolean(rect && mouse && x > rect.left - rim && x < rect.right + rim && y > rect.top - rim && y < rect.bottom + rim);
  }
  pass(on) {
    this.isPassing = on;
    this.box.style.pointerEvents = on ? 'none' : '';
  }
  /** Where it lies on the screen, or null. */
  get rect() {
    return this.box.hidden ? null : this.box.getBoundingClientRect();
  }

  /** Look at the place under the pointer: fly there at a click, follow at once while dragging. */
  move(e, isClick) {
    const { view, root } = this.app;
    const r = this.box.getBoundingClientRect();
    const x = root.x + ((e.clientX - r.left) / r.width) * root.w;
    const y = root.y + ((e.clientY - r.top) / r.height) * root.h;
    const { cam } = view;
    const k = cam.goal()[2];
    const [mx, my] = cam.middle();
    const to = cam.held([x + (cam.w / 2 - mx) / k, y + (cam.h / 2 - my) / k, k]);
    if (isClick) {
      this.app.journey.remember();
      view.fly(to);
      return;
    }
    cam.trip = null;
    cam.set(to);
    view.redraw();
  }

  update() {
    const { view, root } = this.app;
    const { cam, dpr, theme, heat } = view;
    const isFar = this.isWanted && cam.k > cam.fit(root)[2] * DEEP;
    const n = view.selected;
    this.isAside = isFar && n && n.type !== 'sym' && n.path !== this.asked && this.app.keys.isAt(n);
    // While it is held it stays, or the last bit of a drag would go to the map below.
    const isDeep = (isFar && !this.isAside) || this.held !== null;
    const isNew = isDeep && this.box.hidden;
    if (this.box.hidden === isDeep) {
      this.box.hidden = !isDeep;
      this.since = performance.now();
    }
    if (!isDeep) return;
    const s = Math.min(Math.min(WIDE, innerWidth * SHARE) / root.w, HIGH / root.h);
    const { drawn } = this;
    if (drawn?.root !== root || drawn.theme !== theme || drawn.heat !== heat || drawn.dpr !== dpr || drawn.s !== s) {
      const [w, h] = [Math.round(root.w * s), Math.round(root.h * s)];
      this.box.style.width = `${w}px`;
      this.box.style.height = `${h}px`;
      for (const c of [this.box, this.base]) [c.width, c.height] = [Math.round(w * dpr), Math.round(h * dpr)];
      this.drawn = { root, theme, heat, dpr, s };
      this.drawBase(s * dpr);
    }
    if (isNew) this.pass(this.isUnder()); // now that it has its size
    const g = this.box.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.base, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const picked = view.selected && cam.boxOf(view.selected);
    if (picked) {
      g.fillStyle = theme.out;
      const [w, h] = [Math.max(3, picked.w * s), Math.max(3, picked.h * s)];
      g.fillRect((picked.x + picked.w / 2 - root.x) * s - w / 2, (picked.y + picked.h / 2 - root.y) * s - h / 2, w, h);
    }
    const [x0, y0] = cam.at(0, 0);
    const [x1, y1] = cam.at(cam.w - this.app.covered, cam.h);
    const [w, h] = [Math.max(LEAST, (x1 - x0) * s), Math.max(LEAST, (y1 - y0) * s)];
    // Where one looks past the edge of the map, some of the frame stays in sight.
    const into = (at, size, all) => Math.max(LEAST - size, Math.min(all - LEAST, at - size / 2));
    const x = into(((x0 + x1) / 2 - root.x) * s, w, root.w * s);
    const y = into(((y0 + y1) / 2 - root.y) * s, h, root.h * s);
    g.lineWidth = 4;
    g.strokeStyle = theme.ground[2];
    g.strokeRect(x, y, w, h);
    g.lineWidth = 2;
    g.strokeStyle = theme.pick;
    g.strokeRect(x, y, w, h);
  }

  /** Folders down to the size of a few pixels, in the colours that they have on the map. */
  drawBase(s) {
    const { view, root } = this.app;
    const g = this.base.getContext('2d');
    const draw = (n) => {
      const [w, h] = [n.w * s, n.h * s];
      if (Math.min(w, h) < 2) return;
      g.fillStyle = view.heat && n.type === 'file' && view.heat.levelOf(n) === null ? view.hatch() : view.paperOf(n);
      g.fillRect((n.x - root.x) * s, (n.y - root.y) * s, w, h);
      if (n.type === 'dir') n.kids.forEach(draw);
    };
    draw(root);
  }
}
