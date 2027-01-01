// Draws the plane at any zoom. There is one set of coordinates; what changes with scale is how much
// of a box is worth drawing: name, then blocks, then line shapes, then the text itself.
import { GLYPH, cutAt, linesBox, widthOf } from './layout.js';
import { silhouette, tokenize, TOKENS } from './highlight.js';
import { Camera } from './camera.js';
import { crosses } from './arrows.js';
import { namesOf } from './graph.js';
import { isFunction, isTypeSymbol } from './symbols.js';
import { clip, clipInside, fitFileName, fitLine, fitName, hasHeader, headerSize, setFont } from './labels.js';
import { Marks, POINTED, isIn, isSameArrow, outer, smooth } from './marks.js';
import { CODE_FONT, THEMES } from './theme.js';

const TEXT_ON = 6.5; // line height in pixels at which text replaces line shapes
const NAMES_OFF = 9; // and at which it can be read well enough to do without the names on top
const FLASH_MS = 2600;
const TOP_NAME = 20; // largest name on the map
const EDGE = 8; // the rim of an open folder that still means the folder

const LEAST_LETTERS = 3; // of a name that is cut

export class View extends Marks {
  constructor(canvas) {
    super();
    this.canvas = canvas;
    this.g = canvas.getContext('2d', { alpha: false });
    this.cam = new Camera();
    this.root = null;
    this.selected = null; // stays until another click
    this.hover = null; // under the pointer
    this.anchor = null; // where one is zooming in with the wheel: what is there is what one is after
    this.settled = null; // where the pointer last came to rest: its arrows are drawn
    this.hint = null; // pointed at in the panel
    this.link = null; // reference under the pointer, while reading
    this.mark = null; // { file, line } of the last jump
    this.trail = null; // [{ node, how }] of a traced path
    this.tie = null; // { a, b } the arrow that was clicked
    this.ends = null; // [from, to] of a path that was looked for in vain
    this.over = null; // the arrow under the pointer
    this.arrowCount = 8; // how many arrows between areas are drawn at once, at any zoom
    this.named = new Set(); // what had its name on the map in the last frame
    this.told = new Set(); // and which of these names can be seen
    this.changes = null; // changed files, while they are shown
    this.heat = null; // colours by history instead of by area
    this.hatches = new Map(); // theme -> the pattern for what has no history
    this.relations = () => null; // set by the app
    this.framed = new Set(); // colours of the frames that were drawn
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
    this.hover = this.settled = this.hint = this.link = this.over = null; // things on the old map
    this.arrows = [];
    this.lines = [];
    this.tags = [];
    this.away = new Map();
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
      return n.type === 'file' ? theme.faded : theme.heatLand[turn ? 1 : 0];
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
    this.anchor = null;
    this.cam.fly(to);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) this.cam.land();
    this.redraw();
  }

  // ---- what is where ------------------------------------------------------------------------------
  /** The smallest thing under a pixel whose name is on the map, or what a tag there names. */
  pick(px, py) {
    const tag = this.tagAt(px, py);
    if (tag) return tag.node;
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
  placeIn([cx, cy, k], spot = null) {
    const { cam, root } = this;
    if (k <= cam.fit(root)[2] * 1.05) return root;
    const [px, py] = spot || cam.middle();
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
    this.labels = []; // queued while boxes are drawn, painted over them and over the arrows
    this.placed = []; // where labels ended up, for the checks in test/browser
    this.wanted = [];
    this.away = new Map();
    this.named = new Set();
    this.main = null; // the area that takes up most of the view
    this.reading = 0; // 1 once the view is mostly text to be read: arrows would only cross it out
    this.drawNode(this.root, 0, TOP_NAME);
    this.framed.clear();
    this.labels = this.tellApart(this.labels.filter((l) => this.measure(l)));
    this.told = new Set(this.labels.filter((l) => l.box.x < cam.w - cam.inset.r).map((l) => l.node)); // not under the panel

    const pair = this.trail || this.tie || this.ends;
    const focus = pair ? null : this.selected || this.settled;
    const rel = focus && this.relations(focus);
    const others = rel ? [...rel.out.map((x) => x[0]), ...rel.in.map((x) => x[0]), ...rel.subs, ...rel.bases] : [];
    const related = others.length > 0;
    // Once inside a selected folder, its inner structure matters and not its outside ties.
    const inside = related && focus.type !== 'sym' ? this.insideOf(focus) : 0;

    let keep = null;
    if (this.trail) keep = this.trail.map((s) => s.node);
    else if (this.tie) keep = [this.tie.a, this.tie.b];
    else if (this.ends) keep = this.ends;
    else if (this.selected && related) keep = [focus, ...others];
    else if (!this.selected && this.changes?.length && !this.heat) keep = this.changes;
    keep &&= new Set(keep);
    const veil = keep ? this.drawVeil(this.selected ? focus : null, keep) : 0;

    const clear = 1 - this.reading;
    if (related) {
      this.frameRelations(rel);
      this.wantRelations(focus, rel, (1 - inside) * clear);
    }
    if (this.selected) this.outline(this.selected, theme.pick, 2.5);
    if (this.hover && this.hover !== this.selected) this.outline(this.hover, theme.pick, 1.5);
    if (this.trail) {
      this.wantTrail();
      for (const { node } of this.trail) this.outline(node, theme.out, 2);
    }
    if (this.tie) {
      this.want(this.tie.a, this.tie.b, { color: theme.out, width: 3, alpha: 1 });
      for (const n of [this.tie.a, this.tie.b]) this.outline(n, theme.out, 2);
    }
    for (const n of this.ends || []) this.outline(n, theme.out, 2);
    // Nothing else crosses the map while it is about one thing.
    this.wantAllLinks(clear * (pair ? 0 : related ? inside : veil ? 0.4 : 1));
    if (this.over && !this.wanted.some((x) => isSameArrow(x, this.over)))
      this.want(this.over.a, this.over.b, { ...POINTED, alpha: 1 });
    const above = new Set(); // folders that hold something kept: they say where it is
    if (veil) for (const n of keep) for (let p = outer(n); p; p = outer(p)) above.add(p);
    if (veil) this.makeWay(above, keep);
    this.layArrows();
    if (this.trail) this.placeSteps();
    this.placeTags();
    if (related) this.dropNameless(focus);
    this.drawArrows();

    const isNear = (l) => !veil || above.has(l.node) || isIn(l.node, keep);
    for (const l of this.labels) if (!isNear(l)) this.drawLabel(l, 1 - veil * 0.9);
    for (const l of this.labels) if (isNear(l)) this.drawLabel(l, 1);
    this.drawTags();
    this.drawTurns(this.selected);
    if (this.trail) this.drawSteps();
    if (this.hint) this.outline(this.hint, theme.pick, 2.5);
    if (this.over) this.drawOver(this.over);
    if (this.link) this.underline(this.link);
    if (this.fresh) this.drawFresh();
  }
  /** How far one has gone into a box, from 0 to 1. A large one may fill the view while the whole map is in it: that is 0. */
  insideOf(n) {
    const { cam, root } = this;
    if (n === root) return 1;
    return smooth(0.55, 0.8, spanned(cam.rect(n), cam)) * smooth(1.02, 1.07, cam.k / cam.fit(root)[2]);
  }
  /** The arrows between areas; or, once inside a folder, those between what is in it. */
  wantAllLinks(strength) {
    const { cam } = this;
    const closer = smooth(1.05, 1.4, cam.k / cam.fit(this.root)[2]);
    const chain = [{ links: this.root.areaLinks, grown: 1 }];
    const [x, y] = cam.at(...cam.middle());
    for (let n = this.root; n?.kids && !(n === this.selected && spanned(cam.rect(n), cam) < 1.02);) {
      n = n.kids.find((k) => x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h);
      // Where things have nothing to do with each other, what is around them has more to tell.
      if (n?.region && (n.type === 'file' || n.links.length)) chain.push({ links: n.links || [], grown: this.insideOf(n) });
    }
    chain.forEach(({ links, grown }, i) => {
      // One set or the other: both at half their strength look like ghosts.
      const alpha = smooth(0.5, 0.62, grown * chain.slice(i + 1).reduce((left, next) => left * (1 - next.grown), 1));
      const limit = i ? standouts(links, this.arrowCount) : this.arrowCount;
      this.wantLinks(links, alpha * strength, { limit, passing: i ? 1 : 1 - closer, isSpread: !i });
    });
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
  }

  /** Is this the area that takes up most of the view? */
  weigh(n, r) {
    const { cam } = this;
    const across = Math.min(r.x + r.w, cam.w - cam.inset.r) - Math.max(r.x, cam.inset.l);
    const down = Math.min(r.y + r.h, cam.h - cam.inset.b) - Math.max(r.y, cam.inset.t);
    const size = Math.max(0, across) * Math.max(0, down);
    if (size > (this.main?.size || 0)) this.main = { n, size, share: spanned(r, cam) };
  }

  /** Queue a name, unless no useful part of it fits. */
  addLabel(l) {
    if (l.kind === 'centre') {
      const dir = l.node.type === 'dir';
      const max = Math.min(dir ? TOP_NAME : 12, l.size);
      l.fit = fitName(this.g, l.node.names, l.r.w, l.r.h, {
        weight: dir ? 700 : 500,
        min: dir ? 9.5 : 9,
        max,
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
    if (this.heat && lh > 5.5) this.layPaper(f, r, lh);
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
    g.globalAlpha = smooth(5.5, TEXT_ON, lh);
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
    f.blocks ||= blocksOf(f);
    for (const s of f.blocks) {
      const kind = blockKind(s);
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
    const { room } = f.text;
    const step = Math.max(1, Math.ceil(1.7 / lh)); // from far away, a sample of the lines will do
    const height = Math.max(0.8, lh * 0.48);
    const hue = this.hueOf(f);
    g.globalAlpha = smooth(0.32, 0.7, lh) * (this.heat ? 0.14 + 0.26 * smooth(2.5, 5, lh) : hue === null ? 0.4 : 0.55); // the colour is what counts then
    g.fillStyle = this.heat ? theme.ink : hue === null ? theme.mute : this.tint('bar', hue);
    this.eachLine(f, lh, step, (l, left, y) => {
      const a = ends[l * 2];
      const b = Math.min(ends[l * 2 + 1], room);
      if (b > a) g.fillRect(left + a * gw, y + lh * 0.28, (b - a) * gw, height);
    });
    g.globalAlpha = 1;
  }

  drawText(f, lh) {
    const { g, theme, cam } = this;
    const { colW, gw } = this.textFrame(f);
    const lines = tokenize(f);
    const inks = TOKENS.map((name) => theme.code[name]);
    const { room } = f.text;
    const gutter = f.text.gutter * gw;
    g.font = `${f.text.em * cam.k}px ${CODE_FONT}`;
    g.textRendering = 'optimizeSpeed'; // no ligatures: := has to stay two characters
    g.textBaseline = 'middle';
    this.eachLine(f, lh, 1, (l, left, y) => {
      const mid = y + lh / 2;
      if (this.mark?.file === f && this.mark.line === l) {
        g.fillStyle = theme.out;
        g.globalAlpha = 0.1;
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
        if (column + columns > room) {
          // Too long for its column. Say so, also when this token would start past the end.
          const from = Math.min(column, room - 1);
          g.fillText(`${column < room ? cutAt(text, room - column - 1) : ''}…`, left + from * gw, mid);
          break;
        }
        if (x + columns * gw > 0) g.fillText(text, x, mid);
      }
      if (lh < 9) return;
      g.fillStyle = theme.code.com;
      g.textAlign = 'right';
      g.fillText(String(l + 1), left - gw * 1.4, mid);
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
    if (width < 64) return;
    f.symNames ||= namesOf(f.syms.map((s) => s.name));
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
  /** Works out what to write for a name, and where: arrows keep clear of it. False if it cannot be seen. */
  measure(l) {
    if (l.kind === 'name') this.measureName(l);
    else if (l.kind === 'head') this.measureHeader(l);
    else this.measureCentre(l);
    const { box } = l;
    if (!box || box.x > this.cam.w || box.y > this.cam.h || box.x + box.w < 0 || box.y + box.h < 0) return false;
    this.placed.push({ node: l.node, kind: l.kind, ...box });
    return true;
  }
  /**
   * Two names in a folder that were cut to the same rest say nothing. They are cut in the middle then, and where that is
   * the same as well there is rather no name: a tip shows it whole. Nor does one say much of which two letters are left.
   */
  tellApart(labels) {
    const textOf = (l) => (l.kind === 'centre' ? l.fit.lines.join('') : l.kind === 'head' ? l.text : '');
    const isCut = (l) => Boolean(l.node.parent) && textOf(l) !== l.node.name && textOf(l).includes('…');
    const inFolders = Map.groupBy(labels.filter(isCut), (l) => l.node.parent);
    const gone = new Set();
    for (const all of inFolders.values()) {
      for (const twins of Map.groupBy(all, textOf).values()) if (twins.length > 1) for (const l of twins) this.cutInside(l);
      for (const twins of Map.groupBy(all, textOf).values())
        if (twins.length > 1 || textOf(twins[0]).replace(/[^\p{L}\p{N}]/gu, '').length < LEAST_LETTERS)
          for (const l of twins) gone.add(l);
    }
    if (!gone.size) return labels;
    for (const l of gone) this.named.delete(l.node);
    const nameless = new Set([...gone].map((l) => l.node));
    this.placed = this.placed.filter((x) => !nameless.has(x.node));
    return labels.filter((l) => !gone.has(l));
  }
  /** AsyncAdvancedBreakerSyntax as AsyncAdv…Syntax: how a name begins and ends. */
  cutInside(l) {
    const { node: n } = l;
    const isHead = l.kind === 'head';
    const size = isHead ? l.size : l.fit.size;
    setFont(this.g, n.type === 'dir' ? 700 : 500, size);
    const room = isHead ? l.r.x + l.r.w * 0.97 - l.box.x : (l.fit.turned ? l.r.h : l.r.w) * 0.92;
    const text = clipInside(this.g, n.names.findLast((s) => !s.includes('…')) || n.name, room);
    if (!text) return;
    if (isHead) Object.assign(l, { text, more: [], box: { ...l.box, w: this.g.measureText(text).width } });
    else {
      l.fit = { ...l.fit, lines: [text] };
      this.measureCentre(l);
    }
    Object.assign(
      this.placed.find((x) => x.node === n),
      l.box,
    );
  }
  measureName(l) {
    const { g } = this;
    const { node: s, x, y, room, size } = l;
    setFont(g, 500, size);
    l.text = fitLine(g, s.file.symNames.get(s.name), room);
    l.box = { x, y: y - size / 2, w: g.measureText(l.text).width, h: size };
  }
  measureHeader(l) {
    const { g, cam } = this;
    const { node: n, r, size: most } = l;
    const dir = n.type === 'dir';
    const size = headerSize(n, cam.k, Math.min(dir ? 22 : 15, most));
    const pad = r.w * (dir ? 0.012 : 0.02) + 2;
    const y = r.y + n.head * cam.k * 0.52;
    const x = Math.max(r.x + pad, Math.min(8, r.x + r.w - 60)); // stay in view while its box is
    const room = r.x + r.w - pad - x;
    setFont(g, dir ? 700 : 500, size);
    l.text = dir ? fitLine(g, n.names, room) : fitFileName(g, n, room);
    const w = g.measureText(l.text).width;
    Object.assign(l, { size, box: { x, y: y - size / 2, w, h: size }, more: [] });
    if (room - w < 90 || size < 10) return;
    setFont(g, 500, Math.max(10, size * 0.78));
    const add = (text, at) => l.more.push({ text, x: at, y: l.box.y, w: g.measureText(text).width, h: size });
    const count = this.countLines(n.lines);
    const cw = g.measureText(count).width;
    add(count, x + room - cw);
    const spare = room - w - cw - 34;
    if (n.doc && spare > 120) add(clip(g, n.doc, spare), x + w + 12);
  }
  measureCentre(l) {
    const { g } = this;
    const { r, fit } = l;
    setFont(g, l.node.type === 'dir' ? 700 : 500, fit.size);
    const width = Math.max(...fit.lines.map((s) => g.measureText(s).width));
    const height = fit.size * fit.lines.length;
    const [w, h] = fit.turned ? [height, width] : [width, height];
    Object.assign(l, { size: fit.size, box: { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h } });
  }

  /** The name of a folder goes to its corner where it would cover the very box in it that is pointed out. */
  makeWay(above, keep) {
    const { g, cam } = this;
    const boxes = [...keep].map((n) => cam.rect(n));
    const hides = (b) => boxes.some((r) => r.x < b.x + b.w && b.x < r.x + r.w && r.y < b.y + b.h && b.y < r.y + r.h);
    for (const l of this.labels) {
      if (l.kind !== 'centre' || !above.has(l.node) || !hides(l.box)) continue;
      const size = Math.min(l.size, 12);
      setFont(g, 700, size);
      const text = fitLine(g, l.node.names, l.r.w - 8);
      if (!text) continue;
      const box = { x: l.r.x + 4, y: l.r.y + 3, w: g.measureText(text).width, h: size };
      Object.assign(l, { kind: 'head', size, text, more: [], box, paper: null });
      Object.assign(
        this.placed.find((p) => p.node === l.node),
        box,
      );
    }
  }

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
  inkOf(hue) {
    return hue === null ? this.theme.ink : this.tint('name', hue);
  }

  drawName({ node: s, text, x, y, box, size, hue }) {
    const { g, theme } = this;
    setFont(g, 500, size);
    g.textAlign = 'left';
    g.fillStyle = this.heat ? this.paperOf(s.file) : hue === null ? theme.fadedLand : this.tint(blockKind(s), hue);
    g.fillRect(x - 3, y - size * 0.62, box.w + 6, size * 1.24);
    g.fillStyle = hue === null && !this.heat ? theme.mute : this.inkOf(hue);
    g.fillText(text, x, y);
  }

  drawHeader({ node: n, text, box, more, hue, size, paper }) {
    const { g, theme } = this;
    const y = box.y + size / 2;
    g.textAlign = 'left';
    setFont(g, n.type === 'dir' ? 700 : 500, size);
    g.fillStyle = this.inkOf(hue);
    this.halo(n, size);
    if (paper) g.strokeStyle = paper;
    g.strokeText(text, box.x, y);
    g.fillText(text, box.x, y);
    setFont(g, 500, Math.max(10, size * 0.78));
    g.fillStyle = this.heat ? theme.ink : hue === null ? theme.mute : this.tint('note', hue);
    for (const m of more) {
      if (this.lines.some((line) => crosses(line, m))) continue; // it tells less than the arrow
      g.strokeText(m.text, m.x, y);
      g.fillText(m.text, m.x, y);
    }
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
    return this.cam.lineHeight(n) > 6 && !hasHeader(n, this.cam.k) ? this.theme.heat[0] : this.paperOf(n);
  }

  drawCentre({ node: n, r, hue, fit }) {
    const { g, theme } = this;
    const { lines, size, turned } = fit;
    setFont(g, n.type === 'dir' ? 700 : 500, size);
    g.textAlign = 'center';
    this.halo(n, size);
    g.fillStyle = hue === null && !this.heat ? theme.mute : this.inkOf(hue);
    g.save();
    g.translate(r.x + r.w / 2, r.y + r.h / 2);
    if (turned) g.rotate(-Math.PI / 2);
    lines.forEach((s, i) => {
      const y = (i - (lines.length - 1) / 2) * size * 1.05;
      g.strokeText(s, 0, y);
      g.fillText(s, 0, y);
    });
    g.restore();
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

/** What gets a block in a file. Methods lie on their class, or a file with one class would be one plain slab. */
function blocksOf(f) {
  const types = new Set(f.syms.filter(isTypeSymbol).map((s) => s.id));
  const all = f.syms.filter((s) => blockKind(s) && s.l1 > s.l0);
  return [...all.filter((s) => s.up < 0), ...all.filter((s) => types.has(s.up) && isFunction(s))];
}

export function blockKind(s) {
  if (isFunction(s)) return 'func';
  if (isTypeSymbol(s)) return 'type';
  return null;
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
