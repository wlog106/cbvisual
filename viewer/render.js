// Draws the plane at any zoom. There is one set of coordinates; what changes with scale is how much
// of a box is worth drawing: name, then blocks, then line shapes, then the text itself.
import { GLYPH, boxOf, cutAt, linesBox, widthOf } from './layout.js';
import { silhouette, tokenize, TOKENS } from './highlight.js';
import { Camera } from './camera.js';
import { tailsOf, within } from './graph.js';
import { clip, fitName, hasHeader, headerSize, setFont, fitLine } from './labels.js';
import { CODE_FONT, THEMES } from './theme.js';

const TEXT_ON = 6.5; // line height in pixels at which text replaces line shapes
const NAMES_OFF = 9; // and at which it can be read well enough to do without the names on top
const FLASH_MS = 2600;
const TOP_NAME = 24; // largest name on the map
const MAX_RELATIONS = 120; // boxes framed around a selected one
const MAX_FAN = 16; // and how many of them get an arrow, each way
const MAX_GLANCE = 10; // the same while the pointer only passes over it
const SHORTEST = 18; // an arrow between neighbours is at least this long, in pixels
const GRIP = 5; // how close to an arrow a click has to be, in pixels
const EDGE = 8; // the rim of an open folder that still means the folder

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
    this.tie = null; // { a, b } the arrow that was clicked
    this.ends = null; // [from, to] of a path that was looked for in vain
    this.over = null; // { a, b } the arrow under the pointer
    this.arrowCount = 14; // how many arrows between areas are drawn at once, at any zoom
    this.arrows = []; // those drawn in the last frame, with their curves
    this.named = new Set(); // what had its name on the map in the last frame
    this.changes = null; // changed files, while they are shown
    this.heat = null; // colours by history instead of by area
    this.hatches = new Map(); // theme -> the pattern for what has no history
    this.relations = () => null; // set by the app
    this.onframe = () => {};
    this.countLines = String;
    this.colors = new Map();
    this.queued = false;
    this.fresh = null; // { nodes, start }: files that just changed under a live map
  }

  /** Point out nodes for a moment. */
  flash(nodes) {
    this.fresh = nodes.length ? { nodes, start: null } : null; // starts when it is first seen
    this.redraw();
  }

  setRoot(root) {
    this.root = root;
    this.cam.root = root;
    this.hover = this.hint = this.link = this.over = null; // things on the old map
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
  /** The hue a node is drawn in, or null for greys. */
  hueOf(n) {
    return this.heat || !n.region || isFaded(n) ? null : n.region.hue;
  }
  /** The colour of a box. `isWhole`: with nothing of what is inside, so that it has to stand for that. */
  paperOf(n, isWhole = n.type === 'file') {
    const { theme, heat } = this;
    if (!n.region) return theme.ground[0];
    const turn = n.type === 'dir' && shade(n) % 2;
    if (heat) {
      const level = isWhole ? heat.levelOf(n) : null;
      if (level !== null) return theme.heat[level];
      return n.type === 'file' || turn ? theme.faded : theme.fadedLand;
    }
    if (isFaded(n)) return n.type === 'file' ? theme.faded : theme.fadedLand;
    return this.tint(n.type === 'file' ? 'sheet' : turn ? 'inner' : 'land', n.region.hue);
  }
  /** Diagonal lines: grey would look like a step of the history. */
  hatch() {
    const { theme } = this;
    if (!this.hatches.has(theme)) {
      const tile = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
      const g = tile.getContext('2d');
      g.fillStyle = theme.faded;
      g.fillRect(0, 0, 8, 8);
      g.strokeStyle = theme.mute;
      g.globalAlpha = 0.45;
      for (const x of [-8, 0, 8]) {
        g.moveTo(x - 1, 9);
        g.lineTo(x + 9, -1);
      }
      g.stroke();
      this.hatches.set(theme, this.g.createPattern(tile, 'repeat'));
    }
    return this.hatches.get(theme);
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
  /** The smallest thing under a pixel whose name is on the map. */
  pick(px, py) {
    const [x, y] = this.cam.at(px, py);
    const { k } = this.cam;
    const inside = (n) => x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h;
    const rim = (n) => Math.min(x - n.x, n.x + n.w - x, y - n.y, n.y + n.h - y) * k < EDGE;
    let n = this.root;
    if (!inside(n)) return null;
    while (n.type === 'dir') {
      if (n !== this.root && (!hasHeader(n, k) || rim(n))) return n;
      const kid = n.kids.find(inside);
      if (!kid || !this.named.has(kid)) return n; // nobody can mean a box that has no name
      n = kid;
    }
    const line = this.lineAt(n, x, y)?.line;
    if (line === undefined || !hasHeader(n, k)) return n;
    const lh = this.cam.lineHeight(n);
    let hit = null;
    for (const s of n.syms) {
      if (line < s.l0 || line > s.l1 || (s.l1 - s.l0 + 1) * lh < 11 || (lh < TEXT_ON && !this.named.has(s))) continue;
      if (!hit || s.l1 - s.l0 <= hit.l1 - hit.l0) hit = s;
    }
    return hit || n;
  }
  /** The smallest box around the middle of a view that still fills a good part of it. */
  placeIn([cx, cy, k]) {
    const { cam, root } = this;
    if (k <= cam.fit(root)[2] * 1.05) return root;
    const [px, py] = cam.middle();
    const x = cx + (px - cam.w / 2) / k;
    const y = cy + (py - cam.h / 2) / k;
    const large = (b) => b.w * k > cam.w * 0.42 || b.h * k > cam.h * 0.5;
    const around = (b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h && large(b);
    let n = root;
    while (n.type === 'dir') {
      const kid = n.kids.find(around);
      if (!kid) return n;
      n = kid;
    }
    let best = n;
    for (const s of n.syms) {
      if (best !== n && s.l1 - s.l0 > best.l1 - best.l0) continue;
      if (linesBox(n, s.l0, s.l1).some(around)) best = s;
    }
    return best;
  }
  /** The arrow under a pixel, or null. */
  arrowAt(px, py) {
    let best = null;
    let least = GRIP;
    for (const arrow of this.arrows) {
      const d = distanceTo(arrow, px, py);
      if (d < least) [best, least] = [arrow, d];
    }
    return best;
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
    const { g, theme, cam } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.globalAlpha = 1;
    g.fillStyle = theme.ground[0];
    g.fillRect(0, 0, this.cam.w, this.cam.h);
    this.labels = []; // queued while boxes are drawn, painted over them
    this.placed = []; // where labels ended up, for the checks in test/browser
    this.linked = []; // folders whose inner arrows are to be drawn
    this.arrows = [];
    this.named = new Set();
    this.filled = 0; // how much of the view the largest area takes
    this.main = null; // and which one that is
    this.reading = 0; // 1 once the view is mostly text to be read: arrows would only cross it out
    this.drawNode(this.root, 0, TOP_NAME);

    const pair = this.trail || this.tie || this.ends;
    const focus = pair ? null : this.selected || this.hover;
    const rel = focus && this.relations(focus);
    const others = rel ? [...rel.out.map((x) => x[0]), ...rel.in.map((x) => x[0]), ...rel.subs, ...rel.bases] : [];
    const related = others.length > 0;
    // Once inside a selected folder, its inner structure matters more than its outside ties.
    let inside = 0;
    if (related && focus.type === 'dir') {
      const r = this.cam.rect(focus);
      inside = smooth(0.45, 0.8, Math.max(r.w / this.cam.w, r.h / this.cam.h));
    }
    const strength = (1 - this.reading) * (pair ? 0.12 : related ? 0.15 + 0.85 * inside : 1);
    const closer = smooth(1.05, 1.4, cam.k / cam.fit(this.root)[2]);
    const alone = smooth(0.55, 0.85, this.filled) * closer; // 1 once inside a single area
    this.drawLinks(this.root.areaLinks, (1 - alone) * strength, { limit: this.arrowCount, passing: 1 - closer });
    // The open folders share as many again: two dozen small tangles are no better than a large one.
    const each = Math.max(3, Math.ceil(this.arrowCount / Math.max(1, this.linked.length)));
    for (const { n, alpha } of this.linked) {
      const passing = this.main && within(n, this.main.n) ? 1 : 1 - closer;
      this.drawLinks(n.links, alpha * strength, { limit: standouts(n.links, each), passing });
    }

    let keep = null;
    if (this.trail) keep = this.trail.map((s) => s.node);
    else if (this.tie) keep = [this.tie.a, this.tie.b];
    else if (this.ends) keep = this.ends;
    else if (this.selected && related) keep = [focus, ...others];
    else if (!this.selected && this.changes?.length && !this.heat) keep = this.changes;
    keep &&= new Set(keep);
    const veil = keep ? this.drawVeil(this.selected ? focus : null, keep) : 0;
    const near = [];
    const above = new Set(); // folders that hold something kept: they say where it is
    if (veil) for (const n of keep) for (let p = outer(n); p; p = outer(p)) above.add(p);
    for (const l of this.labels) {
      if (veil && (above.has(l.node) || isIn(l.node, keep))) near.push(l);
      else this.drawLabel(l, 1 - veil * 1.2);
    }
    if (related) this.drawRelations(focus, rel, (1 - inside * 0.7) * (1 - this.reading));
    else if (focus && focus === this.selected) this.outline(focus, theme.pick, 2.5);
    if (this.trail) this.drawTrail();
    if (this.tie) this.drawTie(this.tie, theme.out);
    for (const n of this.ends || []) this.outline(n, theme.out, 2);
    for (const l of near) this.drawLabel(l, 1);
    if (this.trail) this.drawSteps();
    if (this.hint) this.outline(this.hint, theme.pick, 2.5);
    if (this.over) this.drawTie(this.over, theme.pick);
    if (this.link) this.underline(this.link);
    if (this.fresh) this.drawFresh();
  }
  drawFresh() {
    this.fresh.start ??= performance.now();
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
  /** `size` is the largest font for its name; 0 when what holds it is not open yet. */
  drawNode(n, depth, size) {
    const { g, theme, cam } = this;
    const r = cam.rect(n);
    if (r.x > cam.w || r.y > cam.h || r.x + r.w < 0 || r.y + r.h < 0 || r.w < 1 || r.h < 1) return;
    if (n.type === 'file') return this.drawFile(n, r, size);
    const hasRoom = Math.min(r.w, r.h) > 9;
    g.fillStyle = n.region ? this.paperOf(n, !hasRoom) : theme.ground[Math.min(depth, 2)];
    const paper = g.fillStyle;
    if (depth) fillBox(g, r, 5);
    const open = n === this.root || hasHeader(n, cam.k);
    // What is inside never has a larger name than what it is in.
    const inner = n === this.root ? size : Math.max(11, headerSize(n, cam.k, size) * 0.92);
    if (hasRoom) for (const k of n.kids) this.drawNode(k, depth + 1, size && open ? inner : 0);
    if (n !== this.root && size) this.addLabel({ node: n, kind: open ? 'head' : 'centre', r, hue: this.hueOf(n), size, paper });
    if (n.region === n) this.weigh(n, r);
    if (n.region && n.links.length) {
      const grown = smooth(420, 640, Math.min(r.w, r.h * 1.4));
      const alpha = grown * (1 - smooth(1.5, 3.2, Math.max(r.w / cam.w, r.h / cam.h)));
      if (alpha > 0.02) this.linked.push({ n, alpha });
    }
  }

  /** Is this the area that takes up most of the view? */
  weigh(n, r) {
    const { cam } = this;
    this.filled = Math.max(this.filled, covered(r, cam));
    const across = Math.min(r.x + r.w, cam.w - cam.inset.r) - Math.max(r.x, cam.inset.l);
    const down = Math.min(r.y + r.h, cam.h - cam.inset.b) - Math.max(r.y, cam.inset.t);
    const size = Math.max(0, across) * Math.max(0, down);
    if (size > (this.main?.size || 0)) this.main = { n, size, share: spanned(r, cam) };
  }

  /** Queue a name, unless no useful part of it fits. */
  addLabel(l) {
    if (l.kind === 'centre') {
      const dir = l.node.type === 'dir';
      const max = Math.min(dir ? 24 : 13, l.size);
      l.fit = fitName(this.g, l.node.name, l.r.w, l.r.h, {
        weight: dir ? 700 : 500,
        min: dir ? 9.5 : 9,
        max,
        tails: l.node.tails,
      });
      if (!l.fit) return;
    }
    this.labels.push(l);
    this.named.add(l.node);
  }

  drawFile(f, r, size) {
    const lh = this.cam.lineHeight(f);
    const { g, cam } = this;
    if (f.region === f) this.weigh(f, r);
    if (covered(r, cam) > 0.25) this.reading = Math.max(this.reading, smooth(8, 11, lh));
    g.fillStyle = this.paperOf(f);
    fillBox(g, r, 3);
    if (this.heat && this.heat.levelOf(f) === null) {
      const lines = this.hatch();
      lines.setTransform(new DOMMatrix([1, 0, 0, 1, r.x, r.y])); // they move with the box
      g.fillStyle = lines;
      fillBox(g, r, 3);
    }
    if (this.heat && lh > 2.5) this.layPaper(f, r, lh);
    if (Math.min(r.w, r.h) >= 16) {
      this.drawBlocks(f, lh);
      if (lh > 0.32 && lh < TEXT_ON) this.drawShapes(f, lh);
      if (lh >= TEXT_ON) this.drawText(f, lh);
      if (size && hasHeader(f, cam.k) && lh < NAMES_OFF && r.w > 90) this.nameSymbols(f, lh);
    }
    if (this.changes && f.changed) this.drawChanges(f, r, lh);
    if (size) this.addLabel({ node: f, kind: hasHeader(f, cam.k) ? 'head' : 'centre', r, hue: this.hueOf(f), size });
  }

  /** Text is read on paper. The colour stays around it, or a file would go through those of all other steps. */
  layPaper(f, r, lh) {
    const { g, theme } = this;
    const { x, y, colW } = this.textFrame(f);
    const edge = Math.max(4, (x - r.x) * 0.5);
    const top = Math.max(r.y + edge, y - lh * 0.5);
    const right = Math.min(r.x + r.w - edge, x + f.text.cols * colW);
    [g.fillStyle] = theme.heat;
    g.globalAlpha = smooth(2.5, 5, lh);
    g.fillRect(r.x + edge, top, Math.max(0, right - r.x - edge), Math.max(0, r.y + r.h - edge - top));
    g.globalAlpha = 1;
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
    const hue = this.hueOf(f);
    g.globalAlpha = 1 - 0.5 * smooth(6, 12, lh);
    for (const s of f.syms) {
      const kind = blockKind(s);
      if (!kind || s.up >= 0 || s.l1 === s.l0) continue;
      g.fillStyle = this.heat ? theme.block : hue === null ? theme.fadedLand : this.tint(kind, hue);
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
    const hue = this.hueOf(f);
    g.globalAlpha = smooth(0.32, 0.7, lh) * (this.heat ? 0.14 + 0.26 * smooth(2.5, 5, lh) : hue === null ? 0.4 : 0.55); // the colour is what counts then
    g.fillStyle = this.heat ? theme.ink : hue === null ? theme.mute : this.tint('bar', hue);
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
        if (x > cam.w) break;
        if (token !== ink) g.fillStyle = inks[(ink = token)];
        const columns = widthOf(text, column);
        if (column + columns > f.wide) {
          // Too long for its column. Say so, also when this token would start past the end.
          const from = Math.min(column, f.wide - 1);
          g.fillText(`${column < f.wide ? cutAt(text, f.wide - column - 1) : ''}…`, left + from * gw, mid);
          break;
        }
        if (x + columns * gw > 0) g.fillText(text, x, mid);
      }
      if (lh < 9) return;
      g.fillStyle = theme.code.com;
      g.globalAlpha = 0.8;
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
        if (this.heat && lh < TEXT_ON) continue; // the outline says it, and the colour can be seen
        g.globalAlpha = lh < TEXT_ON ? 0.55 : 0.16;
        g.fillRect(x, y, w, h);
        g.globalAlpha = 1;
        g.fillRect(x, y, Math.max(2, gw * 0.4), h);
      }
    }
    if (this.heat) this.casing(() => g.strokeRect(r.x, r.y, r.w, r.h), 2);
    g.strokeStyle = theme.change;
    g.lineWidth = this.heat ? 2 : 1.5;
    g.strokeRect(r.x, r.y, r.w, r.h);
  }

  /** Names over the blocks of a file, for as long as its text cannot be read. */
  nameSymbols(f, lh) {
    const { cam } = this;
    const t = f.text;
    const { x, y, colW, gw } = this.textFrame(f);
    const width = colW - 2 * gw;
    if (width < 40) return;
    f.symTails ||= tailsOf(f.syms.map((s) => s.name));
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
      this.addLabel({
        node: s,
        kind: 'name',
        x: left + 4,
        y: mid,
        room: width - 8,
        size,
        hue: this.hueOf(f),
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
    const text = fitLine(g, s.name, s.file.symTails.get(s.name), room);
    const w = g.measureText(text).width;
    g.fillStyle = this.heat ? this.paperOf(s.file) : hue === null ? theme.fadedLand : this.tint(blockKind(s), hue);
    g.fillRect(x - 3, y - size * 0.62, w + 6, size * 1.24);
    g.fillStyle = hue === null && !this.heat ? theme.mute : this.inkOf(hue);
    g.fillText(text, x, y);
    this.place(s, 'name', x, y - size / 2, w, size);
  }

  drawHeader({ node: n, r, hue, size: most, paper }) {
    const { g, theme, cam } = this;
    const dir = n.type === 'dir';
    const size = headerSize(n, cam.k, Math.min(dir ? 24 : 15, most));
    const pad = r.w * (dir ? 0.012 : 0.02) + 2;
    const y = r.y + n.head * cam.k * 0.52;
    if (y < -10 || y > cam.h + 10) return;
    const x = Math.max(r.x + pad, Math.min(8, r.x + r.w - 60)); // stay in view while its box is
    const room = r.x + r.w - pad - x;
    g.textAlign = 'left';
    setFont(g, dir ? 700 : 500, size);
    g.fillStyle = this.inkOf(hue);
    const name = clip(g, n.name, room);
    const w = g.measureText(name).width;
    this.halo(n, size);
    if (paper) g.strokeStyle = paper;
    g.strokeText(name, x, y);
    g.fillText(name, x, y);
    this.place(n, 'head', x, y - size / 2, w, size);
    if (room - w < 90 || size < 10) return;
    setFont(g, 500, Math.max(10, size * 0.78));
    g.fillStyle = this.heat ? theme.ink : hue === null ? theme.mute : this.tint('note', hue);
    const count = this.countLines(n.lines);
    const cw = g.measureText(count).width;
    const write = (text, at) => {
      g.strokeText(text, at, y);
      g.fillText(text, at, y);
    };
    write(count, x + room - cw);
    const spare = room - w - cw - 34;
    if (n.doc && spare > 120) write(clip(g, n.doc, spare), x + w + 12);
  }

  /** Names lie over arrows, on a rim of the colour that is under them. */
  halo(n, size) {
    const { g, theme } = this;
    const hue = this.hueOf(n);
    g.strokeStyle = this.heat ? this.rimOf(n) : hue === null ? theme.faded : this.tint('sheet', hue);
    g.lineWidth = Math.max(2.5, size * 0.22);
  }

  /** What is under a name while colours are those of the history. */
  rimOf(n) {
    if (n.type !== 'file') return this.paperOf(n);
    return this.cam.lineHeight(n) > 3.5 && !hasHeader(n, this.cam.k) ? this.theme.heat[0] : this.paperOf(n);
  }

  drawCentre({ node: n, r, hue, fit }) {
    const { g, theme } = this;
    const weight = n.type === 'dir' ? 700 : 500;
    const { lines, size, turned } = fit;
    setFont(g, weight, size);
    g.textAlign = 'center';
    this.halo(n, size);
    g.fillStyle = hue === null && !this.heat ? theme.mute : this.inkOf(hue);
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
  /**
   * The heaviest arrows of a list, among those that join two things in view: one that comes from
   * somewhere else, or goes there, only crosses out what is being looked at. `passing` is how much
   * is left of an arrow that crosses the main area without having anything to do with it.
   */
  drawLinks(list, alpha, { limit, passing = 1 }) {
    if (alpha < 0.02 || !list.length) return;
    const { theme, main } = this;
    const most = Math.log2(1 + list[0][2]);
    const aside = main ? 1 - smooth(0.35, 0.6, main.share) * (1 - passing) : 1;
    let drawn = 0;
    for (const [a, b, count, lesser] of list) {
      if (drawn >= limit) break;
      const seen = Math.min(this.inView(a), this.inView(b));
      const strength = alpha * smooth(0.1, 0.5, seen) * (a === main?.n || b === main?.n ? 1 : aside);
      if (strength < 0.02) continue;
      drawn++;
      const share = Math.log2(1 + count) / most;
      this.g.globalAlpha = strength * (0.3 + 0.5 * share ** 2);
      this.arrow(a, b, theme.link, 0.8 + 2.2 * share ** 2, lesser);
    }
    this.g.globalAlpha = 1;
  }
  /** How much of a box is in view, from 0 to 1; one that fills the view is in view. */
  inView(n) {
    const { cam } = this;
    const r = cam.rect(n);
    const i = cam.inset;
    const along = (from, size, low, high) =>
      Math.max(0, Math.min(from + size, high) - Math.max(from, low)) / Math.min(size, high - low);
    return Math.min(along(r.x, r.w, i.l, cam.w - i.r), along(r.y, r.h, i.t, cam.h - i.b));
  }

  /** From the edge of one node to the edge of another, in one stroke with its head. */
  /** A light rim under a line, for the dark steps of the history have about the depth of the colours for arrows. */
  casing(stroke, width) {
    const { g, theme } = this;
    const alpha = g.globalAlpha;
    [g.strokeStyle] = theme.heat;
    g.lineWidth = width + 2.5;
    g.globalAlpha = alpha * 0.8;
    stroke();
    g.globalAlpha = alpha;
  }

  arrow(from, to, color, width, dashed = false) {
    const { g, cam } = this;
    const a = cam.rect(from);
    const b = cam.rect(to);
    let p = facing(a, b);
    let q = facing(b, a);
    if (Math.hypot(q.x - p.x, q.y - p.y) < SHORTEST) {
      // Neighbours: reach a little into both, or there is nothing to see.
      const [dx, dy] = [b.x + b.w / 2 - a.x - a.w / 2, b.y + b.h / 2 - a.y - a.h / 2];
      const l = Math.hypot(dx, dy);
      if (l < SHORTEST) return;
      const [mx, my] = [(p.x + q.x) / 2, (p.y + q.y) / 2];
      const [ex, ey] = [(dx / l) * (SHORTEST / 2), (dy / l) * (SHORTEST / 2)];
      p = { x: mx - ex, y: my - ey };
      q = { x: mx + ex, y: my + ey };
    }
    const inView = nearView(p, q, cam);
    if (!inView) return;
    [p, q] = inView;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const d = Math.hypot(dx, dy);
    const bend = Math.min(d * 0.14, 60);
    const m = { x: (p.x + q.x) / 2 - (dy / d) * bend, y: (p.y + q.y) / 2 + (dx / d) * bend };
    const e = Math.hypot(q.x - m.x, q.y - m.y) || 1;
    const ux = (q.x - m.x) / e;
    const uy = (q.y - m.y) / e;
    const s = Math.min(5 + width * 2, d * 0.5);
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.quadraticCurveTo(m.x, m.y, q.x - ux * s, q.y - uy * s); // stops where the head begins
    if (this.heat && color !== this.theme.link) this.casing(() => g.stroke(), width);
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = width;
    g.setLineDash(dashed ? [5, 4] : []);
    g.stroke();
    g.setLineDash([]);
    g.beginPath();
    g.moveTo(q.x, q.y);
    g.lineTo(q.x - ux * s - uy * s * 0.45, q.y - uy * s + ux * s * 0.45);
    g.lineTo(q.x - ux * s + uy * s * 0.45, q.y - uy * s - ux * s * 0.45);
    g.fill();
    if (g.globalAlpha > 0.12) this.arrows.push({ a: from, b: to, p, m, q });
  }

  /** One arrow on its own, with the two boxes it joins. */
  drawTie({ a, b }, color) {
    this.outline(a, color, 2);
    this.outline(b, color, 2);
    this.arrow(a, b, color, 3);
  }

  /** Arrows from a node to all it uses, and to it from all that use it. */
  drawRelations(focus, rel, strength) {
    const { g, theme, cam } = this;
    const most = Math.max(1, ...rel.out.map((r) => r[1]), ...rel.in.map((r) => r[1]));
    const users = new Set(rel.in.map((r) => r[0]));
    const fan = focus === this.selected ? MAX_FAN : MAX_GLANCE;
    const draw = (list, color, out) => {
      for (const [i, [n, count]] of list.slice(0, MAX_RELATIONS).entries()) {
        const share = Math.log2(1 + count) / Math.log2(1 + most);
        g.globalAlpha = 0.45 + 0.55 * share;
        // Used and a user at once: one ring around the other.
        this.ring(cam.rect(n), color, out && users.has(n) ? 3.5 : 0);
        if (strength < 0.02 || i >= fan) continue;
        g.globalAlpha = (0.4 + 0.55 * share) * strength;
        this.arrow(out ? focus : n, out ? n : focus, color, 1.2 + share * 2.2);
      }
    };
    draw(rel.in, theme.in, false);
    draw(rel.out, theme.out, true);
    // Implementing or extending is a tie of its own kind: dashed.
    const kin = (n, from, to, color) => {
      g.globalAlpha = 0.9;
      this.ring(cam.rect(n), color);
      g.globalAlpha = 0.9 * strength;
      if (strength > 0.02) this.arrow(from, to, color, 1.8, true);
    };
    for (const n of rel.subs.slice(0, MAX_RELATIONS)) kin(n, n, focus, theme.in);
    for (const n of rel.bases.slice(0, MAX_RELATIONS)) kin(n, focus, n, theme.out);
    g.globalAlpha = 1;
    this.outline(focus, theme.pick, this.selected === focus ? 2.5 : 1.5);
  }

  /** A traced path: its steps joined by arrows. */
  drawTrail() {
    const { g, theme } = this;
    this.trail.forEach(({ node, how }, i) => {
      g.globalAlpha = 1 - this.reading;
      if (i) this.arrow(this.trail[i - 1].node, node, theme.out, 3, how === 'implemented');
      g.globalAlpha = 1;
      this.outline(node, theme.out, 2);
    });
  }
  /** The steps of a path, numbered as in the panel. They lie over the names. */
  drawSteps() {
    const { g, theme, cam } = this;
    const near = 24;
    const spots = [];
    this.trail.forEach(({ node }) => {
      const r = cam.rect(node);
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

  /** A coloured frame, set off from whatever colour it lies on. */
  ring(r, color, out = 0) {
    const { g, cam, theme } = this;
    if (r.x > cam.w || r.y > cam.h || r.x + r.w < 0 || r.y + r.h < 0) return;
    if (Math.min(r.w, r.h) > 7) {
      for (const [paint, width] of [
        [theme.ground[0], 4],
        [color, 2],
      ]) {
        g.strokeStyle = paint;
        g.lineWidth = width;
        g.strokeRect(r.x - out, r.y - out, r.w + 2 * out, r.h + 2 * out);
      }
      return;
    }
    g.fillStyle = color;
    g.beginPath();
    g.arc(r.x + r.w / 2 + out, r.y + r.h / 2, 3, 0, Math.PI * 2);
    g.fill();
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
    const holes = [];
    for (const n of keep) {
      if (nestedIn(n, keep)) continue;
      const boxes = n.type === 'sym' ? linesBox(n.file, n.l0, n.l1) : [n];
      for (const b of boxes) {
        const [x, y] = [Math.round(cam.sx(b.x)), Math.round(cam.sy(b.y))];
        if (x < cam.w && y < cam.h && x + b.w * cam.k > 0 && y + b.h * cam.k > 0)
          holes.push([x, y, Math.round(b.w * cam.k), Math.round(b.h * cam.k)]);
      }
    }
    // Where two holes overlap, the area would be filled again. Cut those one after the other.
    const cut = (some) => {
      g.beginPath();
      g.rect(0, 0, cam.w, cam.h);
      for (const hole of some) g.rect(...hole);
    };
    const meets = ([x, y, w, h], [X, Y, W, H]) => x < X + W && X < x + w && y < Y + H && Y < y + h;
    const odd = holes.filter((a, i) => holes.slice(0, i).some((b) => meets(a, b)));
    g.save();
    for (const hole of odd) {
      cut([hole]);
      g.clip('evenodd');
    }
    cut(holes.filter((hole) => !odd.includes(hole)));
    g.globalAlpha = alpha;
    g.fillStyle = theme.veil;
    g.fill('evenodd');
    g.restore();
    return alpha;
  }

  outline(n, color, width) {
    const { g, cam } = this;
    const boxes = n.type === 'sym' ? linesBox(n.file, n.l0, n.l1) : [boxOf(n)];
    for (const b of boxes) {
      const x = cam.sx(b.x);
      const y = cam.sy(b.y);
      const w = b.w * cam.k;
      const h = b.h * cam.k;
      const isLarge = w >= 6 && h >= 4;
      g.beginPath();
      if (isLarge) g.rect(x - 1, y - 1, w + 2, h + 2);
      else g.arc(x + w / 2, y + h / 2, 6, 0, Math.PI * 2); // too small to frame: circle the spot
      if (this.heat) this.casing(() => g.stroke(), width);
      g.strokeStyle = color;
      g.lineWidth = width;
      g.stroke();
      if (!isLarge) return;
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

/** Folders inside an area take turns between two shades, so each can be told from what it lies on. */
export function shade(n) {
  let d = 0;
  for (let p = n; p !== n.region; p = p.parent) d++;
  return d;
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

function isIn(node, set) {
  for (let n = node; n; n = outer(n)) if (set.has(n)) return true;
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

/** The point on r's border that faces the other box. */
function facing(r, other) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = other.x + other.w / 2 - cx;
  const dy = other.y + other.h / 2 - cy;
  const t = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity, 1);
  return { x: cx + dx * t, y: cy + dy * t };
}

/** The part of the view between the panels that a box takes, along the side where it takes less. */
function covered(r, { w, h, inset }) {
  const across = Math.min(r.x + r.w, w - inset.r) - Math.max(r.x, inset.l);
  const down = Math.min(r.y + r.h, h - inset.b) - Math.max(r.y, inset.t);
  return Math.max(0, Math.min(across / (w - inset.l - inset.r), down / (h - inset.t - inset.b)));
}

/** How far a box reaches across the view, along the side where it reaches further. */
function spanned(r, { w, h, inset }) {
  return Math.max(r.w / (w - inset.l - inset.r), r.h / (h - inset.t - inset.b));
}

/** How many links of a list to draw: when several tie for the last places, none of them stands out. */
function standouts(links, most) {
  if (links.length <= most) return most;
  let n = most;
  while (n > 0 && links[n - 1][2] === links[most][2]) n--;
  return n;
}

/**
 * The piece of a line from p to q that matters for drawing, or null when it misses the view. Canvas
 * loses its precision, and its patience with dashes, over millions of pixels.
 */
function nearView(p, q, cam) {
  const far = 3000;
  let t0 = 0;
  let t1 = 1;
  for (const [from, by, size] of [
    [p.x, q.x - p.x, cam.w],
    [p.y, q.y - p.y, cam.h],
  ]) {
    if (Math.max(from, from + by) < -60 || Math.min(from, from + by) > size + 60) return null;
    if (!by) continue;
    const [a, b] = [(-far - from) / by, (size + far - from) / by].sort((x, y) => x - y);
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
  }
  if (t0 >= t1) return null;
  const at = (t) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  return [at(t0), at(t1)];
}

/** Distance from a point to the curve of an arrow, in pixels. */
function distanceTo({ p, m, q }, x, y) {
  const slack = 70;
  if (x < Math.min(p.x, q.x) - slack || x > Math.max(p.x, q.x) + slack) return Infinity;
  if (y < Math.min(p.y, q.y) - slack || y > Math.max(p.y, q.y) + slack) return Infinity;
  let least = Infinity;
  let [ax, ay] = [p.x, p.y];
  for (let i = 1; i <= 20; i++) {
    const t = i / 20;
    const bx = (1 - t) ** 2 * p.x + 2 * t * (1 - t) * m.x + t * t * q.x;
    const by = (1 - t) ** 2 * p.y + 2 * t * (1 - t) * m.y + t * t * q.y;
    const l = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    const u = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l));
    least = Math.min(least, Math.hypot(ax + u * (bx - ax) - x, ay + u * (by - ay) - y));
    [ax, ay] = [bx, by];
  }
  return least;
}
