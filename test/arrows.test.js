// Where arrows run: ends apart, around names, and steady while the map moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Router, crosses, distanceTo, piecesOf, pointOn } from '../viewer/arrows.js';
import { random, rounds } from './helpers.js';

const box = (x, y, w, h) => ({ x, y, w, h });
/** Arrows between named boxes: { a: box, b: box }, 'a>b'. */
function arrowsOf(boxes, ...pairs) {
  const nodes = Object.fromEntries(Object.keys(boxes).map((name) => [name, { name }]));
  return pairs.map((pair) => {
    const [a, b] = pair.split('>');
    return { a: nodes[a], b: nodes[b], from: boxes[a], to: boxes[b] };
  });
}
const lay = (arrows, names = []) => {
  new Router().lay(arrows, names);
  return arrows;
};
const apart = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const nearestOf = (points) => Math.min(...points.flatMap((p, i) => points.slice(0, i).map((q) => apart(p, q))));
/** Do two lines cross? Looked at more closely than the router does. */
function doCross(one, other) {
  const points = (line) => Array.from({ length: 101 }, (_, i) => pointOn(line, i / 100));
  const turn = (a, b, c) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  const [P, Q] = [points(one), points(other)];
  return P.some((a, i) => i && Q.some((c, j) => j && turn(P[i - 1], a, Q[j - 1]) !== turn(P[i - 1], a, c) && turn(Q[j - 1], c, P[i - 1]) !== turn(Q[j - 1], c, a))); // prettier-ignore
}

test('arrows that meet at one box end apart from each other, and do not cross on their way', () => {
  const boxes = { all: box(700, 200, 100, 200) };
  for (let i = 0; i < 6; i++) boxes[`b${i}`] = box(20, i * 100, 80, 60);
  const names = Object.keys(boxes).slice(1);
  for (const pairs of [names.map((n) => `${n}>all`), names.map((n) => `all>${n}`)]) {
    const arrows = lay(arrowsOf(boxes, ...pairs));
    assert.ok(nearestOf(arrows.map((x) => x.p)) >= 10 && nearestOf(arrows.map((x) => x.q)) >= 10);
    for (const [i, x] of arrows.entries())
      for (const y of arrows.slice(0, i)) assert.ok(!doCross(x, y), `${x.a.name}>${x.b.name} crosses ${y.a.name}>${y.b.name}`);
  }
});

test('between neighbours an arrow is long enough to be seen, and one each way can be told apart', () => {
  const boxes = { a: box(0, 0, 200, 200), b: box(206, 20, 200, 150), c: box(0, 206, 300, 100) };
  const arrows = lay(arrowsOf(boxes, 'a>b', 'b>a', 'a>c', 'c>a', 'b>c'));
  for (const { a, b, p, q } of arrows) assert.ok(apart(p, q) >= 38, `${a.name}>${b.name} is ${apart(p, q)} long`);
  assert.ok(nearestOf(arrows.flatMap(({ p, q }) => [p, q])) >= 10);
  assert.ok(arrows[0].p.x < arrows[0].q.x && arrows[1].p.x > arrows[1].q.x, 'the head is in the box it goes to');
});

test('an arrow goes around a name where it can', () => {
  const boxes = { a: box(0, 200, 100, 60), b: box(700, 200, 100, 60) };
  const name = { ...box(340, 215, 120, 30), size: 20 };
  const [free] = lay(arrowsOf(boxes, 'a>b'));
  const [x] = lay(arrowsOf(boxes, 'a>b'), [name]);
  assert.ok(crosses(piecesOf(free), name) || distanceTo(free, 400, 230) < 60, 'the name is in the way');
  assert.ok(!crosses(piecesOf(x), name));
  for (let t = 0; t <= 1; t += 0.01) {
    const { x: X, y: Y } = pointOn(x, t);
    assert.ok(X < name.x || X > name.x + name.w || Y < name.y || Y > name.y + name.h, `through the name at ${X}, ${Y}`);
  }
});

test('a box has no arrow to what is in it', () => {
  const [x] = lay(arrowsOf({ a: box(0, 0, 400, 400), b: box(100, 100, 50, 50) }, 'a>b'));
  assert.equal(x.p, undefined);
});

test('wherever boxes are, an arrow starts at one and ends at the other', () => {
  const next = random(11);
  const some = () => box(next() * 900, next() * 600, 8 + next() * 300, 8 + next() * 200);
  const isAt = (p, b) => p.x >= b.x - 0.01 && p.x <= b.x + b.w + 0.01 && p.y >= b.y - 0.01 && p.y <= b.y + b.h + 0.01;
  let laid = 0;
  for (let round = 0; round < rounds(60); round++) {
    const boxes = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`b${i}`, some()]));
    const names = Array.from({ length: 12 }, () => ({ ...box(next() * 900, next() * 600, 90, 14), size: 14 }));
    const arrows = arrowsOf(boxes, 'b0>b1', 'b1>b0', 'b2>b3', 'b2>b4', 'b2>b5', 'b6>b2', 'b7>b8');
    for (const { p, m, q, from, to } of lay(arrows, names)) {
      if (!p) continue;
      laid++;
      assert.ok([p, m, q].every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));
      assert.ok(isAt(p, from) && isAt(q, to), JSON.stringify({ round, p, q, from, to }));
    }
  }
  assert.ok(laid > 300, `${laid} arrows`);
});

test('while the map moves an arrow keeps its way; then it glides to a better one', () => {
  const router = new Router();
  const boxes = { a: box(0, 200, 100, 60), b: box(700, 200, 100, 60) };
  const name = { ...box(340, 215, 120, 30), size: 20 };
  const at = (dx, names, how) => {
    const moved = Object.fromEntries(Object.entries(boxes).map(([k, b]) => [k, { ...b, x: b.x + dx }]));
    const [arrow] = arrowsOf(moved, 'a>b');
    Object.assign(arrow, { a: boxes.a, b: boxes.b }); // the same nodes each time
    return [router.lay([arrow], names, how), arrow];
  };
  const [, first] = at(0, []);
  const [isDone, moving] = at(50, [{ ...name, x: name.x + 50 }], { isMoving: true });
  assert.ok(isDone);
  for (const key of ['p', 'm', 'q']) {
    assert.ok(Math.abs(moving[key].x - first[key].x - 50) < 0.01, 'it moves with its boxes');
    assert.ok(Math.abs(moving[key].y - first[key].y) < 0.01);
  }
  const seen = [];
  for (let i = 0; i < 100; i++) {
    const [arrived, arrow] = at(50, [{ ...name, x: name.x + 50 }], { pace: 0.3 });
    seen.push(arrow.m.y);
    if (arrived) break;
  }
  assert.ok(seen.length > 3 && seen.length < 60, `${seen.length} frames`);
  for (let i = 2; i < seen.length; i++)
    assert.ok(Math.abs(seen[i] - seen[i - 1]) <= Math.abs(seen[1] - seen[0]) + 1, 'without a jump');
});

test('as long as nothing changes, no way is looked for again', () => {
  const router = new Router();
  const arrows = arrowsOf({ a: box(0, 0, 100, 60), b: box(300, 200, 100, 60) }, 'a>b');
  let reads = 0;
  // Names are only looked at while looking for a way.
  const names = [Object.defineProperty(box(0, 0, 10, 10), 'size', { get: () => (reads++, 12) })];
  names[0].x = 180;
  names[0].y = 120;
  router.lay(arrows, names);
  const once = reads;
  const line = structuredClone(arrows[0].m);
  router.lay(arrows, names);
  assert.ok(once > 0 && reads === once);
  assert.deepEqual(arrows[0].m, line);
});
