// Where arrows run. Every end gets a place of its own on the side of its box that faces the other box, and the line
// bends the way that crosses the fewest names. All in pixels of the view; nothing is drawn here.

const APART = 14; // ends keep this far from each other, and from the corners of their box
const CLOSEST = 10; // and never come closer than this if there is any other place
const SHORTEST = 40; // between neighbours an arrow reaches into both, to be at least this long
const BENDS = [1, -1, 0.5, -0.5, 1.6, -1.6, 2.2, -2.2, 3, -3]; // 1 is what looks best
const PIECES = 12; // straight pieces that a line is taken for when looking at what it crosses
const CLOSER_LOOK = 14; // ways, out of all the rough ones, whose ends are then moved along their sides
const QUICK_LOOK = 4; // the same where there are many arrows, for it takes time

/** A side of a box: along which axis it faces outwards, and which way. */
const LEFT = { axis: 'x', size: 'w', along: 'y', length: 'h', way: -1 };
const RIGHT = { ...LEFT, way: 1 };
const TOP = { axis: 'y', size: 'h', along: 'x', length: 'w', way: -1 };
const BOTTOM = { ...TOP, way: 1 };

/** Remembers the way of every arrow as shares of its two boxes, so that it keeps it while the map moves. */
export class Router {
  constructor() {
    this.ways = new Map(); // of the last frame
    this.seen = ''; // what they were chosen for
    this.ids = new WeakMap();
    this.count = 0;
  }
  keyOf({ a, b, kind = '' }) {
    const id = (n) => {
      if (!this.ids.has(n)) this.ids.set(n, ++this.count);
      return this.ids.get(n);
    };
    return `${id(a)}>${id(b)}${kind}`;
  }

  /**
   * Gives each arrow { a, b, from, to } its line { p, m, q }: `from` and `to` are the boxes of a and b, and the first
   * arrows of the list get the best ways, inside of `frame` if they can. While `isMoving`, those that have one keep it.
   * `pace` is how much of the distance between an old way and a new one they go now: 1 is all of it. Returns false as
   * long as some have not arrived.
   */
  lay(arrows, names, { isMoving = false, pace = 1, frame = null } = {}) {
    const ways = new Map();
    const taken = { ends: [], lines: [], names, frame, look: arrows.length > 16 ? QUICK_LOOK : CLOSER_LOOK };
    const keys = arrows.map((arrow) => this.keyOf(arrow));
    const seen = isMoving
      ? ''
      : [
          keys,
          ...arrows
            .flatMap(({ from, to }) => [from, to])
            .concat(names)
            .map(roughly),
        ].join();
    const isSame = !isMoving && seen === this.seen;
    let isDone = true;
    if (!isSame) spread(arrows);
    for (const [i, arrow] of arrows.entries()) {
      const was = this.ways.get(keys[i]);
      const goal = was && (isMoving || isSame) ? was.goal : wayFor(arrow, taken, was?.goal);
      if (!goal) continue;
      const now = was ? closerTo(goal, was.now, pace) : goal;
      if (now !== goal) isDone = false;
      ways.set(keys[i], { goal, now });
      const line = lineOf(goal, arrow.from, arrow.to);
      if (!isSame) {
        taken.ends.push(line.p, line.q);
        taken.lines.push(Object.assign(piecesOf(line), { a: arrow.a, b: arrow.b }));
      }
      Object.assign(arrow, now === goal ? line : lineOf(now, arrow.from, arrow.to));
    }
    this.ways = ways;
    this.seen = seen;
    return isDone;
  }
}
const roughly = ({ x, y, w, h }) => `${Math.round(x)} ${Math.round(y)} ${Math.round(w)} ${Math.round(h)}`;

/** Arrows that meet at one side of a box end there in the order in which they come from, or they would cross. */
function spread(arrows) {
  const sides = new Map(); // box and side -> the ends there
  for (const arrow of arrows) {
    const [first] = sidesFor(arrow.from, arrow.to);
    arrow.places = [null, null];
    if (!first) continue;
    const add = (n, box, side, other, i) => {
      if (!sides.has(n)) sides.set(n, new Map());
      if (!sides.get(n).has(side)) sides.get(n).set(side, []);
      sides
        .get(n)
        .get(side)
        .push({ arrow, i, side, box, ...aimed(box, side, other) });
    };
    add(arrow.a, arrow.from, first[0], arrow.to, 0);
    add(arrow.b, arrow.to, first[1], arrow.from, 1);
  }
  for (const ends of [...sides.values()].flatMap((m) => [...m.values()])) {
    const [{ box, side }] = ends;
    const [low, high] = roomOn(box, side);
    const gap = Math.min(APART, (high - low) / Math.max(1, ends.length - 1));
    ends.sort((x, y) => x.slope - y.slope);
    for (const [i, e] of ends.entries()) if (i) e.at = Math.max(e.at, ends[i - 1].at + gap);
    const over = Math.max(0, ends.at(-1).at - high);
    for (const e of ends) e.at = Math.max(low, e.at - over);
    for (let i = ends.length - 2; i >= 0; i--) ends[i].at = Math.min(ends[i].at, ends[i + 1].at - gap);
    for (const { arrow, i, at } of ends) arrow.places[i] = { side, at };
  }
}
/** The part of a side where arrows may end. */
function roomOn(box, side) {
  const margin = Math.min(APART, box[side.length] * 0.25);
  return [margin, box[side.length] - margin];
}
/** Where on a side an arrow would end that goes from middle to middle, and how steep it is. */
function aimed(box, side, other) {
  const [dx, dy] = [other.x + other.w / 2 - box.x - box.w / 2, other.y + other.h / 2 - box.y - box.h / 2];
  const [out, along] = side.axis === 'x' ? [dx, dy] : [dy, dx];
  const slope = along / (Math.abs(out) || 1);
  const [low, high] = roomOn(box, side);
  return { slope, at: Math.max(low, Math.min(high, (box[side.length] + slope * box[side.size]) / 2)) };
}

/** The best way for one arrow, given what is there already. null when one box lies in the other. */
function wayFor(arrow, taken, was) {
  const { from, to, places } = arrow;
  const near = nearby(arrow, taken);
  const rough = [];
  for (const [out, into, price] of sidesFor(from, to)) {
    const [p, q] = [placeOn(from, out, to, places[0]), placeOn(to, into, from, places[1])];
    for (const bend of BENDS) rough.push({ out, into, p, q, bend, cost: price + priceOfBend(bend) });
    rough.push({ out, into, p, q, bend: 0, cost: price + (p === q ? 0.1 : 0.25) });
    // Side by side: straight across, at the same height. Over boxes in between a bent line is told apart from theirs.
    const [low, high] = sharedBy(from, to, out.along, out.length);
    const isFar =
      Math.max(to[out.axis] - from[out.axis] - from[out.size], from[out.axis] - to[out.axis] - to[out.size]) > SHORTEST;
    if (out.axis === into.axis && high - low > 6)
      for (const share of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const at = low + (high - low) * share;
        const ends = { p: (at - from[out.along]) / from[out.length], q: (at - to[out.along]) / to[out.length] };
        const cost = price + Math.abs(share - 0.5) * 0.4;
        rough.push({ out, into, ...ends, bend: 0, cost: cost + (isFar ? 0.3 : 0) });
        if (isFar) for (const bend of BENDS) rough.push({ out, into, ...ends, bend, cost: cost + priceOfBend(bend) });
      }
  }
  // What is there stays, unless something else is clearly better.
  if (was) rough.push({ ...was, cost: priceOfBend(was.bend) - 0.3 });
  const best = cheapest(rough, near, from, to, taken.look);
  if (!best.length) return null;
  if (best[0].all < 0.5) return best[0]; // it cannot get much better
  const fine = best.flatMap(({ out, into, p, q, bend, cost }) => {
    const [one, other] = [stepsOn(from, out, p, near.ends), stepsOn(to, into, q, near.ends)];
    return one.flatMap(([P, i]) => other.map(([Q, j]) => ({ out, into, p: P, q: Q, bend, cost: cost + (i + j) * 0.06 })));
  });
  return cheapest([...best, ...fine], near, from, to, 1)[0];
}
const priceOfBend = (bend) => 0.12 * Math.abs(bend) + (bend < 0 ? 0.08 : 0);
/** The best few of a list of ways, the best first, each with `all` that is wrong with it. */
function cheapest(ways, near, from, to, count) {
  const best = [];
  for (const way of ways.sort((x, y) => x.cost - y.cost)) {
    const least = best.length < count ? Infinity : best.at(-1).all;
    if (way.cost >= least) break; // it only gets worse from here
    way.all = way.cost + priceOf(lineOf(way, from, to), way, near, least - way.cost);
    if (way.all >= least) continue;
    best.push(way);
    best.sort((x, y) => x.all - y.all);
    best.length = Math.min(best.length, count);
  }
  return best;
}

/** Which sides an arrow may leave and enter by, with what that costs. */
function sidesFor(a, b) {
  const [gx, gy] = [Math.max(b.x - a.x - a.w, a.x - b.x - b.w), Math.max(b.y - a.y - a.h, a.y - b.y - b.h)];
  if (gx < 0 && gy < 0) return [];
  const across = b.x + b.w / 2 > a.x + a.w / 2 ? [RIGHT, LEFT] : [LEFT, RIGHT];
  const down = b.y + b.h / 2 > a.y + a.h / 2 ? [BOTTOM, TOP] : [TOP, BOTTOM];
  const [first, second] = gx >= gy ? [across, down] : [down, across];
  if (Math.min(gx, gy) < 0) return [[...first, 0]];
  return [[...first, 0], [...second, 0.3], [first[0], second[1], 0.2], [second[0], first[1], 0.2]]; // prettier-ignore
}

/** The place for an end on a side, as a share of it. */
function placeOn(box, side, other, place) {
  return (place?.side === side ? place.at : aimed(box, side, other).at) / box[side.length];
}
/** The nearest places to it that are free, itself first, each with how many steps away it is. */
function stepsOn(box, side, share, ends) {
  const [low, high] = roomOn(box, side);
  const at = share * box[side.length];
  const edge = box[side.axis] + (side.way > 0 ? box[side.size] : 0);
  const near = ends.filter((e) => Math.abs(e[side.axis] - edge) < 2 * SHORTEST).map((e) => e[side.along] - box[side.along]);
  const isFree = (x) => near.every((e) => Math.abs(e - x) >= CLOSEST);
  const steps = Array.from({ length: 13 }, (_, i) => (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (APART / 2));
  const free = steps.map((by) => [at + by, Math.abs(by) / APART]).filter(([x]) => x >= low && x <= high && isFree(x));
  return [[at, 0], ...free.filter(([, far]) => far)].slice(0, 7).map(([x, far]) => [x / box[side.length], far]);
}
/** What two boxes have in common along an axis. */
const sharedBy = (a, b, along, length) => [Math.max(a[along], b[along]), Math.min(a[along] + a[length], b[along] + b[length])];

/** The line of a way between two boxes: from p to q, bent towards m. */
function lineOf({ out, into, p, q, bend }, a, b) {
  const spot = (box, side, share) => ({
    [side.axis]: box[side.axis] + (side.way > 0 ? box[side.size] : 0),
    [side.along]: box[side.along] + box[side.length] * share,
  });
  const [P, Q] = [spot(a, out, p), spot(b, into, q)];
  if (out.axis === into.axis) {
    const missing = (SHORTEST - Math.abs(Q[out.axis] - P[out.axis])) / 2;
    if (missing > 0) {
      P[out.axis] -= out.way * Math.min(missing, a[out.size] * 0.6);
      Q[into.axis] -= into.way * Math.min(missing, b[into.size] * 0.6);
    }
  }
  const [dx, dy] = [Q.x - P.x, Q.y - P.y];
  const length = Math.hypot(dx, dy) || 1;
  const by = (Math.min(length * 0.14, 60) * bend) / length;
  return { p: P, m: { x: (P.x + Q.x) / 2 - dy * by, y: (P.y + Q.y) / 2 + dx * by }, q: Q };
}

/** On the way from one way to another, or that other itself once it is as good as reached. */
function closerTo(goal, was, pace) {
  if (was === goal || pace >= 1 || was.out !== goal.out || was.into !== goal.into) return goal;
  const mix = (key) => was[key] + (goal[key] - was[key]) * pace;
  const now = { out: goal.out, into: goal.into, p: mix('p'), q: mix('q'), bend: mix('bend') };
  const left = Math.abs(goal.p - now.p) + Math.abs(goal.q - now.q) + Math.abs(goal.bend - now.bend);
  return left < 0.01 ? goal : now;
}

export function pointOn({ p, m, q }, t) {
  const [a, b, c] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
  return { x: a * p.x + b * m.x + c * q.x, y: a * p.y + b * m.y + c * q.y };
}
/** A line as straight pieces, with the box around it. */
export function piecesOf(line) {
  const xs = new Float64Array(PIECES + 1);
  const ys = new Float64Array(PIECES + 1);
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i <= PIECES; i++) {
    const { x, y } = pointOn(line, i / PIECES);
    xs[i] = x;
    ys[i] = y;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { xs, ys, left, right, top, bottom };
}

/** What of all that is there an arrow could meet at all. */
function nearby({ a, b, from, to, home }, { ends, lines, names, frame }) {
  const slack = 100;
  const [left, top] = [Math.min(from.x, to.x) - slack, Math.min(from.y, to.y) - slack];
  const right = Math.max(from.x + from.w, to.x + to.w) + slack;
  const bottom = Math.max(from.y + from.h, to.y + to.h) + slack;
  const isIn = (l, t, r, d) => l < right && r > left && t < bottom && d > top;
  return {
    frame,
    home,
    ends: ends.filter((e) => isIn(e.x, e.y, e.x, e.y)),
    // Two that start or end at the same box could always do without crossing each other.
    lines: lines
      .filter((l) => isIn(l.left, l.top, l.right, l.bottom))
      .map((line) => ({ line, price: line.a === a || line.b === b ? 0.7 : 0.35 })),
    names: names.filter((n) => isIn(n.x, n.y, n.x + n.w, n.y + n.h)),
  };
}

/** What is wrong with a line. Stops counting once it is more than `most`. */
function priceOf(line, { out, into }, { ends, lines, names, frame, home }, most) {
  const { p, m, q } = line;
  let price = 0;
  // It should leave its box, and not run along it or back through it.
  const leaves = (at, side) => ((m[side.axis] - at[side.axis]) * side.way) / (Math.hypot(m.x - at.x, m.y - at.y) || 1);
  for (const share of [leaves(p, out), leaves(q, into)]) if (share < 0.35) price += (0.35 - share) * 2;
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  if (length < 30) price += (30 - length) / 10;
  for (const e of ends)
    for (const mine of [p, q]) {
      const d = Math.hypot(e.x - mine.x, e.y - mine.y);
      if (d < APART - 1) price += 2.5 * (1 - d / APART) + (d < CLOSEST ? 3 : 0);
    }
  if (price > most) return price;
  const pieces = piecesOf(line);
  for (const box of [frame, home]) {
    if (!box) continue;
    const over = Math.max(box.x - pieces.left, pieces.right - box.x - box.w, box.y - pieces.top, pieces.bottom - box.y - box.h);
    if (over > 0) price += 0.3 + over / 40;
  }
  for (const n of names) {
    if (crosses(pieces, n)) price += 0.4 + n.size / 25;
    if (price > most) return price;
  }
  for (const { line: other, price: cross } of lines) {
    if (pieces.left > other.right + APART || pieces.right < other.left - APART) continue;
    if (pieces.top > other.bottom + APART || pieces.bottom < other.top - APART) continue;
    if (meet(pieces, other)) price += cross;
    if (price > most) return price;
    price += 0.06 * beside(pieces, other);
    if (price > most) return price;
  }
  return price;
}
/** How many points of a line are so close to another that the two look like one. */
function beside({ xs, ys }, other) {
  let count = 0;
  for (let i = 2; i < PIECES - 1; i++)
    for (let j = 0; j <= PIECES; j++) {
      const [dx, dy] = [other.xs[j] - xs[i], other.ys[j] - ys[i]];
      if (dx * dx + dy * dy < APART * APART) {
        count++;
        break;
      }
    }
  return count;
}

/** Does a line go through a name? Close by is as bad. */
export function crosses(pieces, { x, y, w, h }, rim = 2) {
  const [left, top, right, bottom] = [x - rim, y - rim, x + w + rim, y + h + rim];
  if (pieces.right < left || pieces.left > right || pieces.bottom < top || pieces.top > bottom) return false;
  const { xs, ys } = pieces;
  for (let i = 1; i < xs.length; i++) {
    const [ax, ay, bx, by] = [xs[i - 1], ys[i - 1], xs[i], ys[i]];
    if (Math.max(ax, bx) < left || Math.min(ax, bx) > right || Math.max(ay, by) < top || Math.min(ay, by) > bottom) continue;
    // All corners on one side of it: it passes by.
    const side = (X, Y) => Math.sign((bx - ax) * (Y - ay) - (by - ay) * (X - ax));
    const all = side(left, top) + side(right, top) + side(left, bottom) + side(right, bottom);
    if (Math.abs(all) < 4) return true;
  }
  return false;
}
function meet({ xs, ys }, other) {
  const turn = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  for (let i = 1; i < xs.length; i++) {
    const [ax, ay, bx, by] = [xs[i - 1], ys[i - 1], xs[i], ys[i]];
    if (Math.max(ax, bx) < other.left || Math.min(ax, bx) > other.right) continue;
    if (Math.max(ay, by) < other.top || Math.min(ay, by) > other.bottom) continue;
    for (let j = 1; j < other.xs.length; j++) {
      const [cx, cy, dx, dy] = [other.xs[j - 1], other.ys[j - 1], other.xs[j], other.ys[j]];
      if (turn(ax, ay, bx, by, cx, cy) * turn(ax, ay, bx, by, dx, dy) >= 0) continue;
      if (turn(cx, cy, dx, dy, ax, ay) * turn(cx, cy, dx, dy, bx, by) < 0) return true;
    }
  }
  return false;
}

/** Distance from a point to a line, in pixels. */
export function distanceTo(line, x, y) {
  const { p, q } = line;
  const slack = 100;
  if (x < Math.min(p.x, q.x) - slack || x > Math.max(p.x, q.x) + slack) return Infinity;
  if (y < Math.min(p.y, q.y) - slack || y > Math.max(p.y, q.y) + slack) return Infinity;
  let least = Infinity;
  let a = p;
  for (let i = 1; i <= 20; i++) {
    const b = pointOn(line, i / 20);
    const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
    const u = Math.min(1, Math.max(0, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / l));
    least = Math.min(least, Math.hypot(a.x + u * (b.x - a.x) - x, a.y + u * (b.y - a.y) - y));
    a = b;
  }
  return least;
}
