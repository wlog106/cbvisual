// What lies on top of the boxes: arrows, frames, the veil over what does not matter now, and tags for what an arrow
// joins and has no name on the map. The boxes themselves are in render.js, which builds on this.
import { Router, crosses, distanceTo, piecesOf } from './arrows.js';
import { fileOf, within } from './graph.js';
import { setFont } from './labels.js';
import { boxOf, linesBox } from './layout.js';
import { spreadOut } from './relations.js';

const MAX_FRAMES = 30; // around what a selected box is tied to; where there are more they tell nothing
const MAX_FAN = 8; // arrows to it, and as many away from it
const MAX_GLANCE = 5; // the same while the pointer only passes over it
const MAX_NARROW = 4; // and on a phone, however it is held
const MAX_NAMELESS = 4; // arrows to boxes that need a tag to be told apart: more of these are a knot
const MAX_AWAY = 6; // arrows to something out of view
const [TAG_SIZE, TAG_HEIGHT] = [11, 17];
const CROWDED = 420; // the most that a tag may cover of other things, in square pixels
const REST_MS = 120; // once the map has stood still for so long, arrows look for better ways
const EASE_MS = 60; // and go there at this pace
export const POINTED = { width: 3, kind: 'pointed out' }; // an arrow named in the panel that is not on the map otherwise

export function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export class Marks {
  constructor() {
    this.router = new Router();
    this.wanted = []; // arrows asked for in this frame, the most important first
    this.arrows = []; // and those that can be seen, with their lines
    this.lines = []; // which are these, in straight pieces
    this.tags = [];
    this.turns = []; // where a function goes on in the next column
    this.away = new Map(); // what is tied to the selected box but out of view -> where its tag lies
    this.stood = ''; // where the map was in the last frame
    this.time = 0; // and when that was
    this.rest = 0;
  }

  // ---- which arrows ---------------------------------------------------------------------------------------
  /** Asks for an arrow between two nodes, if both can be seen. */
  want(a, b, look) {
    if (look.alpha <= 0.02) return;
    const [from, to] = [a, b].map((n) => this.away.get(n) || this.partInView(n));
    if (!from || !to) return;
    if (!look.kind && this.wanted.some((x) => x.a === a && x.b === b && !x.kind)) return;
    this.wanted.push({ a, b, from, to, home: this.homeOf(a, b), ...look });
  }
  /** The smallest box that holds both: an arrow has no business outside of it. */
  homeOf(a, b) {
    if (this.away.has(a) || this.away.has(b)) return null;
    let n = a;
    while (n && !within(b, n)) n = outer(n);
    return n && this.cam.rect(n);
  }
  /** What can be seen of a box between the panels, in pixels, or null. */
  partInView(n) {
    const { cam } = this;
    const { x, y, w, h } = cam.rect(n);
    const [left, top] = [Math.max(x, cam.inset.l), Math.max(y, cam.inset.t)];
    const [wide, high] = [Math.min(x + w, cam.w - cam.inset.r) - left, Math.min(y + h, cam.h - cam.inset.b) - top];
    return wide > 0 && high > 0 ? { x: left, y: top, w: wide, h: high } : null;
  }

  /**
   * The heaviest arrows of a list, among those that join two things in view: one that comes from
   * somewhere else, or goes there, only crosses out what is being looked at. `passing` is how much
   * is left of an arrow that crosses the main area without having anything to do with it.
   */
  wantLinks(list, alpha, { limit, passing = 1 }) {
    if (alpha < 0.02 || !list.length) return;
    const { theme, main } = this;
    const most = Math.log2(1 + list[0][2]);
    const aside = main ? 1 - smooth(0.35, 0.6, main.share) * (1 - passing) : 1;
    const strengths = new Map();
    for (const link of list) {
      const [a, b] = link;
      const seen = Math.min(this.inView(a), this.inView(b));
      const strength = alpha * smooth(0.1, 0.5, seen) * (a === main?.n || b === main?.n ? 1 : aside);
      if (strength >= 0.02) strengths.set(link, strength);
    }
    for (const link of spreadOut([...strengths.keys()], limit)) {
      const [a, b, weight, lesser] = link;
      const strength = strengths.get(link);
      const share = (Math.log2(1 + weight) / most) ** 2;
      const slim = Math.min(1, Math.max(0.7, this.cam.w / 900)); // on a phone everything is smaller
      this.want(a, b, {
        color: theme.link,
        width: (1 + 2.2 * share) * slim,
        alpha: strength * (0.45 + 0.4 * share),
        dashed: lesser,
      });
    }
  }
  /** What of all that the key explains is on the map now: 'use', 'lesser', 'out', 'in', 'kin out', and 'out frame'. */
  marksDrawn() {
    const { theme } = this;
    const nameOf = (color) => (color === theme.out ? 'out' : color === theme.in ? 'in' : 'use');
    const marks = new Set([...this.framed].map((color) => `${nameOf(color)} frame`));
    for (const { color, dashed } of this.arrows) {
      const name = nameOf(color);
      marks.add(!dashed ? name : name === 'use' ? 'lesser' : `kin ${name}`);
    }
    return marks;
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

  /** Arrows from a node to what it uses, and to it from what uses it. */
  wantRelations(focus, rel, strength) {
    const { theme } = this;
    if (strength <= 0.02) return;
    // No more than find a place around it.
    const { w, h } = this.partInView(focus) || { w: 0, h: 0 };
    const most = Math.min(this.cam.w, this.cam.h) < 500 ? MAX_NARROW : focus === this.selected ? MAX_FAN : MAX_GLANCE;
    const fan = Math.min(Math.max(2, Math.round(Math.sqrt(w * h) / 15)), most);
    const all = [];
    const add = (list, color, isOut, kind = '') => {
      const by = new Map();
      for (const [n, count] of list) {
        const end = this.standIn(n, focus);
        if (end) by.set(end, (by.get(end) || 0) + count);
      }
      for (const [n, count] of [...by].sort((x, y) => y[1] - x[1]).slice(0, fan))
        // Who extends a thing uses it as well: one arrow says so.
        if (!all.some((x) => x.n === n && x.isOut === isOut)) all.push({ n, count, color, isOut, kind });
    };
    // Implementing or extending is a tie of its own kind: dashed.
    const kin = (list) => list.map((n) => [n, 1]);
    add(kin(rel.subs), theme.in, false, 'kin');
    add(kin(rel.bases), theme.out, true, 'kin');
    add(rel.in, theme.in, false);
    add(rel.out, theme.out, true);
    const heaviest = Math.log2(1 + Math.max(1, ...all.map((x) => x.count)));
    const shareOf = ({ kind, count }) => (kind ? 0.4 : Math.log2(1 + count) / heaviest);
    all.sort((p, q) => shareOf(q) - shareOf(p));
    const nameless = [...new Set(all.map((x) => x.n))].filter((n) => !this.told.has(n) && this.partInView(n));
    const untold = new Set(nameless.slice(MAX_NAMELESS)); // their frames are there all the same
    this.putAside(
      focus,
      all.map((x) => x.n),
    );
    for (const x of all) {
      if (untold.has(x.n)) continue;
      const share = shareOf(x);
      const look = { color: x.color, width: 1.4 + 2 * share, alpha: (0.55 + 0.4 * share) * strength, dashed: Boolean(x.kind), kind: x.kind }; // prettier-ignore
      if (x.isOut) this.want(focus, x.n, look);
      else this.want(x.n, focus, look);
    }
  }
  /** What a node is tied to may be out of view. Then a tag at the edge says where it lies. */
  putAside(focus, others) {
    const { cam, g } = this;
    const mine = this.partInView(focus);
    if (!mine) return;
    const [x0, y0] = [mine.x + mine.w / 2, mine.y + mine.h / 2];
    const [left, top] = [cam.inset.l + 6, cam.inset.t + 6];
    const [right, bottom] = [cam.w - cam.inset.r - 6, cam.h - cam.inset.b - 6];
    setFont(g, 600, TAG_SIZE);
    for (const n of new Set(others)) {
      if (this.away.size >= MAX_AWAY) return;
      if (this.partInView(n)) continue;
      const r = cam.rect(n);
      const [dx, dy] = [r.x + r.w / 2 - x0, r.y + r.h / 2 - y0];
      // Where the way there leaves the view.
      const until = (d, low, high, from) => (d ? ((d > 0 ? high : low) - from) / d : Infinity);
      const [tx, ty] = [until(dx, left, right, x0), until(dy, top, bottom, y0)];
      const t = Math.min(tx, ty);
      const text = tx < ty ? (dx > 0 ? `${n.name} →` : `← ${n.name}`) : `${n.name} ${dy > 0 ? '↓' : '↑'}`;
      const [w, h] = [g.measureText(text).width + 10, TAG_HEIGHT];
      const spot = { x: x0 + dx * t - (dx > 0 ? w : 0), y: y0 + dy * t - (dy > 0 ? h : 0), w, h };
      const clamp = () => {
        spot.x = Math.max(left, Math.min(right - w, spot.x));
        spot.y = Math.max(top, Math.min(bottom - h, spot.y));
      };
      clamp();
      const isTaken = () =>
        [...this.away.values()].some((o) => o.x < spot.x + w + 6 && spot.x < o.x + o.w + 6 && Math.abs(o.y - spot.y) < h + 4);
      for (let i = 1; isTaken() && i < 12; i++) {
        spot.y += (i % 2 ? 1 : -1) * i * (h + 5);
        clamp();
      }
      if (!isTaken()) this.away.set(n, { node: n, text, ...spot, x: Math.round(spot.x), y: Math.round(spot.y) });
    }
  }
  /**
   * Where an arrow to a node ends: at the nearest box around it whose name can be read, or else at the node itself.
   * Never at one that isOver what the arrow comes from.
   */
  standIn(n, focus) {
    for (let p = n; p && !within(focus, p) && p !== this.root; p = p.type === 'sym' ? p.file : p.parent)
      if (this.told.has(p)) return p;
    return n;
  }

  // ---- drawing them -----------------------------------------------------------------------------------------
  /** Has the map moved since the last frame? If so there will be another frame once it stands still. */
  isMoving() {
    const { cam } = this;
    const at = [cam.x, cam.y, cam.k, cam.w, cam.h].join();
    const isSame = !this.stood || at === this.stood;
    this.stood = at;
    clearTimeout(this.rest);
    if (!isSame) this.rest = setTimeout(() => this.redraw(), REST_MS);
    return !isSame;
  }
  /** Finds a way for every arrow that is wanted, clear of the names where it can. */
  layArrows() {
    const now = performance.now();
    const past = Math.min(32, now - this.time);
    this.time = now;
    const pace = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 1 - Math.exp(-past / EASE_MS);
    const names = this.labels.map((l) => ({ ...l.box, size: l.size }));
    const { cam } = this;
    const frame = { x: 4, y: 4, w: cam.w - cam.inset.r - 8, h: cam.h - 8 };
    const isDone = this.router.lay(this.wanted, names, { isMoving: this.isMoving(), pace, frame });
    if (!isDone) this.redraw();
    this.arrows = this.wanted.filter((x) => x.p && x.alpha > 0.12);
    this.lines = this.arrows.map(piecesOf);
  }
  /** All of them, the lightest first. */
  drawArrows() {
    for (const x of this.wanted.toReversed()) if (x.p) this.drawArrow(x, x);
  }
  /** A line with a dot where it starts and a head where it ends. */
  drawArrow({ p, m, q }, { color, width, alpha = 1, dashed = false }) {
    const { g } = this;
    const e = Math.hypot(q.x - m.x, q.y - m.y) || 1;
    const [ux, uy] = [(q.x - m.x) / e, (q.y - m.y) / e];
    const s = Math.min(5 + width * 2, Math.hypot(q.x - p.x, q.y - p.y) * 0.6);
    g.globalAlpha = alpha;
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
    g.arc(p.x, p.y, width / 2 + 1.6, 0, Math.PI * 2);
    g.moveTo(q.x, q.y);
    g.lineTo(q.x - ux * s - uy * s * 0.45, q.y - uy * s + ux * s * 0.45);
    g.lineTo(q.x - ux * s + uy * s * 0.45, q.y - uy * s - ux * s * 0.45);
    g.fill();
    g.globalAlpha = 1;
  }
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
  /** The arrow within `grip` pixels of a point, or null. A name that lies over it is what is meant. */
  arrowAt(px, py, grip) {
    if (this.tagAt(px, py) || this.placed.some((box) => isOver(box, px, py))) return null;
    let best = null;
    let least = grip;
    for (const arrow of this.arrows) {
      const d = distanceTo(arrow, px, py);
      if (d < least) [best, least] = [arrow, d];
    }
    return best;
  }
  /** Where an arrow points. */
  headOf(arrow) {
    const line = this.lines[this.arrows.findIndex((x) => isSameArrow(x, arrow))];
    return line ? [line.xs.at(-1), line.ys.at(-1)] : null;
  }
  /** One of the arrows on the map, pointed out with the two boxes it joins. */
  drawOver(over) {
    const { theme } = this;
    this.outline(over.a, theme.pick, 2);
    this.outline(over.b, theme.pick, 2);
    const arrow = this.arrows.find((x) => isSameArrow(x, over));
    if (arrow) this.drawArrow(arrow, { color: theme.pick, width: 3, dashed: arrow.dashed });
  }

  // ---- tags -------------------------------------------------------------------------------------------------
  tagAt(px, py) {
    return this.tags.find((tag) => isOver(tag, px, py));
  }
  /** An arrow to a box without a name tells nothing, so such a box gets a tag, where there is room beside it. */
  placeTags() {
    const { g, cam } = this;
    this.tags = [];
    const { l: left, r: right, t: top, b: foot } = cam.inset;
    const badges = this.trail ? this.badges : [];
    const busy = [...this.labels.map((x) => x.box), ...this.away.values(), ...badges];
    const isFree = (x, y, w, h) => x >= left + 4 && y >= top && x + w <= cam.w - right && y + h <= cam.h - foot;
    const ends = new Set(this.arrows.flatMap(({ a, b }) => [a, b]));
    const areas = this.root.regions.map((n) => ({ n, ...cam.rect(n) }));
    const heads = this.arrows.map(({ q }) => q);
    // Steps that share a badge are too close to each other for names.
    const merged = new Set(badges.flatMap(({ steps }) => (steps.length > 1 ? steps.map((i) => this.trail[i - 1].node) : [])));
    setFont(g, 600, TAG_SIZE);
    for (const n of ends) {
      if (this.away.has(n)) this.tags.push(this.away.get(n));
      if (this.away.has(n) || this.told.has(n) || merged.has(n)) continue;
      const r = this.partInView(n);
      const [w, h] = [g.measureText(n.name).width + 10, TAG_HEIGHT];
      const [cx, cy] = [r.x + (r.w - w) / 2, r.y + (r.h - h) / 2];
      // In the box itself nobody can take it for the name of another.
      const isRoomy = w <= r.w && h <= r.h;
      const spots = [
        ...(isRoomy ? [[cx, cy], [cx, r.y + 1], [cx, r.y + r.h - h - 1]] : []), // prettier-ignore
        [cx, r.y + r.h + 3],
        [cx, r.y - h - 3],
        [r.x + r.w + 4, cy],
        [r.x - w - 4, cy],
        [r.x, r.y + r.h + 3],
        [r.x + r.w - w, r.y + r.h + 3],
        [r.x, r.y - h - 3],
        [r.x + r.w - w, r.y - h - 3],
      ];
      const priceAt = ([x, y], i) => {
        const shared = (o) =>
          Math.max(0, Math.min(x + w, o.x + o.w) - Math.max(x, o.x)) * Math.max(0, Math.min(y + h, o.y + o.h) - Math.max(y, o.y));
        const crossed = this.lines.filter((line) => crosses(line, { x, y, w, h })).length;
        // On another area it would be taken for the name of that, or of something in it.
        const isAstray = areas.some((o) => isOver(o, x + w / 2, y + h / 2) && !within(fileOf(n), o.n) && !within(o.n, n));
        const hidden = heads.filter((q) => isOver({ x, y, w, h }, q.x, q.y)).length;
        const bad = (isFree(x, y, w, h) ? 0 : 2000) + (isAstray ? 2000 : 0) + hidden * 400;
        // A number of a path has to be read, and says as much as the name.
        if (badges.some((o) => shared(o) > 0)) return Infinity;
        return busy.reduce((sum, o) => sum + shared(o), 0) + crossed * 150 + i + bad;
      };
      const [[x, y], price] = spots.map((spot, i) => [spot, priceAt(spot, i)]).sort((p, q) => p[1] - q[1])[0];
      if (price > CROWDED) continue;
      const tag = { node: n, text: n.name, x: Math.round(x), y: Math.round(y), w, h };
      busy.push(tag);
      this.tags.push(tag);
    }
  }
  /** Where not even a tag has a place, the frame around it has to do: an arrow to nowhere tells nothing. */
  dropNameless(focus) {
    const named = new Set([focus, ...this.tags.map((tag) => tag.node), ...this.told]);
    const isNamed = ({ a, b }) => named.has(a) && named.has(b);
    if (this.arrows.every(isNamed)) return;
    this.wanted = this.wanted.filter(isNamed);
    this.arrows = this.arrows.filter(isNamed);
    this.lines = this.arrows.map(piecesOf);
  }
  drawTags() {
    const { g } = this;
    setFont(g, 600, TAG_SIZE);
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    for (const tag of this.tags) this.drawTag(tag);
  }
  drawTag(tag) {
    const { g, theme } = this;
    const { text, x, y, w, h } = tag;
    g.fillStyle = theme.tag.paper;
    g.strokeStyle = theme.tag.edge;
    g.lineWidth = 1;
    g.beginPath();
    g.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, 4);
    g.fill();
    g.stroke();
    g.fillStyle = theme.tag.ink;
    g.fillText(text, x + 5, y + h / 2 + 0.5);
  }

  /**
   * What is selected may go on in the next column of its file. There it says at the foot of the one and at the top of the
   * other which line to read on at, and a click on that goes there.
   */
  drawTurns(n) {
    this.turns = [];
    if (n?.type !== 'sym' || !this.readable(n.file)) return;
    const { g, cam, words } = this;
    const boxes = linesBox(n.file, n.l0, n.l1);
    const high = TAG_SIZE + 8;
    setFont(g, 600, TAG_SIZE);
    const put = (box, isFoot, line) => {
      const text = isFoot ? words.goesOn(line + 1) : words.cameFrom(line + 1);
      const w = g.measureText(text).width + 10;
      const x = Math.min(cam.sx(box.x + box.w), cam.w - cam.inset.r - 8) - w - 4;
      const y = isFoot ? cam.sy(box.y + box.h) - high - 3 : cam.sy(box.y) + 3;
      const isSeen = x >= Math.max(0, cam.sx(box.x)) && y >= cam.inset.t && y + high <= cam.h - 4;
      if (isSeen) this.turns.push({ node: n, line, isFoot, box, text, x, y, w, h: high });
    };
    for (let i = 0, next = n.l0; i + 1 < boxes.length; i++) {
      next = (Math.floor(next / n.file.text.per) + 1) * n.file.text.per;
      put(boxes[i], true, next);
      put(boxes[i + 1], false, next - 1);
    }
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    for (const turn of this.turns) this.drawTag(turn);
  }
  /** To where the text goes on: from its first line there, or back to the last one before. */
  takeTurn({ node: n, line, isFoot }) {
    const [box] = linesBox(n.file, line, isFoot ? n.l1 : line);
    this.fly(this.cam.fit(box, this.cam.k));
  }
  /** Where the column in the middle of the view goes on, or where it came from, if that end can be seen. */
  turnFrom(isFoot) {
    if (!this.turns.length) return null;
    const [x] = this.cam.middle();
    const { node: n } = this.turns[0];
    const away = (b) => Math.abs(this.cam.sx(b.x + b.w / 2) - x);
    const here = linesBox(n.file, n.l0, n.l1).reduce((a, b) => (away(b) < away(a) ? b : a));
    return this.turns.find((t) => t.isFoot === isFoot && Math.abs(t.box.x - here.x) < here.w / 2) || null;
  }
  turnAt(px, py) {
    return this.turns.find((turn) => isOver(turn, px, py)) || null;
  }

  // ---- frames ----------------------------------------------------------------------------------------------
  /** Frames around all that a node uses and is used by, unless that is half the map. */
  frameRelations(rel) {
    const { g, theme, cam } = this;
    if ([...rel.out, ...rel.in].filter(([n]) => this.partInView(n)).length + rel.subs.length + rel.bases.length > MAX_FRAMES)
      return;
    const most = Math.max(1, ...rel.out.map((r) => r[1]), ...rel.in.map((r) => r[1]));
    const users = new Set(rel.in.map((r) => r[0]));
    const frame = (list, color, isOut) => {
      for (const [n, count] of list) {
        g.globalAlpha = count ? 0.45 + (0.55 * Math.log2(1 + count)) / Math.log2(1 + most) : 0.9;
        // Used and a user at once: one ring around the other.
        this.framed.add(color);
        this.ring(cam.rect(n), color, isOut && users.has(n) ? 3.5 : 0);
      }
    };
    frame(rel.in, theme.in, false);
    frame(rel.out, theme.out, true);
    const kin = (list) => list.map((n) => [n, 0]);
    frame(kin(rel.subs), theme.in, false);
    frame(kin(rel.bases), theme.out, false);
    g.globalAlpha = 1;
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

  // ---- a path ----------------------------------------------------------------------------------------------
  /** A traced path: its steps joined by arrows. */
  wantTrail() {
    const { theme } = this;
    this.trail.forEach(({ node, how }, i) => {
      const look = { color: theme.out, width: 3, alpha: 1 - this.reading, dashed: how === 'implemented', kind: `step ${i}` };
      if (i) this.want(this.trail[i - 1].node, node, look);
    });
  }
  /** The steps of a path, numbered as in the panel. */
  placeSteps() {
    const { g, cam } = this;
    const all = [];
    this.trail.forEach(({ node }, i) => {
      const r = this.partInView(node);
      if (!r) return;
      // At a corner, where no name is. Steps in one place share a badge.
      const [x, y] = [Math.max(r.x, 14), Math.max(r.y, cam.inset.t + 2)];
      const same = all.find((b) => Math.abs(b.x - x) < 26 && Math.abs(b.y - y) < 24);
      if (same) same.steps.push(i + 1);
      else all.push({ x, y, steps: [i + 1] });
    });
    setFont(g, 700, 13);
    this.badges = all.map(({ x, y, steps }) => {
      const isRun = steps.length > 1 && steps.at(-1) - steps[0] === steps.length - 1;
      const text = isRun ? `${steps[0]}–${steps.at(-1)}` : steps.join(', ');
      const w = Math.max(22, g.measureText(text).width + 12);
      return { x: x - 11, y: y - 11, w, h: 22, text, steps };
    });
  }
  /** They lie over the names. */
  drawSteps() {
    const { g, theme } = this;
    setFont(g, 700, 13);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const { x, y, w, h, text } of this.badges) {
      g.fillStyle = theme.out;
      g.beginPath();
      g.roundRect(x, y, w, h, h / 2);
      g.fill();
      g.fillStyle = theme.onOut;
      g.fillText(text, x + w / 2, y + h / 2 + 0.5);
    }
  }

  // ---- the veil --------------------------------------------------------------------------------------------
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
    if (this.heat) return alpha; // a colour with a veil on it would be that of another age
    const holes = [];
    for (const n of keep) {
      if (nestedIn(n, keep)) continue;
      const boxes = n.type === 'sym' ? linesBox(n.file, n.l0, n.l1) : [n];
      for (const b of boxes) {
        // Both sides are rounded, and not the width: then neighbours do not overlap.
        const [x, y] = [Math.round(cam.sx(b.x)), Math.round(cam.sy(b.y))];
        const [right, bottom] = [Math.round(cam.sx(b.x + b.w)), Math.round(cam.sy(b.y + b.h))];
        if (x < cam.w && y < cam.h && right > 0 && bottom > 0) holes.push([x, y, right - x, bottom - y]);
      }
    }
    // Where two holes overlap, the area would be filled again. Cut those one after the other.
    const cut = (some) => {
      g.beginPath();
      g.rect(0, 0, cam.w, cam.h);
      for (const hole of some) g.rect(...hole);
    };
    const odd = overlapping(holes);
    g.save();
    for (const hole of odd) {
      cut([hole]);
      g.clip('evenodd');
    }
    cut(holes.filter((hole) => !odd.has(hole)));
    g.globalAlpha = alpha;
    g.fillStyle = theme.veil;
    g.fill('evenodd');
    g.restore();
    return alpha;
  }
}

/** Those of a list of boxes that overlap one before them, from left to right. */
function overlapping(boxes) {
  const odd = new Set();
  let open = [];
  for (const box of boxes.sort((p, q) => p[0] - q[0])) {
    const [x, y, , h] = box;
    open = open.filter(([X, , W]) => X + W > x);
    if (open.some(([, Y, , H]) => y < Y + H && Y < y + h)) odd.add(box);
    else open.push(box);
  }
  return odd;
}

/** The panel knows arrows by their ends only. */
export function isSameArrow(arrow, { a, b, kind }) {
  return arrow.a === a && arrow.b === b && (arrow.kind === kind || arrow.kind === POINTED.kind);
}
const isOver = ({ x, y, w, h }, px, py) => px >= x && px <= x + w && py >= y && py <= y + h;

/** Is a node one of a set, or in one of them? */
export function isIn(node, set) {
  for (let n = node; n; n = outer(n)) if (set.has(n)) return true;
  return false;
}
function nestedIn(node, set) {
  for (let n = outer(node); n; n = outer(n)) if (set.has(n)) return true;
  return false;
}
/** What a node is directly in. */
export function outer(n) {
  if (n.type !== 'sym') return n.parent;
  if (n.up < 0) return n.file;
  const { syms } = n.file;
  const near = syms[n.up - syms[0].id]; // they are numbered in this order
  return near?.id === n.up ? near : syms.find((s) => s.id === n.up);
}
