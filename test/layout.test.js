// What must hold for the picture to be right, whatever the repository looks like.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HUES, LINE } from '../viewer/layout.js';
import { arrange } from '../viewer/graph.js';
import { ROOT, fakeRepo, mapOf, modelOf, random, rounds, visit, withProject } from './helpers.js';

const maps = {
  'this repository': { map: mapOf(await modelOf(ROOT), { show: [true, true, true, true] }) },
  ...Object.fromEntries(
    await Promise.all(
      [1, 2, 3, 4].map(async (seed) => {
        const model = await withProject(fakeRepo({ seed, packages: 10 + seed * 12, biggest: seed * 25 }), (dir) => modelOf(dir));
        return [`made-up repository ${seed}`, { map: mapOf(model, { aspect: [0.55, 1, 1.4, 2][seed - 1] }) }];
      }),
    ),
  ),
};

for (const [name, { map }] of Object.entries(maps)) {
  const { root } = map;
  const eps = root.w * 1e-9;

  test(`${name}: boxes stay inside their folder and never overlap`, () => {
    visit(root, (n) => {
      if (n.type !== 'dir') return;
      n.kids.forEach((a, i) => {
        assert.ok(a.w > 0 && a.h > 0, `${a.path} has no size`);
        const inside =
          a.x >= n.x - eps && a.y >= n.y + n.head - eps && a.x + a.w <= n.x + n.w + eps && a.y + a.h <= n.y + n.h + eps;
        assert.ok(inside, `${a.path} sticks out of ${n.path}`);
        // Anything earlier in dependency order is above or to the left of anything later.
        for (const b of n.kids.slice(i + 1))
          assert.ok(a.x + a.w <= b.x + eps || a.y + a.h <= b.y + eps, `${a.path} is not before ${b.path}`);
      });
    });
  });

  test(`${name}: no box is a sliver`, () => {
    visit(root, (n) => {
      const ratio = Math.max(n.w / n.h, n.h / n.w);
      assert.ok(ratio < 5.5, `${n.path} is ${ratio.toFixed(1)} times longer than wide`);
    });
  });

  test(`${name}: every line of a file has its place inside the file`, () => {
    visit(root, (n) => {
      if (n.type !== 'file') return;
      const t = n.text;
      assert.ok(t.cols * t.per >= n.lines, `${n.path} loses lines`);
      assert.ok(t.x + t.cols * t.colW <= n.x + n.w + eps, `${n.path} is too wide`);
      assert.ok(t.y + t.per * t.em * LINE <= n.y + n.h + eps, `${n.path} is too tall`);
    });
  });

  test(`${name}: neighbouring areas have different colours`, () => {
    const { regions } = root;
    for (const r of regions) assert.ok(HUES.includes(r.hue), `${r.path} has hue ${r.hue}`);
    const kinds = new Set(regions.map((r) => r.hue)).size;
    assert.ok(kinds >= Math.min(regions.length, 5), `only ${kinds} colours for ${regions.length} areas`);
    let touching = 0;
    let same = 0;
    const gap = Math.sqrt(root.w * root.h) * 0.015;
    regions.forEach((a, i) => {
      for (const b of regions.slice(i + 1)) {
        const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (Math.min(w, h) < -gap || Math.max(w, h) <= 0) continue; // apart, or only a corner
        touching++;
        if (a.hue === b.hue) same++;
      }
    });
    assert.ok(same <= touching * 0.04, `${same} of ${touching} neighbours share a colour`);
  });
}

test('arrange: without cycles every user comes before what it uses', () => {
  const next = random(7);
  for (let round = 0; round < rounds(30); round++) {
    const kids = Array.from({ length: 4 + Math.floor(next() * 20) }, (_, i) => ({
      type: 'dir',
      path: `d${i}`,
      lines: Math.floor(next() * 500),
    }));
    const secret = [...kids].sort(() => next() - 0.5);
    const edges = new Map(kids.map((k) => [k, new Map()]));
    secret.forEach((a, i) =>
      secret.slice(i + 1).forEach((b) => next() < 0.25 && edges.get(a).set(b, 1 + Math.floor(next() * 9))),
    );
    const order = arrange(kids, edges);
    assert.deepEqual(new Set(order), new Set(kids));
    const rank = new Map(order.map((k, i) => [k, i]));
    for (const [a, m] of edges)
      for (const b of m.keys()) assert.ok(rank.get(a) < rank.get(b), `${a.path} > ${b.path} points back`);
  }
});

test('arrange: a cycle is broken at its lightest arrow', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((path) => ({ type: 'dir', path, lines: 1 }));
  assert.deepEqual(
    arrange(
      [a, b, c],
      new Map([
        [a, new Map([[b, 9]])],
        [b, new Map([[c, 9]])],
        [c, new Map([[a, 1]])],
      ]),
    ),
    [a, b, c],
  );
});

test('switching tests and docs on keeps the order and the colours of the code', async () => {
  const model = await modelOf(ROOT);
  const hues = new Map();
  const code = mapOf(model, { hues });
  const all = mapOf(model, { hues, show: [true, true, true, true] });
  const orderOf = (root) => {
    const out = [];
    visit(root, (n) => n.type === 'file' && n.cls === 0 && out.push(n.path));
    return out;
  };
  // Test files may bring folders of their own; the code keeps its order inside every folder.
  const folderOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const grouped = (list) =>
    Object.fromEntries([...new Set(list.map(folderOf))].sort().map((d) => [d, list.filter((p) => folderOf(p) === d)]));
  assert.deepEqual(grouped(orderOf(all.root)), grouped(orderOf(code.root)));
  const colour = new Map(code.root.regions.map((r) => [r.path, r.hue]));
  for (const r of all.root.regions) if (colour.has(r.path)) assert.equal(r.hue, colour.get(r.path), r.path);
});

test('a map laid out like an earlier one leaves things where they are, and is still a good map', async () => {
  const files = fakeRepo({ seed: 3, packages: 30, biggest: 40 });
  const first = mapOf(await withProject(files, (dir) => modelOf(dir)));
  const added = {
    ...files,
    'pkg/brand/new.go': 'package brand\n',
    [`${Object.keys(files)[5].replace(/[^/]+$/, '')}zz.go`]: 'package x\n',
  };
  delete added[Object.keys(files)[9]];
  const model = await withProject(added, (dir) => modelOf(dir));
  const moved = (options) => {
    const { root } = mapOf(model, options);
    const old = new Map();
    visit(first.root, (n) => old.set(n.path, n));
    let far = 0;
    visit(root, (n) => {
      const o = old.get(n.path);
      if (o && Math.hypot(n.x + n.w / 2 - o.x - o.w / 2, n.y + n.h / 2 - o.y - o.h / 2) > root.w * 0.1) far++;
      const ratio = Math.max(n.w / n.h, n.h / n.w);
      assert.ok(ratio < 5.5, `${n.path} is ${ratio.toFixed(1)} times longer than wide`);
      if (n.type === 'dir') assert.equal(new Set(n.kids).size, n.count === 0 ? 0 : n.kids.length);
    });
    return far;
  };
  assert.equal(moved({ like: first.root }), 0);
});
