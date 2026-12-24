// The whole map in a corner, with a frame around what is on the screen. Shown once one is deep inside.
import { $ } from './dom.js';
import { isFaded, shade } from './render.js';

const DEEP = 2.2; // times closer than the whole map
const [WIDE, HIGH] = [184, 132]; // the most room it takes
const LEAST = 7; // the frame is never smaller than this, in pixels

export class Minimap {
  constructor(app) {
    this.app = app;
    this.box = $('mini');
    this.base = document.createElement('canvas'); // the map without the frame; drawn once for each map and theme
    this.drawn = null; // { root, theme, dpr } of that drawing
    this.held = false;
    const on = (type, fn) => this.box.addEventListener(type, fn);
    on('pointerdown', (e) => {
      if (e.button > 0) return;
      this.box.setPointerCapture(e.pointerId);
      this.held = true;
      this.move(e, true);
    });
    on('pointermove', (e) => this.held && this.move(e, false));
    for (const type of ['pointerup', 'pointercancel']) on(type, () => (this.held = false));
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
      this.app.remember();
      view.fly(to);
      return;
    }
    cam.trip = null;
    cam.set(to);
    view.redraw();
  }

  update() {
    const { view, root } = this.app;
    const { cam, dpr, theme } = view;
    // While it is held it stays, or the last bit of a drag would go to the map below.
    const isDeep = cam.k > cam.fit(root)[2] * DEEP || this.held;
    if (this.box.hidden === isDeep) this.box.hidden = !isDeep;
    if (!isDeep) return;
    const s = Math.min(WIDE / root.w, HIGH / root.h);
    const { drawn } = this;
    if (drawn?.root !== root || drawn.theme !== theme || drawn.dpr !== dpr) {
      const [w, h] = [Math.round(root.w * s), Math.round(root.h * s)];
      this.box.style.width = `${w}px`;
      this.box.style.height = `${h}px`;
      for (const c of [this.box, this.base]) [c.width, c.height] = [Math.round(w * dpr), Math.round(h * dpr)];
      this.drawn = { root, theme, dpr };
      this.drawBase(s * dpr);
    }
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
    const [x, y] = [((x0 + x1) / 2 - root.x) * s - w / 2, ((y0 + y1) / 2 - root.y) * s - h / 2];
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
    const { theme } = view;
    const g = this.base.getContext('2d');
    const draw = (n) => {
      const [w, h] = [n.w * s, n.h * s];
      if (Math.min(w, h) < 2) return;
      const hue = n.region ? n.region.hue : null;
      if (hue === null) [g.fillStyle] = theme.ground;
      else if (isFaded(n)) g.fillStyle = theme.fadedLand;
      else if (n.type === 'file') g.fillStyle = view.tint('sheet', hue);
      else g.fillStyle = view.tint(shade(n) % 2 ? 'inner' : 'land', hue);
      g.fillRect((n.x - root.x) * s, (n.y - root.y) * s, w, h);
      if (n.type === 'dir') n.kids.forEach(draw);
    };
    draw(root);
  }
}
