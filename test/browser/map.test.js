// What is painted on the map, checked through the list of labels the renderer keeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { maps } from './helpers.js';

const open = maps(['own', 'big']);

/** Labels that cover each other, stick out of their box, or name the same thing twice. */
const faults = (page) =>
  page.evaluate(() => {
    const { placed, cam } = cbv.view;
    const out = [];
    const title = (l) => `${l.kind} ${l.node.path || l.node.name}`;
    const names = new Set();
    for (const l of placed) {
      if (names.has(l.node)) out.push(`twice: ${title(l)}`);
      names.add(l.node);
      if (l.kind === 'name') continue;
      const r = cam.rect(l.node);
      if (l.x < r.x - 1 || l.y < r.y - 1 || l.x + l.w > r.x + r.w + 1 || l.y + l.h > r.y + r.h + 1)
        out.push(`outside its box: ${title(l)}`);
    }
    placed.forEach((a, i) => {
      for (const b of placed.slice(i + 1)) {
        const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (w > 1 && h > 1.5) out.push(`${title(a)} over ${title(b)}`);
      }
    });
    return { labels: placed.length, faults: [...new Set(out)] };
  });

test('no two names in a folder are cut to the same rest, and none to nothing', () =>
  open({ repo: 'own' }, async (page) => {
    // Many files with long names that begin and end alike, in a small folder.
    const cut = () =>
      page.evaluate(() => {
        const textOf = (l) => (l.kind === 'centre' ? l.fit.lines.join('') : l.text);
        const seen = new Map();
        const bad = [];
        for (const l of cbv.view.labels) {
          const text = textOf(l);
          if (l.kind === 'name' || !text.includes('…')) continue;
          if (text.replaceAll('…', '').length < 2) bad.push(`${l.node.name}: ${text}`);
          const key = `${l.node.parent?.path} ${text}`;
          if (seen.has(key)) bad.push(`${l.node.name} and ${seen.get(key)}: ${text}`);
          seen.set(key, l.node.name);
        }
        return { bad, count: seen.size };
      });
    await page.evaluate(() => {
      const words = ['Before', 'After', 'Around', 'Within'];
      cbv.graph.files.forEach((f, i) => {
        if (f.path.startsWith('src/lang/')) f.names = [`${words[i % 4]}TheVeryLongNameThatAllOfThemShare${i}.js`];
        if (f.path.startsWith('src/lang/')) [f.name] = f.names;
      });
    });
    let count = 0;
    for (const width of [1440, 1100, 900])
      for (const k of [1, 0.6, 1.5]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate((by) => {
          cbv.select(null);
          cbv.view.cam.set(cbv.view.cam.fit(cbv.root));
          cbv.zoom(by);
        }, k);
        await page.settle();
        for (const name of [null, 'src/lang/walk.js', 'viewer/dom.js']) {
          await page.evaluate((n) => cbv.select(n && cbv.graph.files.find((f) => f.path === n)), name);
          await page.settle();
          const seen = await cut();
          assert.deepEqual(seen.bad, [], `${width}, ${k}, ${name}`);
          count += seen.count;
        }
      }
    assert.ok(count > 10, `only ${count} names were cut`);
  }));

for (const repo of ['own', 'big']) {
  test(`${repo}: labels never collide, from the whole map down to one function`, () =>
    open({ repo }, async (page) => {
      const stops = await page.evaluate(() => {
        const dirs = [];
        const walk = (d) => {
          for (const k of d.kids) {
            if (k.type !== 'dir') continue;
            dirs.push(k.path);
            walk(k);
          }
        };
        walk(cbv.root);
        return dirs.filter((_, i) => i % Math.ceil(dirs.length / 12) === 0);
      });
      const seen = { labels: 0 };
      const look = async (where) => {
        await page.settle();
        const r = await faults(page);
        seen.labels += r.labels;
        assert.deepEqual(r.faults, [], where);
      };
      await look('whole map');
      for (const path of stops) {
        await page.evaluate((p) => cbv.go(cbv.findFolder(p)), path);
        await look(path);
        // and at the odd scales between two resting places
        for (const factor of [1.37, 1.37, 1.37, 1.37]) {
          await page.evaluate((f) => cbv.zoom(f), factor);
          await look(`${path}, closer`);
        }
      }
      assert.ok(seen.labels > 300, `only ${seen.labels} labels seen`);
    }));
}

test('drawing a large map stays quick at every scale', () =>
  open({ repo: 'big' }, async (page) => {
    const slow = await page.evaluate(async () => {
      const out = [];
      const { view } = cbv;
      const time = (where) => {
        const runs = [];
        for (let i = 0; i < 7; i++) {
          const t = performance.now();
          view.draw();
          view.g.getImageData(0, 0, 1, 1); // wait for the paint, not only for the calls
          runs.push(performance.now() - t);
        }
        out.push([where, runs.sort((a, b) => a - b)[3]]);
      };
      time('whole map');
      const big = cbv.graph.files.filter((f) => f.parent).sort((a, b) => b.lines - a.lines)[0];
      for (let n = big; n; n = n.parent) {
        view.cam.set(view.cam.viewOf(n));
        time(n.path);
      }
      for (const px of [1, 3, 6.6, 8, 14]) {
        const [x, y] = view.cam.viewOf(big);
        view.cam.set([x, y, px / (big.text.em * 1.5)]);
        time(`lines ${px} px high`);
      }
      return out;
    });
    const over = slow.filter(([, ms]) => ms > 120); // generous: CI has no GPU
    assert.deepEqual(over, []);
  }));

test('everything on the map has a colour from the theme', () =>
  open({}, async (page) => {
    const bad = await page.evaluate(() => {
      const wrong = new Set();
      const { g } = cbv.view;
      const proto = Object.getPrototypeOf(g);
      for (const prop of ['fillStyle', 'strokeStyle']) {
        const own = Object.getOwnPropertyDescriptor(proto, prop);
        Object.defineProperty(g, prop, {
          get: () => own.get.call(g),
          set: (v) => {
            if (typeof v !== 'string' || !CSS.supports('color', v)) wrong.add(String(v));
            own.set.call(g, v);
          },
        });
      }
      for (const n of [cbv.root, ...cbv.root.kids, cbv.graph.files[20], cbv.graph.syms.find((s) => s.name === 'layout')]) {
        cbv.select(n);
        cbv.view.cam.set(cbv.view.cam.viewOf(n));
        cbv.view.draw();
      }
      return [...wrong];
    });
    assert.deepEqual(bad, []);
  }));

test('while zooming in, no name shrinks much, and none is cut at both ends', () =>
  open({}, async (page) => {
    const { bad, seen } = await page.evaluate(() => {
      const { view } = cbv;
      const { cam } = view;
      const read = (l) =>
        l.kind === 'centre' ? { size: l.fit.size, text: l.fit.lines.join('') } : { size: l.size, text: l.text };
      const out = { bad: [], seen: 0 };
      for (const n of [...cbv.root.regions].sort((a, b) => b.weight - a.weight).slice(0, 4)) {
        cam.set(cam.fit(cbv.root));
        const r = cam.rect(n);
        let before = new Map();
        for (let i = 0; i < 24; i++) {
          view.draw();
          const now = new Map(view.labels.map((l) => [l.node, read(l)]));
          for (const [node, { size, text }] of now) {
            const was = before.get(node);
            if (/^….*…$/.test(text)) out.bad.push(`${node.name} is written ${text}`);
            if (was && size < was.size * 0.79) out.bad.push(`${node.name} shrinks from ${was.size} to ${size}`);
            out.seen++;
          }
          before = now;
          cam.zoomAt(r.x + r.w / 2, r.y + r.h / 2, 1.12);
        }
      }
      return out;
    });
    assert.ok(seen > 1000, `${seen} names`);
    assert.deepEqual(bad, []);
  }));

test('choosing what most of a large project uses, and asking what nothing names, does not take long', () =>
  open({ repo: 'big' }, async (page) => {
    const times = await page.evaluate(() => {
      const time = (name, fn) => {
        const t = performance.now();
        fn();
        return [name, Math.round(performance.now() - t)];
      };
      const top = cbv.graph.syms.reduce((a, b) => (b.weight > a.weight ? b : a));
      return [
        time('most used symbol', () => (cbv.select(top), cbv.view.draw())),
        time('its file', () => (cbv.select(top.file), cbv.view.draw())),
        time('a folder', () => (cbv.select(cbv.root.kids[0]), cbv.view.draw())),
        time('nothing', () => (cbv.select(null), cbv.view.draw())),
        time('nameless', () => cbv.panel.nameless()),
        time('search', () => {
          cbv.finder.input.value = 'return';
          cbv.finder.update();
        }),
      ];
    });
    for (const [name, ms] of times) assert.ok(ms < 1500, `${name}: ${ms} ms`);
  }));
