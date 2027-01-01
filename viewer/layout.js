// Every node gets a fixed place in one plane. A folder is split among its children by an ordered
// treemap, so anything earlier in the dependency order ends up above or to the left. A file's text
// is set in newspaper columns inside its box; that text is what you read when zoomed in.
import { addTo, arrange, dirsIn, isProgram, linksOf } from './graph.js';

export const LINE = 1.5; // line pitch of the code font, in em
export const GLYPH = 0.6; // advance of one character, in em
const CLASS_SCALE = [1, 0.4, 0.22, 0.35, 0.22]; // area given to code, tests, generated, docs, other people's code
const THIN = 3.6; // a box this many times longer than wide is a sliver
const WORLD = 800;
const TAB = 4;

/**
 * `hues` remembers the colour of each area by path, so that it keeps it from one layout to the next.
 * `like` is an earlier map: its folders are divided the same way again, as far as that still works.
 */
export function layout(root, { aspect = 1.4, hues = new Map(), like = null, areas = null } = {}) {
  weigh(root);
  const r = Math.sqrt(Math.min(2, Math.max(0.55, aspect)));
  const old = new Map();
  if (like) for (const d of [like, ...dirsIn(like)]) old.set(d.path, d.cuts);
  place(root, 0, 0, WORLD * r, WORLD / r, old);
  paint(root, hues, areas);
  return root;
}

/** Area by amount of code, but less than proportional, so small folders that matter stay visible. */
function weigh(n) {
  if (n.type === 'file') {
    n.weight = Math.max(9, n.lines ** 0.78) * CLASS_SCALE[n.cls];
    n.mass = isProgram(n) ? n.weight : 0;
    return n.weight;
  }
  let sum = 0;
  n.mass = 0; // what of it is program, however much room it gets
  for (const k of n.kids) {
    sum += weigh(k);
    n.mass += k.mass;
  }
  let flat = 0;
  for (const k of n.kids) flat += k.weight ** 0.86;
  const floor = (0.13 * sum) / Math.max(1, n.kids.length);
  n.weight = 0;
  for (const k of n.kids) {
    k.weight = Math.max((k.weight ** 0.86 * sum) / flat, floor);
    n.weight += k.weight;
  }
  n.weight = n.weight * 1.06 + 6;
  return n.weight;
}

function place(n, x, y, w, h, old) {
  n.x = x;
  n.y = y;
  n.w = w;
  n.h = h;
  if (n.type === 'file') return setText(n);
  const m = Math.sqrt(w * h);
  const pad = m * 0.012;
  n.head = n.parent ? Math.min(m * 0.08, h * 0.16) : 0;
  if (!n.kids.length) return;
  n.kids = arrange(n.kids, n.order);
  n.links = linksOf(n.edges);
  const { boxes, cuts } = settle(n.kids, w - 2 * pad, h - n.head - pad, old.get(n.path));
  n.cuts = cuts;
  n.kids = leavesOf(cuts).map((item) => item.kid);
  for (const k of n.kids) {
    const b = boxes.get(k);
    const gx = Math.min(pad * 0.55, b.w * 0.12);
    const gy = Math.min(pad * 0.55, b.h * 0.12);
    place(k, x + pad + b.x + gx, y + n.head + b.y + gy, b.w - 2 * gx, b.h - 2 * gy, old);
  }
}

/**
 * Divide a rectangle among siblings. A small one caught between two giants comes out as a sliver,
 * which can be neither read nor clicked, so slivers get more room until they are boxes.
 */
function settle(kids, w, h, before = null) {
  const total = kids.reduce((t, k) => t + k.weight, 0);
  const attempt = (divide) => {
    const items = kids.map((kid) => ({ kid, weight: kid.weight }));
    let best = null;
    for (let round = 0; round < 14; round++) {
      const cuts = divide(items);
      const boxes = new Map();
      lay(cuts, 0, 0, w, h, boxes);
      const thin = new Map([...boxes].map(([k, b]) => [k, Math.max(b.w / b.h, b.h / b.w)]));
      const worst = Math.max(...thin.values());
      // Room given to slivers is taken from the size a box should have by its amount of code.
      const grown = Math.max(...[...boxes].map(([k, b]) => ((b.w * b.h) / (w * h) / k.weight) * total));
      const cost = Math.max(1, worst / THIN) ** 2 + 0.35 * Math.max(0, grown - 1.3);
      if (!best || cost < best.cost) best = { boxes, cuts, cost, worst };
      if (worst <= THIN) break;
      for (const it of items) {
        const t = thin.get(it.kid);
        if (t > THIN) it.weight *= Math.min(2, Math.sqrt(t / THIN) + 0.1);
      }
    }
    return best;
  };
  const again = before && attempt((items) => graft(before, items));
  return again && again.worst <= THIN * 1.3 ? again : attempt((items) => split(items, w, h));
}

/**
 * Ordered binary treemap. Each step cuts the list in two, across or down, and looks a few cuts
 * ahead for the arrangement whose boxes end up closest to square.
 */
function split(items, w, h) {
  if (items.length === 1) return items[0];
  const { cut, across, p } = plan(items, w, h, items.length <= 24 ? 3 : 2);
  const [w1, h1, w2, h2] = across ? [w * p, h, w * (1 - p), h] : [w, h * p, w, h * (1 - p)];
  return { across, a: split(items.slice(0, cut), w1, h1), b: split(items.slice(cut), w2, h2) };
}

function leavesOf(cuts) {
  return cuts.kid ? [cuts] : [...leavesOf(cuts.a), ...leavesOf(cuts.b)];
}
function weightOf(cuts) {
  return cuts.kid ? cuts.weight : weightOf(cuts.a) + weightOf(cuts.b);
}

/** Give every item of a cut-up list its box. A cut without a direction goes across the longer side. */
function lay(cuts, x, y, w, h, boxes) {
  if (cuts.kid) {
    boxes.set(cuts.kid, { x, y, w, h });
    return;
  }
  cuts.across ??= w > h;
  const a = weightOf(cuts.a);
  const p = a / (a + weightOf(cuts.b));
  if (cuts.across) {
    lay(cuts.a, x, y, w * p, h, boxes);
    lay(cuts.b, x + w * p, y, w * (1 - p), h, boxes);
  } else {
    lay(cuts.a, x, y, w, h * p, boxes);
    lay(cuts.b, x, y + h * p, w, h * (1 - p), boxes);
  }
}

/** The cuts of an earlier map with the items of this one: what is new shares the place of what comes before it. */
function graft(before, items) {
  const left = new Map(items.map((it) => [it.kid.path, it]));
  const take = (cuts) => {
    if (cuts.kid) {
      const it = left.get(cuts.kid.path);
      left.delete(cuts.kid.path);
      return it || null;
    }
    const [a, b] = [take(cuts.a), take(cuts.b)];
    return a && b ? { across: cuts.across, a, b } : a || b;
  };
  let tree = take(before);
  const put = (cuts, next, it, after) => {
    if (cuts === next) return { across: null, a: after ? cuts : it, b: after ? it : cuts };
    if (cuts.kid) return cuts;
    return { across: cuts.across, a: put(cuts.a, next, it, after), b: put(cuts.b, next, it, after) };
  };
  items.forEach((it, i) => {
    if (!left.has(it.kid.path)) return;
    if (!tree) tree = it;
    else if (i) tree = put(tree, items[i - 1], it, true);
    else tree = put(tree, leavesOf(tree)[0], it, false);
  });
  return tree;
}

function plan(items, w, h, look) {
  const n = items.length;
  let total = 0;
  for (const i of items) total += i.weight;
  const cuts = [];
  for (const across of [true, false]) {
    const side = across ? w : h;
    const other = across ? h : w;
    let sum = 0;
    for (let i = 1; i < n; i++) {
      sum += items[i - 1].weight;
      const p = sum / total;
      const cost = shape(side * p, other, i) * i + shape(side * (1 - p), other, n - i) * (n - i) + Math.abs(p - 0.5) * 0.5;
      cuts.push({ cut: i, across, p, cost });
    }
  }
  cuts.sort((a, b) => a.cost - b.cost);
  if (look <= 0 || n === 2) return cuts[0];
  let best = null;
  for (const c of cuts.slice(0, 4)) {
    const a = items.slice(0, c.cut);
    const b = items.slice(c.cut);
    const cost = c.across
      ? costOf(a, w * c.p, h, look) + costOf(b, w * (1 - c.p), h, look)
      : costOf(a, w, h * c.p, look) + costOf(b, w, h * (1 - c.p), look);
    if (!best || cost < best.cost) best = { ...c, cost };
  }
  return best;
}

function costOf(items, w, h, look) {
  return items.length === 1 ? shape(w, h, 1) : plan(items, w, h, look - 1).cost;
}

// Up to about 1.6:1 is free. A strip holding n items can still be cut n ways, so only charge for
// what cutting cannot fix.
function shape(a, b, n) {
  const r = Math.max(a / b, b / a) / Math.sqrt(n) / 1.6;
  return r <= 1 ? 1 : r * r;
}

/** Pick the number of columns that lets the text be as large as the box allows. */
function setText(f) {
  const m = Math.sqrt(f.w * f.h);
  f.head = Math.min(m * 0.125, f.h * 0.2);
  const pad = m * 0.02;
  const w = f.w - 2 * pad;
  const h = f.h - f.head - pad;
  if (!f.wide) {
    const widths = Int32Array.from(lineWidths(f.src)).sort();
    f.wide = Math.min(110, Math.max(34, widths[Math.floor(widths.length * 0.985)] + 1));
  }
  const gutter = String(f.lines).length + 2;
  const colW = (gutter + f.wide + 2) * GLYPH;
  let best = { em: 0, cols: 1, per: f.lines };
  for (let cols = 1; cols <= f.lines; cols++) {
    const per = Math.ceil(f.lines / cols);
    const byWidth = w / (cols * colW);
    const em = Math.min(byWidth, h / (per * LINE));
    if (em > best.em) best = { em, cols, per };
    if (byWidth < best.em) break;
  }
  const em = Math.min(best.em, 0.055 * m); // a file of three lines need not shout
  // Spread the columns when the text does not need the whole width.
  const spread = Math.min(1.5, w / (best.cols * colW * em));
  // How many letters of a line there is room for: more than most lines have where the columns are spread.
  const room = Math.max(f.wide, Math.floor((colW * spread) / GLYPH) - gutter - 3);
  f.text = { x: f.x + pad, y: f.y + f.head, em, per: best.per, cols: best.cols, colW: colW * em * spread, gutter, room };
}

function lineWidths(s) {
  const out = [];
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 10) {
      out.push(w);
      w = 0;
    } else w += charWidth(c, w);
  }
  out.push(w);
  return out;
}

/** Columns taken by one UTF-16 unit that starts at column `at`. */
export function charWidth(c, at) {
  if (c === 9) return TAB - (at % TAB);
  return c >= 0x1100 && isWide(c) ? 2 : 1;
}

function isWide(c) {
  return (
    c <= 0x115f ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe6f) ||
    (c >= 0xff00 && c <= 0xff60)
  );
}

export function widthOf(s, at = 0) {
  let w = 0;
  for (let i = 0; i < s.length; i++) w += charWidth(s.charCodeAt(i), at + w);
  return w;
}

/** As much of a string as fits in a number of columns. Never half a character. */
export function cutAt(s, columns) {
  let w = 0;
  let i = 0;
  for (const c of s) {
    w += widthOf(c, w);
    if (w > columns) break;
    i += c.length;
  }
  return s.slice(0, i);
}

/** Tabs as the blanks they stand for, in text that starts at column `at`. */
export function expandTabs(s, at = 0) {
  let w = at;
  return s.replace(/[^\t]+|\t/g, (part) => {
    const width = widthOf(part, w);
    w += width;
    return part === '\t' ? ' '.repeat(width) : part;
  });
}

/** Where a run of lines sits on the plane: one box per column it touches. */
export function linesBox(f, l0, l1) {
  const t = f.text;
  const lh = t.em * LINE;
  const out = [];
  for (let c = Math.floor(l0 / t.per); c <= Math.floor(l1 / t.per); c++) {
    const a = Math.max(l0, c * t.per);
    const b = Math.min(l1, (c + 1) * t.per - 1);
    out.push({ x: t.x + c * t.colW, y: t.y + (a - c * t.per) * lh, w: t.colW - 2 * GLYPH * t.em, h: (b - a + 1) * lh });
  }
  return out;
}

export function boxOf(n) {
  return n.type === 'sym' ? linesBox(n.file, n.l0, n.l1)[0] : n;
}

// ---- regions ------------------------------------------------------------------------------------
// Colour works as on a political map: it tells neighbours apart, nothing more. A region is the
// folder (or file) that owns a colour; everything inside inherits it.
export const HUES = [28, 78, 128, 178, 232, 282, 338];

/** `areas` are the paths of those of a larger map that this is a part of. */
function paint(root, hues, areas) {
  const regions = [];
  const divide = (n) => {
    // One that folders of another map share a box with may have a longer name here: then it is inside of an area.
    const isAbove = areas && [...areas].some((path) => path.startsWith(`${n.path}/`));
    if (n.type === 'dir' && (areas ? n === root || (!areas.has(n.path) && isAbove) : isGround(n, root))) {
      n.region = null;
      n.kids.forEach(divide);
      return;
    }
    regions.push(n);
    own(n, n);
  };
  divide(root);
  regions.sort((a, b) => (hues.has(b.path) ? 1 : 0) - (hues.has(a.path) ? 1 : 0) || b.weight - a.weight);
  const reach = Math.sqrt(root.w * root.h) * 0.025;
  regions.forEach((r, i) => {
    if (!hues.has(r.path)) hues.set(r.path, freeHue(r, regions.slice(0, i), reach));
    r.hue = hues.get(r.path);
  });
  root.regions = regions;

  const edges = new Map();
  for (const [a, b, n] of root.fileEdges || [])
    if (a.region && b.region && a.region !== b.region) addTo(edges, a.region, b.region, n);
  root.areaLinks = linksOf(edges);
}

/** The colour least used around an area, starting from one that depends only on its path. */
function freeHue(r, others, reach) {
  const used = HUES.map(() => 0);
  for (const o of others) if (touches(r, o, reach)) used[HUES.indexOf(o.hue)]++;
  let hash = 0;
  for (const c of r.path) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  const pick = HUES.map((hue, k) => ({ hue, used: used[k], turn: (k + hash) % HUES.length }));
  pick.sort((a, b) => a.used - b.used || a.turn - b.turn);
  return pick[0].hue;
}

/** Folders that only hold other areas stay uncoloured, as the ground the areas lie on. */
function isGround(n, root) {
  if (n === root) return true;
  const share = root.mass ? n.mass / root.mass : n.weight / root.weight;
  const dirs = n.kids.filter((k) => k.type === 'dir' && (k.mass || !root.mass)).length;
  return (dirs >= 3 && share > 0.16) || (n.kids.length > 1 && share > 0.6);
}

function own(n, region) {
  n.region = region;
  if (n.type === 'dir') for (const k of n.kids) own(k, region);
}

function touches(a, b, gap) {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}
