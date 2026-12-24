// Arrows are there to be followed. These checks keep them from becoming a tangle, and names readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { centreOf, maps } from './helpers.js';

const open = maps(['own', 'big']);

for (const repo of ['own', 'big']) {
  test(`${repo}: few arrows at any zoom, and none that only passes by`, () =>
    open({ repo }, async (page) => {
      const seen = await page.evaluate(() => {
        const { view } = cbv;
        const { cam } = view;
        const out = [];
        for (const area of [...cbv.root.regions].sort((a, b) => b.weight - a.weight).slice(0, 6)) {
          for (const share of [0.25, 0.45, 0.7, 1.1, 2]) {
            cam.set(cam.fit(area, share * (cam.fit(area)[2] / 0.94)));
            view.draw();
            const inside = (r) => Math.min(r.x + r.w, cam.w - cam.inset.r) > Math.max(r.x, 0) && r.y + r.h > 0 && r.y < cam.h;
            const box = cam.rect(area);
            const closer = cam.k / cam.fit(cbv.root)[2] > 1.5;
            // Beside a narrow area there may be a larger one, and arrows in that are in nobody's way.
            const visible = (n) => {
              const r = cam.rect(n);
              const along = (from, size, all) => Math.max(0, Math.min(from + size, all) - Math.max(from, 0));
              return along(r.x, r.w, cam.w - cam.inset.r) * along(r.y, r.h, cam.h);
            };
            const isMain = cbv.root.regions.every((n) => visible(n) <= visible(area));
            const large = closer && isMain && Math.max(box.w / (cam.w - cam.inset.r), box.h / cam.h) > 0.75;
            const inArea = (n) => {
              for (let p = n; p; p = p.parent) if (p === area) return true;
              return false;
            };
            out.push({
              at: `${area.path} x${share}`,
              count: view.arrows.length,
              loose: view.arrows.filter(({ a, b }) => !inside(cam.rect(a)) || !inside(cam.rect(b))).length,
              passing: large ? view.arrows.filter(({ a, b }) => !inArea(a) && !inArea(b)).length : 0,
            });
          }
        }
        return { out, most: view.arrowCount * 2 };
      });
      for (const { at, count, loose, passing } of seen.out) {
        assert.ok(count <= seen.most, `${count} arrows at ${at}`);
        assert.equal(loose, 0, `${loose} arrows from or to somewhere else at ${at}`);
        assert.equal(passing, 0, `${passing} arrows cross ${at} on their way`);
      }
    }));
}

test('the pointer passing over a box draws a handful of arrows, a click draws more', () =>
  open({ repo: 'big' }, async (page) => {
    const busiest = `root.regions.map((r) => [r, root.areaLinks.filter((l) => l[1] === r).length]).sort((a, b) => b[1] - a[1])[0][0]`;
    const at = await centreOf(page, busiest);
    const count = () =>
      page.evaluate(() => cbv.view.arrows.filter(({ a, b }) => [a, b].includes(cbv.view.selected || cbv.view.hover)).length);
    await page.mouse.move(...at);
    await page.waitForFunction(() => cbv.view.hover);
    await page.settle();
    const glance = await count();
    await page.mouse.click(...at);
    await page.settle();
    const chosen = await count();
    assert.ok(glance > 0 && glance <= 20 && chosen >= glance && chosen <= 32, `${glance} on hover, ${chosen} on click`);
  }));

test('names are written after the arrows, with a rim, and the numbers of a path after the names', () =>
  open({}, async (page) => {
    const log = await page.evaluate(() => {
      const { view } = cbv;
      const from = cbv.graph.syms.find((s) => s.name === 'layout' && s.file.path === 'viewer/layout.js');
      const to = cbv.graph.syms.find((s) => s.name === 'charWidth');
      cbv.trace(from, to);
      view.cam.land();
      const calls = [];
      const { g } = view;
      const real = { strokeText: g.strokeText, fillText: g.fillText, quadraticCurveTo: g.quadraticCurveTo };
      for (const name of Object.keys(real))
        g[name] = (...args) => {
          calls.push([name, String(args[0])]);
          real[name].apply(g, args);
        };
      const record = () => {
        calls.length = 0;
        view.draw();
        return calls.slice();
      };
      const path = record();
      const steps = cbv.pair.steps?.length;
      cbv.home();
      view.cam.land();
      const home = record();
      Object.assign(g, real);
      return { path, home, steps, area: cbv.root.regions.map((r) => r.name) };
    });
    const last = log.home.findLastIndex(([name]) => name === 'quadraticCurveTo');
    const names = log.home.map(([name, text], i) => [name, text, i]).filter(([, text]) => log.area.includes(text));
    assert.ok(last >= 0 && names.length > 2);
    for (const [name, text, i] of names) assert.ok(i > last, `${name} ${text} lies under an arrow`);
    assert.ok(names.some(([name]) => name === 'strokeText'));
    assert.ok(log.steps > 2, `${log.steps} steps`);
    const digits = log.path.filter(([name]) => name === 'fillText').slice(-3);
    assert.ok(
      digits.every(([, text]) => /^\d$/.test(text)),
      `last drawn: ${digits}`,
    );
  }));
