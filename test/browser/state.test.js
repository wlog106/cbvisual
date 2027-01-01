// What the app remembers must belong to the map that is shown, and what the panel says must be true.
import test, { after, before as first } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { serve } from '../../src/serve.js';
import { fakeRepo, random, withProject } from '../helpers.js';
import { maps, recorded } from './helpers.js';

const open = maps(['own', 'big']);
let browser;
first(async () => (browser = await chromium.launch()));
after(() => browser?.close());

/** Serve a folder, open it, and run fn(page, dir). */
const live = (files, fn, { prepare = () => ({}) } = {}) =>
  withProject(files, async (dir) => {
    const server = await serve(dir, { port: 0, log() {}, ...prepare(dir) });
    try {
      const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, reducedMotion: 'reduce' });
      await recorded(ctx, async () => {
        const page = await ctx.newPage();
        page.setDefaultTimeout(8000);
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(server.url);
        await page.waitForFunction(() => self.cbv);
        await fn(page, dir, server);
        assert.deepEqual(errors, []);
      });
    } finally {
      server.close();
    }
  });

/** Everything the app holds on to that is not part of the current map. */
const strays = (page) =>
  page.evaluate(() => {
    const { view, graph, root, finder } = cbv;
    const known = (n) => {
      if (!n) return true;
      if (n.type === 'sym') return graph.syms[n.id] === n && known(n.file);
      let top = n;
      while (top.parent) top = top.parent;
      return top === root && (n.type === 'dir' || graph.files[n.id] === n);
    };
    const held = {
      selected: view.selected,
      hover: view.hover,
      hint: view.hint,
      link: view.link?.file,
      mark: view.mark?.file,
      over: view.over?.a,
      tie: view.tie?.a,
      from: finder.from,
      pair: cbv.pair?.from,
      goal: cbv.pair?.to,
      place: cbv.place,
      ...Object.fromEntries((view.trail || []).map((s, i) => [`step ${i}`, s.node])),
      ...Object.fromEntries((view.changes || []).map((f, i) => [`change ${i}`, f])),
      ...(finder.list.hidden ? {} : Object.fromEntries(finder.hits.filter((x) => x.node).map((x, i) => [`hit ${i}`, x.node]))),
    };
    return Object.keys(held).filter((k) => !known(held[k]));
  });

test('whatever is done in whatever order, while the code changes, nothing of an old map is kept', () =>
  live(fakeRepo({ seed: 4, packages: 9, biggest: 9 }), async (page, dir) => {
    const next = random(12);
    const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go'));
    const pick = (list) => list[Math.floor(next() * list.length)];
    const acts = {
      select: (r) => cbv.select(cbv.graph.syms.filter((s) => s.file.parent)[Math.floor(r * 50)]),
      goFile: (r) => cbv.go(cbv.graph.files[Math.floor(r * cbv.graph.files.length)]),
      goFolder: (r) => cbv.go(cbv.root.regions[Math.floor(r * cbv.root.regions.length)]),
      trace: (r) => cbv.trace(cbv.root.regions[Math.floor(r * cbv.root.regions.length)], cbv.graph.syms[Math.floor(r * 30)]),
      isolate: (r) => cbv.isolate(r < 0.5 ? cbv.root.regions[Math.floor(r * cbv.root.regions.length)] : null),
      arrow: () => cbv.root.areaLinks[0] && cbv.showArrow(cbv.root.areaLinks[0][0], cbv.root.areaLinks[0][1]),
      tests: () => cbv.setClass(1, !cbv.shown[1]),
      docs: () => cbv.setClass(3, !cbv.shown[3]),
      ask: (r) => cbv.finder.askTarget(cbv.root.regions[Math.floor(r * cbv.root.regions.length)]),
      type: () => {
        cbv.finder.input.focus();
        cbv.finder.input.value = 'f0';
        cbv.finder.update();
      },
      leave: () => cbv.finder.leave(),
      back: () => cbv.journey.back(),
      forward: () => cbv.journey.forward(),
      home: () => cbv.home(),
    };
    for (let i = 0; i < 90; i++) {
      const name = next() < 0.12 ? 'edit' : pick(Object.keys(acts));
      if (name === 'edit') {
        const version = await page.evaluate(() => cbv.version);
        const file = path.join(dir, pick(files));
        fs.appendFileSync(file, `\nfunc Extra${i}() {\n\tF0x0()\n}\n`);
        await page.waitForFunction((v) => cbv.version > v, version);
      } else await page.evaluate(`(${acts[name]})(${next()})`);
      await page.mouse.move(100 + next() * 700, 100 + next() * 600);
      assert.deepEqual(await strays(page), [], `after step ${i}, ${name}`);
    }
  }));

const at = (page) =>
  page.evaluate(() => ({
    line: cbv.view.cam.lineHeight(cbv.graph.files.find((f) => f.path === 'a.py')),
    selected: cbv.view.selected?.name,
    mark: cbv.view.mark?.line,
  }));
const code = (name, above = '') =>
  `${above}def first():\n    pass\n\n\ndef ${name}(a, b):\n    ${'x = a + b\n    '.repeat(20)}return x\n\n\ndef last():\n    pass\n`;

test('a function that is renamed or half typed keeps its reader, and is selected again when it is back', () =>
  live({ 'a.py': code('target'), 'b.py': code('other') }, async (page, dir) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'target')));
    const before = await at(page);
    const save = async (text) => {
      const version = await page.evaluate(() => cbv.version);
      fs.writeFileSync(path.join(dir, 'a.py'), text);
      await page.waitForFunction((v) => cbv.version > v, version);
    };
    await save(code('target', '# one\n# two\n# three\n'));
    const moved = await at(page);
    assert.deepEqual([moved.selected, moved.mark], ['target', before.mark + 3], 'the marked line moves with its function');
    await save(code('renamed', '# one\n# two\n# three\n'));
    const lost = await at(page);
    assert.equal(lost.selected, 'a.py');
    assert.ok(Math.abs(lost.line / before.line - 1) < 0.2, `the zoom went from ${before.line} to ${lost.line}`);
    await save(code('target'));
    assert.equal((await at(page)).selected, 'target');
  }));

test('an open list keeps its rows and its place while other code changes', () =>
  live(
    { 'a.py': Array.from({ length: 60 }, (_, i) => `def f${i}():\n    pass\n`).join('\n'), 'b.py': 'x = 1\n' },
    async (page, dir) => {
      await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'a.py')));
      await page.click('.more');
      await page.evaluate(() => (document.getElementById('card').scrollTop = 500));
      fs.writeFileSync(path.join(dir, 'b.py'), 'x = 2\n');
      await page.waitForFunction(() => cbv.graph.files.some((f) => f.src.includes('x = 2')));
      const now = await page.evaluate(() => [
        document.querySelectorAll('#card .row').length,
        document.getElementById('card').scrollTop,
      ]);
      assert.deepEqual(now, [60, 500]);
    },
  ));

test('nothing is missed when the server goes away and comes back, and the page says when it is gone', () =>
  withProject({ 'a.py': 'def one():\n    pass\n' }, async (dir) => {
    let server = await serve(dir, { port: 0, log() {} });
    const port = Number(new URL(server.url).port);
    const page = await browser.newPage();
    try {
      await page.goto(server.url);
      await page.waitForFunction(() => self.cbv);
      assert.equal(await page.isHidden('#offline'), true);
      server.close();
      await page.waitForSelector('#offline:not([hidden])');
      fs.appendFileSync(path.join(dir, 'a.py'), 'def two():\n    pass\n');
      server = await serve(dir, { port, log() {} });
      await page.waitForFunction(() => cbv.graph.syms.length === 2, null, { timeout: 8000 });
      assert.equal(await page.isHidden('#offline'), true);
    } finally {
      await page.close();
      server.close();
    }
  }));

test('a new file does not send the others around the map', () =>
  live(fakeRepo({ seed: 6, packages: 14, biggest: 14 }), async (page, dir) => {
    const boxes = () =>
      page.evaluate(() => cbv.graph.files.filter((f) => f.parent).map((f) => [f.path, f.x + f.w / 2, f.y + f.h / 2, cbv.root.w]));
    const before = new Map((await boxes()).map((b) => [b[0], b]));
    const folder = fs.readdirSync(path.join(dir, 'pkg'))[0];
    fs.writeFileSync(path.join(dir, 'pkg', folder, 'brand_new.go'), 'package x\n');
    await page.waitForFunction(() => cbv.graph.files.some((f) => f.name === 'brand_new.go'));
    const far = (await boxes()).filter(
      ([p, x, y, w]) => before.has(p) && Math.hypot(x - before.get(p)[1], y - before.get(p)[2]) > w * 0.1,
    );
    assert.deepEqual(far, []);
  }));

test('with nothing changed since the revision asked for, the map looks as it always does', () =>
  live(
    { 'a.py': 'def one():\n    pass\n', 'b.py': 'import a\n' },
    async (page) => {
      const pixels = await page.evaluate(() => {
        const shot = () => {
          cbv.view.draw();
          return cbv.map.toDataURL();
        };
        const on = shot();
        cbv.showingChanges = false;
        cbv.markChanges();
        return [on, shot()];
      });
      assert.equal(pixels[0], pixels[1]);
    },
    {
      prepare: (dir) => {
        const git = (...args) =>
          execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
        git('init', '-qb', 'main');
        git('add', '-A');
        git('commit', '-qm', 'one');
        return { since: 'main' };
      },
    },
  ));

test('no request can stop the server', () =>
  withProject({ 'a.py': 'x = 1\n' }, async (dir) => {
    const server = await serve(dir, { port: 0, log() {} });
    const port = Number(new URL(server.url).port);
    const ask = (target) =>
      new Promise((done, fail) =>
        http
          .get({ host: '127.0.0.1', port, path: target, headers: { Host: `localhost:${port}` } }, (r) => {
            r.resume();
            r.on('end', () => done(r.statusCode));
          })
          .on('error', fail),
      );
    try {
      for (const target of ['//', '///x', '/%', '/?', '//[', 'http://['])
        assert.ok([200, 404].includes(await ask(target)), target);
      assert.equal(await ask('/'), 200);
    } finally {
      server.close();
    }
  }));

// ---- history, addresses, paths ----------------------------------------------------------------------
test('Back also undoes switching a kind of file on', () =>
  open({}, async (page) => {
    const shown = () => page.evaluate(() => [cbv.shown[1], document.getElementById('show-test').checked]);
    const before = await shown();
    await page.click('#layers label:has(#show-test)');
    assert.notDeepEqual(await shown(), before);
    await page.keyboard.press('Alt+ArrowLeft');
    assert.deepEqual(await shown(), before);
    await page.keyboard.press('Alt+ArrowRight');
    assert.notDeepEqual(await shown(), before);
  }));

test('every address leads back to what it was made from, and odd ones do no harm', () =>
  open({}, async (page) => {
    const wrong = await page.evaluate(() => {
      const all = [...cbv.graph.files, ...cbv.graph.syms, ...cbv.root.regions];
      return all.filter((n) => n.path !== '' && cbv.nodeAt(cbv.addressOf(n)) !== n).map((n) => cbv.addressOf(n));
    });
    assert.deepEqual(wrong, []);
    for (const hash of ['#a%0Ab', '#%', '#:', '#viewer/main.js:', '#viewer/main.js:nope~99', '#~2']) {
      await page.goto('about:blank');
      await page.goto(page.map + hash);
      await page.waitForFunction(() => self.cbv, null, { timeout: 6000 });
    }
  }));

test('a path is found from a folder shown alone, to code that is switched off, and to what holds the start', () =>
  open({}, async (page) => {
    const steps = await page.evaluate(() => {
      const folder = (p) => cbv.findFolder(p);
      const count = () => cbv.pair.steps?.length ?? 0;
      cbv.isolate(folder('tools'));
      cbv.trace(
        folder('tools'),
        cbv.graph.syms.find((s) => s.name === 'arrange'),
      );
      const alone = count();
      cbv.trace(folder('viewer'), folder('viewer').parent);
      const outer = count();
      cbv.trace(
        cbv.graph.files.find((f) => f.path === 'test/layout.test.js'),
        cbv.graph.files.find((f) => f.path === 'viewer/graph.js'),
      );
      return { alone, outer, direct: count(), peek: document.getElementById('peek').textContent };
    });
    assert.equal(steps.direct, 2, 'one uses the other: no detour');
    assert.match(steps.peek, /2 steps/);
    assert.ok(steps.alone === 0 || steps.alone > 1);
  }));

test('asking where a path should lead can be called off without a keyboard', () =>
  open({ size: 'phone', hasTouch: true, isMobile: true }, async (page) => {
    await page.evaluate(() => {
      cbv.go(cbv.root.regions[0]);
      cbv.finder.askTarget(cbv.root.regions[0]);
    });
    await page.tap('#cancel');
    assert.equal(await page.evaluate(() => cbv.finder.from), null);
    assert.equal(await page.isVisible('#cancel'), false);
  }));

// ---- the view -----------------------------------------------------------------------------------------
for (const size of ['desktop', 'phone']) {
  test(`${size}: a whole map stays whole when the panel opens or shuts`, () =>
    open({ size }, async (page) => {
      for (let i = 0; i < 4; i++) {
        const off = await page.evaluate(() => {
          cbv.fold(!cbv.folded);
          const { cam } = cbv.view;
          const fit = cam.fit(cbv.root);
          return cam.get().map((v, k) => Math.abs(v / fit[k] - 1));
        });
        assert.ok(Math.max(...off) < 0.01, `fold ${i}: ${off}`);
      }
    }));
}

test('one cannot zoom into nothing', () =>
  open({ repo: 'big' }, async (page) => {
    const bad = await page.evaluate(() => {
      const { cam } = cbv.view;
      const out = [];
      const { root } = cbv;
      const spots = [
        [0.5, 1.2],
        [-0.1, 0.5],
        [0.001, 0.001],
        [0.5, 0.0005],
      ];
      for (const f of cbv.graph.files.filter((x) => x.parent).slice(0, 40))
        spots.push([f.x / root.w - 0.0001, f.y / root.h - 0.0001], [(f.x + f.w / 2) / root.w, (f.y + f.h / 2) / root.h]);
      for (const [u, v] of spots) {
        cam.set(cam.fit(root));
        const [px, py] = [cam.sx(root.x + u * root.w), cam.sy(root.y + v * root.h)];
        for (let i = 0; i < 60; i++) {
          if (i % 2) cam.zoomAt(px, py, 1.6);
          else cam.set(cam.zoomed(1.6, [px, py]));
        }
        const files = cbv.graph.files.filter((f) => f.parent);
        const seen = files.filter((f) => ((r) => r.x < cam.w && r.y < cam.h && r.x + r.w > 0 && r.y + r.h > 0)(cam.rect(f)));
        const letters = Math.min(...seen.map((f) => f.text.em * cam.k));
        if (!seen.length || letters > 60) out.push([u, v, seen.length, letters]);
      }
      return out;
    });
    assert.deepEqual(bad, []);
  }));

test('deep in the tree the breadcrumbs name the root and the end in full', () =>
  open({ repo: 'big', size: 'phone' }, async (page) => {
    const crumbs = await page.evaluate(() => {
      const deep = cbv.graph.syms
        .filter((s) => s.file.parent)
        .sort((a, b) => b.file.path.split('/').length - a.file.path.split('/').length)[0];
      cbv.go(deep);
      cbv.showPlace();
      const box = document.getElementById('crumbs');
      const cut = [...box.children]
        .slice(0, -1)
        .filter((b) => b.scrollWidth > b.clientWidth + 1)
        .map((b) => b.textContent);
      return { text: box.textContent, cut, name: deep.name, root: cbv.root.name };
    });
    assert.deepEqual(crumbs.cut, []);
    assert.ok(crumbs.text.startsWith(crumbs.root) && crumbs.text.endsWith(crumbs.name), crumbs.text);
  }));

test('a function that runs over several columns is lit in all of them', () =>
  open({}, async (page) => {
    const dark = await page.evaluate(() => {
      const { view } = cbv;
      const s = cbv.graph.syms.find(
        (x) =>
          x.file.parent && x.up < 0 && x.in.length && Math.floor(x.l0 / x.file.text.per) < Math.floor(x.l1 / x.file.text.per),
      );
      cbv.select(s);
      view.cam.set(view.cam.fit(s.file, null, 0.3));
      const fills = [];
      const { g } = view;
      const real = { rect: g.rect, clip: g.clip, fill: g.fill };
      g.rect = (...a) => (fills.push(a.map(Math.round)), real.rect.apply(g, a));
      view.draw();
      Object.assign(g, real);
      const per = s.file.text.per;
      return { columns: Math.floor(s.l1 / per) - Math.floor(s.l0 / per) + 1, holes: fills.length };
    });
    assert.ok(dark.holes > dark.columns, JSON.stringify(dark));
  }));

test('lifting one of three fingers does not move the map', () =>
  open({ size: 'phone' }, async (page) => {
    const [before, later] = await page.evaluate(() => {
      const { map, view } = cbv;
      map.setPointerCapture = () => {};
      const send = (type, id, x, y) =>
        map.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true }));
      send('pointerdown', 1, 60, 300);
      send('pointerdown', 2, 300, 300);
      send('pointerdown', 3, 180, 600);
      send('pointerup', 1, 60, 300);
      const was = view.cam.get();
      send('pointermove', 2, 301, 300);
      return [was, view.cam.get()].map(([x, y, k]) => [x * k, y * k, k]);
    });
    assert.ok(Math.abs(later[2] / before[2] - 1) < 0.02, `${before} to ${later}`);
  }));

test('keys and wheel move the map the way they point', () =>
  open({}, async (page) => {
    const move = async (act) => {
      const get = () => page.evaluate(() => cbv.view.cam.get());
      await page.evaluate(() => cbv.view.cam.set(cbv.view.cam.fit(cbv.root.regions[0])));
      const a = await get();
      await act();
      await page.settle();
      const b = await get();
      return [
        Math.sign(Math.round(b[0] - a[0])),
        Math.sign(Math.round(b[1] - a[1])),
        Math.sign(Math.round(1000 * Math.log(b[2] / a[2]))),
      ];
    };
    await page.mouse.move(500, 400);
    assert.deepEqual(await move(() => page.keyboard.press('ArrowRight')), [1, 0, 0]);
    assert.deepEqual(await move(() => page.keyboard.press('ArrowDown')), [0, 1, 0]);
    assert.deepEqual(await move(() => page.keyboard.press('PageUp')), [0, -1, 0]);
    const wheel = (deltaY, keys = {}) =>
      page.evaluate(
        ([d, k]) =>
          cbv.map.dispatchEvent(new WheelEvent('wheel', { deltaY: d, clientX: 540, clientY: 455, cancelable: true, ...k })),
        [deltaY, keys],
      );
    assert.equal((await move(() => wheel(-100)))[2], 1);
    assert.equal((await move(() => wheel(-10, { ctrlKey: true })))[2], 1);
    assert.deepEqual(await move(() => wheel(100, { shiftKey: true })), [1, 0, 0]);
  }));

// ---- what the panel says ------------------------------------------------------------------------------
test('the numbers in the panel are those of the model', () =>
  open({}, async (page) => {
    const bad = await page.evaluate(() => {
      const { model } = cbv.graph;
      const out = [];
      const refs = model.files.flatMap((f, i) =>
        Array.from({ length: f.r.length / 4 }, (_, j) => {
          const [to, from] = [f.r[j * 4 + 2], f.r[j * 4 + 3]];
          return { uf: i, us: from, tf: to >= 0 ? model.syms.f[to] : -to - 1, ts: to >= 0 ? to : -1 };
        }),
      );
      const on = (i) => cbv.shown[model.files[i].c];
      const read = (n) => {
        cbv.select(n);
        const got = {};
        for (const title of document.querySelectorAll('#card h2')) {
          const count = title.querySelector('small:not(.unit)');
          if (count) got[title.firstChild.textContent] = Number(count.textContent.replace(/,/g, ''));
        }
        const off = [...document.querySelectorAll('#card > :is(.sub, .more)')]
          .map((e) => /^([\d,]+) more in/.exec(e.textContent))
          .filter(Boolean);
        return [got['Used by'] || 0, got.Uses || 0, off.reduce((t, m) => t + Number(m[1]), 0)].join();
      };
      model.files.forEach((f, i) => {
        if (!on(i)) return;
        const other = refs.filter((r) => r.uf !== r.tf);
        const users = new Set(other.filter((r) => r.tf === i).map((r) => r.uf));
        const used = new Set(other.filter((r) => r.uf === i).map((r) => r.tf));
        const off = [...users, ...used].filter((u) => !on(u)).length;
        const want = [[...users].filter(on).length, [...used].filter(on).length, off].join();
        const got = read(cbv.graph.files[i]);
        if (got !== want) out.push([f.p, got, want]);
      });
      model.syms.n.forEach((name, i) => {
        if (!on(model.syms.f[i]) || i % 5) return;
        const own = new Set([i]);
        model.syms.p.forEach((p, j) => p === i && own.add(j));
        const key = (s, f) => (s >= 0 ? s : `file ${f}`);
        const users = new Map(refs.filter((r) => own.has(r.ts) && !own.has(r.us)).map((r) => [key(r.us, r.uf), r.uf]));
        const used = new Map(refs.filter((r) => own.has(r.us) && !own.has(r.ts)).map((r) => [key(r.ts, r.tf), r.tf]));
        const [seen, met] = [users, used].map((m) => [...m.values()].filter(on).length);
        const want = [seen, met, users.size - seen + used.size - met].join();
        const got = read(cbv.graph.syms[i]);
        if (got !== want) out.push([name, got, want]);
      });
      return out;
    });
    assert.deepEqual(bad, []);
  }));
