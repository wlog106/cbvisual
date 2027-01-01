// Colours by when files last changed, and by how often.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { serve } from '../../src/serve.js';
import { committer, fakeRepo, withProject } from '../helpers.js';
import { maps } from './helpers.js';

const open = maps(['own', 'odd']);

/** Colours on the map just inside a corner of the files that are large enough, by their level: { level: Set of 'r,g,b' }. */
const papers = (page) =>
  page.evaluate(() => {
    const { view, graph } = cbv;
    view.drawLabel = () => {}; // the dark rim of a folder's name may lie where we look
    view.draw();
    const g = document.getElementById('map').getContext('2d');
    const found = {};
    for (const f of graph.files) {
      if (!f.parent) continue;
      const r = view.cam.rect(f);
      if (Math.min(r.w, r.h) < 12) continue;
      const at = [r.x + 2.5, r.y + r.h - 2.5].map((v) => Math.round(v * view.dpr));
      const colour = [...g.getImageData(...at, 1, 1).data].slice(0, 3).join();
      (found[view.heat ? view.heat.levelOf(f) : 'none'] ||= {})[colour] = true;
    }
    return Object.fromEntries(Object.entries(found).map(([level, all]) => [level, Object.keys(all)]));
  });

for (const colorScheme of ['light', 'dark'])
  test(`${colorScheme}: every step has one colour on the map, and the legend has the same`, () =>
    open({ colorScheme }, async (page) => {
      await page.evaluate(() => (cbv.view.arrowCount = 0)); // or an arrow may lie where we look
      assert.ok(await page.isHidden('#legend'));
      for (const by of ['age', 'count']) {
        await page.selectOption('#colour', by);
        await page.settle();
        const found = await papers(page);
        const legend = await page.evaluate(() => {
          const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
          return [...document.querySelectorAll('#legend li:not(.none) i')].map((e) => {
            g.fillStyle = getComputedStyle(e).backgroundColor;
            g.fillRect(0, 0, 1, 1);
            return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).join();
          });
        });
        assert.equal(new Set(legend).size, legend.length);
        for (const level of [0, 1, 2, 3, 4]) {
          // Lines of code may lie in the corner of a file or two.
          assert.ok(found[level]?.includes(legend[4 - level]), `${by}, step ${level}: ${found[level]}, not ${legend[4 - level]}`);
          for (const other of [0, 1, 2, 3, 4])
            if (other !== level) assert.ok(!found[level].includes(legend[4 - other]), `${by}: step ${level} looks like ${other}`);
        }
      }
      await page.selectOption('#colour', 'area');
      assert.ok(await page.isHidden('#legend'));
    }));

test('the key c goes round the colours, the panel follows, and the whole map stays in view', () =>
  open({}, async (page) => {
    const state = () =>
      page.evaluate(() => {
        const r = cbv.view.cam.rect(cbv.root);
        const legend = document.getElementById('legend').getBoundingClientRect();
        return {
          by: cbv.view.heat?.by,
          chosen: document.getElementById('colour').value,
          isClear: !legend.height || r.y + r.h <= legend.top,
          title: document.querySelector('#legend b')?.textContent,
        };
      });
    await page.keyboard.press('c');
    await page.settle();
    assert.equal(await page.textContent('#say'), 'Colour: Last change');
    assert.deepEqual(await state(), {
      by: 'age',
      chosen: 'age',
      isClear: true,
      title: 'Last change, counted back from the last commit (1 Jun 2026)',
    });
    assert.match(await page.innerText('#card'), /Changed most often/);
    assert.doesNotMatch(await page.innerText('#card'), /Colour only tells neighbours apart/);
    await page.keyboard.press('c');
    assert.equal((await state()).title, 'Commits in the year up to 1 Jun 2026');
    await page.evaluate(() => cbv.setLanguage('zh'));
    assert.match((await state()).title, /截至 2026年6月1日，1 年內的 commit 數/);
    await page.keyboard.press('c');
    assert.equal((await state()).by, undefined);
  }));

test('the arrow keys choose from the list, and leave the map where it is', () =>
  open({}, async (page) => {
    const state = () => page.evaluate(() => [cbv.view.heat?.by, cbv.view.cam.goal().join()]);
    const [, view] = await state();
    await page.focus('#colour');
    await page.keyboard.press('ArrowDown');
    const [by] = await state();
    assert.equal(by, 'age');
    await page.keyboard.press('ArrowUp');
    assert.deepEqual(await state(), [undefined, view]);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'colour');
  }));

test('a file keeps its colour around the text at every distance', () =>
  open({}, async (page) => {
    await page.evaluate(() => {
      cbv.view.arrowCount = 0;
      cbv.setColour('count');
    });
    for (const height of [1, 3, 4, 5, 6, 8, 12]) {
      const [rim, step, text, paper] = await page.evaluate(async (lh) => {
        const { view, graph } = cbv;
        const f = graph.files.filter((x) => x.parent && x.lines > 200).find((x) => view.heat.levelOf(x) === 4);
        view.cam.set([f.x + f.w / 2, f.y + f.h / 2, lh / (view.cam.lineHeight(f) / view.cam.k)]);
        view.cam.pan(view.cam.w / 2 - (view.cam.sx(f.x) + 200), view.cam.h / 2 - (view.cam.sy(f.y) + 100));
        view.draw();
        const g = document.getElementById('map').getContext('2d');
        const at = (x, y) => [...g.getImageData(Math.round(x * view.dpr), Math.round(y * view.dpr), 1, 1).data].slice(0, 3);
        const css = (colour) => {
          const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
          c.fillStyle = colour;
          c.fillRect(0, 0, 1, 1);
          return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const r = view.cam.rect(f);
        const t = view.textFrame(f);
        return [at(r.x + 2, r.y + 60), css(view.theme.heat[4]), at(t.x + 1, t.y - lh * 0.25), css(view.theme.heat[0])];
      }, height);
      const off = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
      assert.ok(off(rim, step) < 8, `line height ${height}: ${rim}, not ${step}`); // a block may shine through
      if (height > 7) assert.ok(off(text, paper) < 4, `text is on paper at ${height}: ${text}, ${paper}`);
    }
  }));

test('what is dimmed beside a selection keeps the colour of its age', () =>
  open({ colorScheme: 'dark' }, async (page) => {
    await page.evaluate(() => {
      // Without what lies on the boxes: only their own colours are asked for.
      for (const name of ['drawArrows', 'outline', 'ring']) cbv.view[name] = () => {};
      cbv.setColour('age');
    });
    await page.settle();
    const plain = await papers(page);
    await page.evaluate(() => cbv.select(cbv.graph.files.find((f) => f.path === 'viewer/heat.js')));
    await page.settle();
    // Mixed by the graphics card or by the processor, a colour may come out one step lighter.
    const near = (a, b) => a.split(',').every((v, i) => Math.abs(v - b.split(',')[i]) <= 2);
    const now = await papers(page);
    assert.deepEqual(Object.keys(now), Object.keys(plain));
    for (const [level, colours] of Object.entries(now))
      for (const c of colours) assert.ok(plain[level].some((p) => near(c, p)), `${c} is no colour of step ${level}`); // prettier-ignore
  }));

test('names, small folders, the small map and the legend follow the colours and the theme', () =>
  open({ colorScheme: 'light' }, async (page) => {
    const picture = (id) => page.evaluate((x) => document.getElementById(x).toDataURL(), id);
    const swatch = () => page.evaluate(() => document.querySelector('#legend i').style.background);
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize')));
    await page.settle();
    const small = await picture('mini');
    await page.selectOption('#colour', 'age');
    await page.settle();
    assert.notEqual(await picture('mini'), small);
    const light = await swatch();
    await page.evaluate(() => cbv.setMode('dark'));
    assert.notEqual(await swatch(), light);
    // A folder that is too small to show its files stands for them.
    const [level, colour, steps] = await page.evaluate(() => {
      const d = cbv.root.kids.find((k) => k.type === 'dir' && cbv.view.heat.levelOf(k) > 0);
      return [cbv.view.heat.levelOf(d), cbv.view.paperOf(d, true), cbv.view.theme.heat];
    });
    assert.equal(colour, steps[level]);
  }));

test('the legend names what was not committed only while such a file is on the map', () =>
  open({}, async (page) => {
    const says = () => page.evaluate(() => document.getElementById('legend').innerText.includes('Not committed'));
    await page.evaluate(() => {
      const f = cbv.graph.files.find((x) => !x.history);
      cbv.setColour('age');
      cbv.setClass(f.cls, true);
      cbv.lone = f.path;
    });
    assert.equal(await says(), true);
    await page.evaluate(() => {
      const near = (x) => x.parent && !x.in.length && !x.out.length && x.path !== cbv.lone;
      cbv.isolate(cbv.graph.files.find(near) || cbv.graph.files[0]);
    });
    const isThere = await page.evaluate(() => Boolean(cbv.graph.files.find((x) => x.path === cbv.lone).parent));
    assert.equal(await says(), isThere);
    await page.evaluate(() => cbv.isolate(null));
    assert.equal(await says(), true);
    const inset = () => page.evaluate(() => cbv.view.cam.inset.b);
    const high = await inset();
    await page.evaluate(() => cbv.update({ ...cbv.graph.model, history: null }));
    assert.ok(await page.isHidden('#legend'));
    assert.ok((await inset()) < high - 30, 'the room is given back');
  }));

test('on a phone the list of colours is in sight, and the legend has one row', () =>
  open({ size: 'small' }, async (page) => {
    const box = await page.locator('#colour').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width < 300, JSON.stringify(box));
    await page.selectOption('#colour', 'age');
    const [first, ...rest] = await page
      .locator('#legend li:not(.none) i')
      .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().y));
    for (const y of rest) assert.equal(y, first);
    await page.evaluate(() => (document.getElementById('layers').scrollLeft = 9999));
    await page.waitForFunction(() => !document.getElementById('layers').classList.contains('more'));
  }));

test('the panel and the hint under the pointer say when a file changed', () =>
  open({}, async (page) => {
    const facts = await page.evaluate(() => {
      const f = cbv.graph.files.find((x) => x.parent && x.history?.[1] > 1);
      cbv.setColour('count');
      cbv.go(f);
      const tip = cbv.input.aboutNode(f, false).filter(Boolean).map((e) => e.textContent); // prettier-ignore
      return { count: f.history[1], card: document.getElementById('card').innerText, tip: tip.join('\n') };
    });
    const says = new RegExp(`Changed \\d+ \\w+ 20\\d\\d · ${facts.count} commits in a year`);
    assert.match(facts.card, says);
    assert.match(facts.tip, says);
  }));

test('without a history there is nothing to choose, and the key does nothing', () =>
  open({ repo: 'odd' }, async (page) => {
    await page.keyboard.press('c');
    assert.equal(await page.locator('#colour').count(), 0);
    assert.equal(await page.evaluate(() => cbv.view.heat), null);
  }));

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser?.close());

test('the live map keeps its colours, and takes in new commits', () =>
  withProject(fakeRepo({ seed: 3, packages: 6, biggest: 8 }), async (dir) => {
    const { commit, write } = committer(dir);
    commit(400);
    write('main.go', 'package main\n\nfunc main() {}\n');
    commit(2);
    const live = await serve(dir, { port: 0, log() {} });
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(20_000); // it answers at once, but not on a machine that has other things to do
    try {
      await page.goto(live.url);
      await page.waitForFunction(() => self.cbv);
      await page.evaluate(() => cbv.setColour('age')); // hardly worth choosing here, so it is not offered
      const levels = () =>
        page.evaluate(() =>
          ['main.go', 'new.go'].map((p) => {
            const f = cbv.graph.files.find((x) => x.path === p);
            return f && cbv.view.heat?.levelOf(f);
          }),
        );
      assert.deepEqual(await levels(), [4, undefined]);
      write('new.go', 'package main\n\nfunc fresh() {}\n');
      await page.waitForFunction(() => cbv.graph.files.some((f) => f.path === 'new.go'));
      assert.deepEqual(await levels(), [4, null]);
      assert.match(await page.innerText('#legend'), /Not committed/);
      commit(-30);
      await page.waitForFunction(() => cbv.graph.files.find((f) => f.path === 'new.go').history);
      assert.deepEqual(await levels(), [2, 4]);
      assert.doesNotMatch(await page.innerText('#legend'), /Not committed/);
    } finally {
      await page.close();
      live.close();
    }
  }));
