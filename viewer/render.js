// Draws the plane at any zoom. There is one set of coordinates; what changes with scale is how much
// of a box is worth drawing: name, then blocks, then line shapes, then the text itself.
import { GLYPH, boxOf, linesBox } from './layout.js';
import { silhouette, tokenize, TOKENS } from './highlight.js';
import { Camera } from './camera.js';
import { clip, fitName, hasHeader, headerSize, setFont } from './labels.js';
import { CODE_FONT, THEMES } from './theme.js';

const TEXT_ON = 6.5; // line height in pixels at which text replaces line shapes
const FLASH_MS = 2600;
const MAX_LINKS = 90;
const MAX_RELATIONS = 120;

export function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d', { alpha: false });
    this.cam = new Camera();
    this.root = null;
    this.selected = null; // stays until another click
    this.hover = null; // under the pointer
    this.hint = null; // pointed at in the panel
    this.link = null; // reference under the pointer, while reading
    this.mark = null; // { file, line } of the last jump
    this.trail = null; // [{ node, how }] of a traced path
    this.changes = null; // changed files, while they are shown
    this.relations = () => null; // set by the app
    this.onframe = () => {};
    this.lineWord = 'lines';
    this.colors = new Map();
    this.queued = false;
    this.fresh = null; // { nodes, start }: files that just changed under a live map
  }

  /** Point out nodes for a moment. */
  flash(nodes) {
    this.fresh = nodes.length ? { nodes, start: performance.now() } : null;
    this.redraw();
  }

  setRoot(root) {
    this.root = root;
    this.cam.root = root;
    let smallest = Infinity;
    const visit = (n) => (n.type === 'dir' ? n.kids.forEach(visit) : (smallest = Math.min(smallest, n.text.em)));
    visit(root);
    this.cam.smallest = Number.isFinite(smallest) ? smallest : 1;
    this.redraw();
  }
  setTheme(name) {
    this.theme = THEMES[name];
    this.colors.clear();
    this.redraw();
  }
  /** A theme colour in a region's hue. */
  tint(name, hue) {
    const key = `${name} ${hue}`;
    if (!this.colors.has(key)) this.colors.set(key, this.theme[name](hue));
    return this.colors.get(key);
  }
  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.cam.w = r.width;
    this.cam.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.redraw();
  }
  redraw() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame((now) => {
      this.queued = false;
      const flying = this.cam.tick(now);
      this.draw();
      this.onframe();
      if (flying) this.redraw();
    });
  }
  fly(to) {
    this.cam.fly(to);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) this.cam.land();
    this.redraw();
  }

  // ---- what is where ------------------------------------------------------------------------------
  /** The smallest thing under a pixel that is big enough to mean. */
  pick(px, py) {
    const [x, y] = this.cam.at(px, py);
    const { k } = this.cam;
    const inside = (n) => x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h;
    let n = this.root;
    if (!inside(n)) return null;
    while (n.type === 'dir') {
      const open = n === this.root || hasHeader(n, k);
      const kid = n.kids.find(inside);
      if (!kid || (!open && kid.type === 'file') || Math.min(kid.w, kid.h) * k < (open ? 14 : 40)) return n;
      n = kid;
    }
    const line = this.lineAt(n, x, y)?.line;
    if (line === undefined || !hasHeader(n, k)) return n;
    const lh = this.cam.lineHeight(n);
    let hit = null;
    for (const s of n.syms) {
      if (line < s.l0 || line > s.l1 || (s.l1 - s.l0 + 1) * lh < 11) continue;
      if (!hit || s.l1 - s.l0 <= hit.l1 - hit.l0) hit = s;
    }
    return hit || n;
  }
  /** Line and visual column of a file at a world point. */
  lineAt(f, x, y) {
    const t = f.text;
    const c = Math.floor((x - t.x) / t.colW);
    const row = Math.floor(((y - t.y) * this.cam.k) / this.cam.lineHeight(f));
    const line = c * t.per + row;
    if (c < 0 || c >= t.cols || row < 0 || row >= t.per || line >= f.lines) return null;
    return { line, column: (x - t.x - c * t.colW) / (t.em * GLYPH) - t.gutter };
  }
  /** Is the text of a file large enough to read and click? */
  readable(f) {
    return this.cam.lineHeight(f) >= TEXT_ON + 0.5;
  }

  // ---- frame ----------------------------------------------------------------------------------------
  draw() {
    const { g, theme } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.globalAlpha = 1;
    g.fillStyle = theme.ground[0];
    g.fillRect(0, 0, this.cam.w, this.cam.h);
    this.labels = []; // queued while boxes are drawn, painted over them
    this.placed = []; // where labels ended up, for the checks in test/browser
    this.linked = []; // folders whose inner arrows are to be drawn
    this.drawNode(this.root, 0, true);

    const focus = this.selected || this.hover;
    const rel = this.trail ? null : focus && this.relations(focus);
    const others = rel ? [...rel.out.map((x) => x[0]), ...rel.in.map((x) => x[0]), ...rel.subs, ...rel.bases] : [];
    const related = others.length > 0;
    // Once inside a selected folder, its inner structure matters more than its outside ties.
    let inside = 0;
    if (related && focus.type === 'dir') {
      const r = this.cam.rect(focus);
      inside = smooth(0.45, 0.8, Math.max(r.w / this.cam.w, r.h / this.cam.h));
    }
    const strength = this.trail ? 0.12 : related ? 0.15 + 0.85 * inside : 1;
    for (const { n, alpha } of this.linked) this.drawLinks(n, alpha * strength);

    let keep = null;
    if (this.trail) keep = this.trail.map((s) => s.node);
    else if (this.selected && related) keep = [focus, ...others];
    else if (!this.selected && this.changes) keep = this.changes;
    const veil = keep ? this.drawVeil(this.trail || this.selected ? focus : null, keep) : 0;
    const near = [];
    const above = new Set(); // folders that hold something kept: they say where it is
    if (veil) for (const n of keep) for (let p = outer(n); p; p = outer(p)) above.add(p);
    for (const l of this.labels) {
      if (veil && (above.has(l.node) || inAny(l.node, keep))) near.push(l);
      else this.drawLabel(l, 1 - veil * 1.2);
    }
    if (related) this.drawRelations(focus, rel, 1 - inside * 0.7);
    if (this.trail) this.drawTrail();
    for (const l of near) this.drawLabel(l, 1);
    if (this.hint) this.outline(this.hint, theme.pick, 2.5);
    if (this.link) this.underline(this.link);
    if (this.fresh) this.drawFresh();
  }
  drawFresh() {
    const left = 1 - (performance.now() - this.fresh.start) / FLASH_MS;
    if (left <= 0) {
      this.fresh = null;
      return;
    }
    this.g.globalAlpha = Math.min(1, left * 2);
    for (const n of this.fresh.nodes) this.outline(n, this.theme.change, 3 + 5 * left);
    this.g.globalAlpha = 1;
    this.redraw();
  }

  // ---- boxes ------------------------------------------------------------------------------------------
  drawNode(n, depth, named) {
    const { g, theme, cam } = this;
    const r = cam.rect(n);
    if (r.x > cam.w || r.y > cam.h || r.x + r.w < 0 || r.y + r.h < 0 || r.w < 1 || r.h < 1) return;
    if (n.type === 'file') return this.drawFile(n, r, named);
    const hue = n.region ? n.region.hue : null;
    if (hue === null) g.fillStyle = theme.ground[Math.min(depth, 2)];
    else if (isFaded(n)) g.fillStyle = theme.fadedLand;
    else g.fillStyle = this.tint(n.region === n ? 'land' : 'inner', hue);
    if (depth) fillBox(g, r, 5);
    const open = n === this.root || hasHeader(n, cam.k);
    if (Math.min(r.w, r.h) > 9) for (const k of n.kids) this.drawNode(k, depth + 1, named && open);
    if (n !== this.root && named) this.labels.push({ node: n, kind: open ? 'head' : 'centre', r, hue });
    if (n.links.length) {
      const size = n === this.root ? 1 : smooth(420, 640, Math.min(r.w, r.h * 1.4));
      const alpha = size * (1 - smooth(1.5, 3.2, Math.max(r.w / cam.w, r.h / cam.h)));
      if (alpha > 0.02) this.linked.push({ n, alpha });
    }
  }

  drawFile(f, r, named) {
    const lh = this.cam.lineHeight(f);
    const { g, theme, cam } = this;
    const faded = isFaded(f);
    const hue = f.region.hue;
    g.fillStyle = faded ? theme.faded : this.tint('sheet', hue);
    fillBox(g, r, 3);
    if (Math.min(r.w, r.h) >= 16) {
      this.drawBlocks(f, lh);
      if (lh > 0.32 && lh < TEXT_ON) this.drawShapes(f, lh);
      if (lh >= TEXT_ON) this.drawText(f, lh);
      if (named && hasHeader(f, cam.k) && lh < TEXT_ON && r.w > 90) this.nameSymbols(f, lh);
    }
    if (this.changes && f.changed) this.drawChanges(f, r, lh);
    if (named) this.labels.push({ node: f, kind: hasHeader(f, cam.k) ? 'head' : 'centre', r, hue: faded ? null : hue });
  }

  /** Screen geometry of a file's text. */
  textFrame(f) {
    const { cam } = this;
    const t = f.text;
    return { x: cam.sx(t.x), y: cam.sy(t.y), colW: t.colW * cam.k, gw: t.em * GLYPH * cam.k };
  }

  drawBlocks(f, lh) {
    const { g, theme, cam } = this;
    const t = f.text;
    const { x, y, colW, gw } = this.textFrame(f);
    g.globalAlpha = 1 - 0.5 * smooth(6, 12, lh);
    for (const s of f.syms) {
      const kind = blockKind(s);
      if (!kind || s.up >= 0 || s.l1 === s.l0) continue;
      g.fillStyle = isFaded(f) ? theme.fadedLand : this.tint(kind, f.region.hue);
      for (let c = Math.floor(s.l0 / t.per); c <= Math.floor(s.l1 / t.per); c++) {
        const a = Math.max(s.l0 - c * t.per, 0);
        const b = Math.min(s.l1 + 1 - c * t.per, t.per);
        const left = x + c * colW;
        const top = y + a * lh;
        const height = Math.max(0.7, (b - a) * lh - Math.min(1, lh * 0.3));
        if (left < cam.w && left + colW > 0 && top < cam.h && top + height > 0) g.fillRect(left, top, colW - 2 * gw, height);
      }
    }
    g.globalAlpha = 1;
  }

  /** Calls fn(line, y) for the visible lines of each visible column. */
  eachLine(f, lh, step, fn) {
    const { cam } = this;
    const t = f.text;
    const { x, y, colW, gw } = this.textFrame(f);
    const firstCol = Math.max(0, Math.floor(-x / colW));
    const lastCol = Math.min(t.cols - 1, Math.floor((cam.w - x) / colW));
    const top = Math.max(0, Math.floor(-y / lh));
    const bottom = Math.min(t.per - 1, Math.floor((cam.h - y) / lh));
    for (let c = firstCol; c <= lastCol; c++) {
      const left = x + c * colW + t.gutter * gw;
      const last = Math.min(f.lines - 1, c * t.per + bottom);
      for (let l = c * t.per + top - (top % step); l <= last; l += step) fn(l, left, y + (l - c * t.per) * lh);
    }
  }

  drawShapes(f, lh) {
    const { g, theme } = this;
    const { gw } = this.textFrame(f);
    const ends = silhouette(f);
    const step = Math.max(1, Math.ceil(1.7 / lh)); // from far away, a sample of the lines will do
    const height = Math.max(0.8, lh * 0.48);
    g.globalAlpha = smooth(0.32, 0.7, lh) * (isFaded(f) ? 0.4 : 0.55);
    g.fillStyle = isFaded(f) ? theme.mute : this.tint('bar', f.region.hue);
    this.eachLine(f, lh, step, (l, left, y) => {
      const a = ends[l * 2];
      const b = Math.min(ends[l * 2 + 1], f.wide);
      if (b > a) g.fillRect(left + a * gw, y + lh * 0.28, (b - a) * gw, height);
    });
    g.globalAlpha = 1;
  }

  drawText(f, lh) {
    const { g, theme, cam } = this;
    const { colW, gw } = this.textFrame(f);
    const lines = tokenize(f);
    const inks = TOKENS.map((name) => theme.code[name]);
    const gutter = f.text.gutter * gw;
    g.font = `${f.text.em * cam.k}px ${CODE_FONT}`;
    g.textRendering = 'optimizeSpeed'; // no ligatures: := has to stay two characters
    g.textBaseline = 'middle';
    this.eachLine(f, lh, 1, (l, left, y) => {
      const mid = y + lh / 2;
      if (this.mark?.file === f && this.mark.line === l) {
        g.fillStyle = theme.out;
        g.globalAlpha = 0.2;
        g.fillRect(left - gutter, y, colW - 2 * gw, lh);
        g.globalAlpha = 1;
      }
      let ink = -1;
      g.textAlign = 'left';
      for (const [column, text, token] of lines[l]) {
        const x = left + column * gw;
        if (column >= f.wide || x > cam.w) break;
        if (x + text.length * gw * 2 < 0) continue;
        if (token !== ink) g.fillStyle = inks[(ink = token)];
        const over = column + text.length > f.wide;
        g.fillText(over ? `${text.slice(0, f.wide - column - 1)}…` : text, x, mid);
      }
      if (lh < 9) return;
      g.fillStyle = theme.code.com;
      g.globalAlpha = 0.7;
      g.textAlign = 'right';
      g.fillText(String(l + 1), left - gw * 1.4, mid);
      g.globalAlpha = 1;
    });
    g.textRendering = 'auto';
  }

  /** Changed lines: a band across each, never so thin that it gets lost, and a frame round the file. */
  drawChanges(f, r, lh) {
    const { g, theme, cam } = this;
    const { gw } = this.textFrame(f);
    g.fillStyle = theme.change;
    for (const [a, b] of f.changed) {
      for (const p of linesBox(f, a, b)) {
        const x = cam.sx(p.x);
        const y = cam.sy(p.y);
        const w = p.w * cam.k;
        const h = Math.max(2, p.h * cam.k);
        if (x > cam.w || y > cam.h || x + w < 0 || y + h < 0) continue;
        g.globalAlpha = lh < TEXT_ON ? 0.55 : 0.16;
        g.fillRect(x, y, w, h);
        g.globalAlpha = 1;
        g.fillRect(x, y, Math.max(2, gw * 0.4), h);
      }
    }
    g.strokeStyle = theme.change;
    g.lineWidth = 1.5;
    g.strokeRect(r.x, r.y, r.w, r.h);
  }

  /** Names over the blocks of a file, for as long as its text cannot be read. */
  nameSymbols(f, lh) {
    const { cam } = this;
    const t = f.text;
    const { x, y, colW, gw } = this.textFrame(f);
    const width = colW - 2 * gw;
    if (width < 40) return;
    const taken = new Map(); // column -> bottom of the last name in it
    for (const s of [...f.syms].sort((a, b) => a.l0 - b.l0 || b.l1 - a.l1)) {
      if (!blockKind(s) || s.l1 - s.l0 < 2) continue;
      const c = Math.floor(s.l0 / t.per);
      const top = y + (s.l0 - c * t.per) * lh;
      const height = (Math.min(s.l1 + 1, (c + 1) * t.per) - s.l0) * lh;
      const size = Math.max(9, Math.min(height * 0.5, (width * 0.92) / (s.name.length * 0.5), 15));
      if (height < size * 1.4 || top < (taken.get(c) ?? -Infinity)) continue;
      const mid = top + Math.min(height / 2, size * 0.75 + 2);
      taken.set(c, mid + size * 0.7);
      const left = x + c * colW;
      if (left > cam.w || left + width < 0 || top > cam.h || top + height < 0) continue;
      this.labels.push({
        node: s,
        kind: 'name',
        x: left + 4,
        y: mid,
        room: width - 8,
        size,
        hue: isFaded(f) ? null : f.region.hue,
      });
    }
  }

  // ---- labels -------------------------------------------------------------------------------------------
  drawLabel(l, alpha) {
    if (alpha <= 0) return;
    const { g } = this;
    g.globalAlpha = alpha;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    if (l.kind === 'name') this.drawName(l);
    else if (l.kind === 'head') this.drawHeader(l);
    else this.drawCentre(l);
    g.globalAlpha = 1;
  }
  place(node, kind, x, y, w, h) {
    this.placed.push({ node, kind, x, y, w, h });
  }
  inkOf(hue) {
    return hue === null ? this.theme.ink : this.tint('name', hue);
  }

  drawName({ node: s, x, y, room, size, hue }) {
    const { g, theme } = this;
    setFont(g, 500, size);
    g.textAlign = 'left';
    const text = clip(g, s.name, room);
    const w = g.measureText(text).width;
    g.fillStyle = hue === null ? theme.fadedLand : this.tint(blockKind(s), hue);
    g.fillRect(x - 3, y - size * 0.62, w + 6, size * 1.24);
    g.fillStyle = hue === null ? theme.mute : this.inkOf(hue);
    g.fillText(text, x, y);
    this.place(s, 'name', x, y - size / 2, w, size);
  }

  drawHeader({ node: n, r, hue }) {
    const { g, theme, cam } = this;
    const dir = n.type === 'dir';
    const size = headerSize(n, cam.k, dir ? 19 : 15);
    const pad = r.w * (dir ? 0.012 : 0.02) + 2;
    const y = r.y + n.head * cam.k * 0.52;
    if (y < -10 || y > cam.h + 10) return;
    const x = Math.min(Math.max(r.x + pad, 8), r.x + r.w - 60); // stay in view while its box is
    const room = r.x + r.w - pad - x;
    g.textAlign = 'left';
    setFont(g, dir ? 700 : 500, size);
    g.fillStyle = this.inkOf(hue);
    const name = clip(g, n.name, room);
    const w = g.measureText(name).width;
    g.fillText(name, x, y);
    this.place(n, 'head', x, y - size / 2, w, size);
    if (room - w < 90 || size < 10) return;
    setFont(g, 500, Math.max(10, size * 0.78));
    g.fillStyle = theme.mute;
    const count = `${n.lines.toLocaleString('en-US')} ${this.lineWord}`;
    const cw = g.measureText(count).width;
    g.textAlign = 'right';
    g.fillText(count, x + room, y);
    g.textAlign = 'left';
    const spare = room - w - cw - 34;
    if (n.doc && spare > 120) g.fillText(clip(g, n.doc, spare), x + w + 12, y);
  }

  drawCentre({ node: n, r, hue }) {
    const { g, theme } = this;
    const dir = n.type === 'dir';
    const weight = dir ? 700 : 500;
    const fit = fitName(g, n.name, r.w, r.h, { weight, min: dir ? 9.5 : 9, max: dir ? 24 : 13 });
    if (!fit) return;
    const { lines, size, turned } = fit;
    const faded = isFaded(n);
    const back = dir
      ? hue === null
        ? theme.ground[1]
        : this.tint('land', hue)
      : hue === null
        ? theme.faded
        : this.tint('sheet', hue);
    setFont(g, weight, size);
    g.textAlign = 'center';
    g.strokeStyle = faded ? (dir ? theme.fadedLand : theme.faded) : back;
    g.lineWidth = Math.max(3, size * 0.32);
    g.fillStyle = faded ? theme.mute : this.inkOf(hue);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    g.save();
    g.translate(cx, cy);
    if (turned) g.rotate(-Math.PI / 2);
    let width = 0;
    lines.forEach((s, i) => {
      const y = (i - (lines.length - 1) / 2) * size * 1.05;
      width = Math.max(width, g.measureText(s).width);
      g.strokeText(s, 0, y);
      g.fillText(s, 0, y);
    });
    g.restore();
    const height = size * lines.length;
    if (turned) this.place(n, 'centre', cx - height / 2, cy - width / 2, height, width);
    else this.place(n, 'centre', cx - width / 2, cy - height / 2, width, height);
  }

  // ---- arrows ---------------------------------------------------------------------------------------------
  drawLinks(n, alpha) {
    const { g, theme, cam } = this;
    let list = n.links;
    if (list.length > MAX_LINKS) list = [...list].sort((a, b) => b[2] - a[2]).slice(0, MAX_LINKS);
    const most = Math.log2(1 + Math.max(...list.map((l) => l[2])));
    for (const [a, b, count, against] of list) {
      g.globalAlpha = alpha * theme.linkAlpha * (0.45 + (0.75 * Math.log2(1 + count)) / most);
      this.arrow(cam.rect(a), cam.rect(b), theme.link, 0.9 + Math.log2(1 + count) * 0.28, against);
    }
    g.globalAlpha = 1;
  }

  arrow(a, b, color, width, dashed = false) {
    const { g, cam } = this;
    const p = facing(a, b, 14);
    const q = facing(b, a, 12);
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 3 || d > 60000) return;
    if (Math.max(p.x, q.x) < 0 || Math.min(p.x, q.x) > cam.w || Math.max(p.y, q.y) < 0 || Math.min(p.y, q.y) > cam.h) return;
    const bend = Math.min(d * 0.14, 60);
    const mx = (p.x + q.x) / 2 - (dy / d) * bend;
    const my = (p.y + q.y) / 2 + (dx / d) * bend;
    const e = Math.hypot(q.x - mx, q.y - my) || 1;
    const ux = (q.x - mx) / e;
    const uy = (q.y - my) / e;
    const s = Math.min(4 + width * 1.7, d * 0.4);
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = width;
    g.setLineDash(dashed ? [5, 4] : []);
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.quadraticCurveTo(mx, my, q.x - ux * s * 0.8, q.y - uy * s * 0.8);
    g.stroke();
    g.setLineDash([]);
    g.beginPath();
    g.moveTo(q.x, q.y);
    g.lineTo(q.x - ux * s - uy * s * 0.55, q.y - uy * s + ux * s * 0.55);
    g.lineTo(q.x - ux * s + uy * s * 0.55, q.y - uy * s - ux * s * 0.55);
    g.fill();
  }

  /** Arrows from a node to all it uses, and to it from all that use it. */
  drawRelations(focus, rel, strength) {
    const { g, theme, cam } = this;
    const at = cam.rect(focus);
    const most = Math.max(1, ...rel.out.map((r) => r[1]), ...rel.in.map((r) => r[1]));
    if (focus.type === 'sym') strength *= 1 - 0.6 * smooth(8, 13, cam.lineHeight(focus.file)); // do not cross out the code
    const draw = (list, color, out) => {
      for (const [n, count] of list.slice(0, MAX_RELATIONS)) {
        const r = cam.rect(n);
        const share = Math.log2(1 + count) / Math.log2(1 + most);
        g.globalAlpha = (0.4 + 0.55 * share) * strength;
        this.ring(r, color);
        this.arrow(out ? at : r, out ? r : at, color, 1.2 + share * 2.2);
      }
    };
    draw(rel.in, theme.in, false);
    draw(rel.out, theme.out, true);
    // Implementing or extending is a tie of its own kind: dashed.
    g.globalAlpha = 0.9 * strength;
    for (const n of rel.subs.slice(0, MAX_RELATIONS)) this.tie(cam.rect(n), at, theme.in, cam.rect(n));
    for (const n of rel.bases.slice(0, MAX_RELATIONS)) this.tie(at, cam.rect(n), theme.out, cam.rect(n));
    g.globalAlpha = 1;
    this.outline(focus, theme.pick, this.selected === focus ? 2.5 : 1.5);
  }

  tie(from, to, color, framed) {
    this.ring(framed, color);
    this.arrow(from, to, color, 1.8, true);
  }

  /** A traced path: its steps joined by arrows and numbered as in the panel. */
  drawTrail() {
    const { g, theme, cam } = this;
    const near = 24;
    const spots = [];
    this.trail.forEach(({ node, how }, i) => {
      const r = cam.rect(node);
      if (i) this.arrow(cam.rect(this.trail[i - 1].node), r, theme.out, 3, how === 'implemented');
      this.outline(node, theme.out, 2);
      const spot = { x: r.x + Math.min(r.w / 2, 60), y: r.y + Math.min(r.h / 2, 60) };
      while (spots.some((s) => Math.hypot(s.x - spot.x, s.y - spot.y) < near)) spot.x += near;
      spots.push(spot);
    });
    setFont(g, 700, 13);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    spots.forEach(({ x, y }, i) => {
      g.fillStyle = theme.out;
      g.beginPath();
      g.arc(x, y, 11, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = theme.onOut;
      g.fillText(String(i + 1), x, y + 0.5);
    });
  }

  ring(r, color) {
    const { g, cam } = this;
    if (r.x > cam.w || r.y > cam.h || r.x + r.w < 0 || r.y + r.h < 0) return;
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = 1.5;
    if (Math.min(r.w, r.h) > 5) g.strokeRect(r.x, r.y, r.w, r.h);
    else {
      g.beginPath();
      g.arc(r.x + r.w / 2, r.y + r.h / 2, 3, 0, Math.PI * 2);
      g.fill();
    }
  }

  /** Dim everything but the boxes to keep. Returns how dark the veil is. */
  drawVeil(focus, keep) {
    const { g, theme, cam } = this;
    let alpha = 0.5;
    if (focus) {
      const r = cam.rect(focus);
      if (focus.type === 'sym') alpha *= 1 - smooth(4, 7, cam.lineHeight(focus.file));
      alpha *= 1 - smooth(0.7, 1.3, Math.max(r.w / cam.w, r.h / cam.h));
    }
    if (alpha < 0.02) return 0;
    g.beginPath();
    g.rect(0, 0, cam.w, cam.h);
    const set = new Set(keep);
    for (const n of set) {
      if (nestedIn(n, set)) continue; // a hole inside a hole would be filled again
      const r = cam.rect(n);
      g.rect(r.x, r.y, r.w, r.h);
    }
    g.globalAlpha = alpha;
    g.fillStyle = theme.veil;
    g.fill('evenodd');
    g.globalAlpha = 1;
    return alpha;
  }

  outline(n, color, width) {
    const { g, cam } = this;
    g.strokeStyle = color;
    g.lineWidth = width;
    const boxes = n.type === 'sym' ? linesBox(n.file, n.l0, n.l1) : [boxOf(n)];
    for (const b of boxes) {
      const x = cam.sx(b.x);
      const y = cam.sy(b.y);
      const w = b.w * cam.k;
      const h = b.h * cam.k;
      if (w >= 6 && h >= 4) {
        g.strokeRect(x - 1, y - 1, w + 2, h + 2);
        continue;
      }
      g.beginPath(); // too small to frame: circle the spot
      g.arc(x + w / 2, y + h / 2, 6, 0, Math.PI * 2);
      g.stroke();
      return;
    }
  }

  underline({ file: f, line, v0, v1 }) {
    const { g, cam } = this;
    const t = f.text;
    const { x, y, colW, gw } = this.textFrame(f);
    const c = Math.floor(line / t.per);
    g.fillStyle = this.theme.out;
    const size = t.em * cam.k;
    g.fillRect(
      x + c * colW + (t.gutter + v0) * gw,
      y + (line - c * t.per + 0.88) * cam.lineHeight(f),
      (v1 - v0) * gw,
      Math.max(1.5, size * 0.09),
    );
  }
}

/** Tests, generated files and docs are drawn without colour. */
export function isFaded(n) {
  if (n.type === 'file') return n.cls !== 0;
  n.faded ??= n.kids.every(isFaded);
  return n.faded;
}

export function blockKind(s) {
  if (s.kind === 'func' || s.kind === 'method') return 'func';
  if (s.kind === 'type' || s.kind === 'class' || s.kind === 'interface') return 'type';
  return null;
}

function inAny(node, list) {
  for (let n = node; n; n = outer(n)) if (list.includes(n)) return true;
  return false;
}
function nestedIn(node, set) {
  for (let n = outer(node); n; n = outer(n)) if (set.has(n)) return true;
  return false;
}
function outer(n) {
  if (n.type !== 'sym') return n.parent;
  return n.up >= 0 ? n.file.syms.find((s) => s.id === n.up) : n.file;
}

function fillBox(g, r, radius) {
  const round = Math.min(radius, Math.min(r.w, r.h) * 0.03);
  if (round < 1) {
    g.fillRect(r.x, r.y, r.w, r.h);
    return;
  }
  g.beginPath();
  g.roundRect(r.x, r.y, r.w, r.h, round);
  g.fill();
}

/** The point on r's border that faces the other box, pulled inward by up to `pull` pixels. */
function facing(r, other, pull) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = other.x + other.w / 2 - cx;
  const dy = other.y + other.h / 2 - cy;
  const edge = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity, 1);
  const length = Math.hypot(dx, dy) * edge;
  const t = length ? edge * (1 - Math.min(0.35, pull / length)) : 0;
  return { x: cx + dx * t, y: cy + dy * t };
}
