// The panels and controls around the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { SIZES, centreOf, maps } from './helpers.js';

const open = maps();
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

test('the interface is English until Chinese is chosen, and remembers the choice', () =>
  open({ locale: 'zh-TW' }, async (page) => {
    assert.equal(await page.getAttribute('html', 'lang'), 'en');
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText.replace('中文', '')), /[一-鿿]/);
    await page.click('#prefs label:has(#language-zh)');
    assert.match(await page.innerText('#layers'), /程式碼/);
    assert.equal(await page.getAttribute('html', 'lang'), 'zh-Hant');
    assert.equal(await page.isChecked('#language-zh'), true);
    await page.start();
    assert.match(await page.getAttribute('#q', 'placeholder'), /找/);
    await page.click('#prefs label:has(#language-en)');
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText.replace('中文', '')), /[一-鿿]/);
  }));

const ground = (page) =>
  page.evaluate(() =>
    [...document.getElementById('map').getContext('2d').getImageData(4, 300, 1, 1).data].slice(0, 3).reduce((a, b) => a + b),
  );
const panel = (page) => page.evaluate(() => getComputedStyle(document.getElementById('info')).backgroundColor);

test('light and dark: follow the system, obey the switch, remember it', () =>
  open({ colorScheme: 'dark' }, async (page) => {
    const dark = [await ground(page), await panel(page)];
    assert.ok(dark[0] < 150, 'the map is dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.settle();
    const light = [await ground(page), await panel(page)];
    assert.ok(light[0] > 600, 'the map is light');
    assert.notEqual(light[1], dark[1]);
    await page.click('#prefs label:has(#mode-dark)');
    await page.settle();
    assert.deepEqual([await ground(page), await panel(page)], dark);
    assert.equal(await page.isChecked('#mode-dark'), true);
    await page.start();
    assert.deepEqual([await ground(page), await panel(page)], dark);
    await page.click('#prefs label:has(#mode-auto)');
    await page.settle();
    assert.deepEqual([await ground(page), await panel(page)], light);
  }));

test('a page that embeds the map can set its theme', () =>
  open({ colorScheme: 'light' }, async (page) => {
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
    await page.settle();
    assert.ok((await ground(page)) < 150);
  }));

/** Visible rectangles of the controls, and of the parts inside the ones that hold several. */
const boxes = (page) =>
  page.evaluate(() => {
    const rect = (e) => {
      const r = e.getBoundingClientRect();
      return { name: e.id || e.innerText || e.className, x: r.x, y: r.y, r: r.right, b: r.bottom };
    };
    const seen = (e) => e.checkVisibility({ visibilityProperty: true });
    return {
      controls: ['bar', 'find', 'info', 'layers', 'legend', 'meaning', 'zoom', 'mini']
        .map((id) => document.getElementById(id))
        .filter(seen)
        .map(rect),
      groups: ['bar', 'layers', 'prefs', 'zoom'].map((id) =>
        [...document.getElementById(id).querySelectorAll(':scope > :is(button, label, nav), fieldset > label')]
          .filter(seen)
          .map(rect),
      ),
    };
  });
const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.x, b.x) > 0.5 && Math.min(a.b, b.b) - Math.max(a.y, b.y) > 0.5;

for (const [size, [width, height]] of Object.entries(SIZES)) {
  test(`${size}: nothing covers anything else, in either language, panel open or shut`, () =>
    open({ size }, async (page) => {
      for (const [language, colour] of [
        ['en', 'area'],
        ['zh', 'count'],
        ['en', 'age'],
      ]) {
        await page.evaluate(([l, c]) => (cbv.setLanguage(l), cbv.setColour(c)), [language, colour]);
        for (const folded of [false, true]) {
          await page.evaluate((f) => {
            cbv.fold(f);
            const deep = cbv.graph.files.find((x) => x.path === 'src/lang/generic.js');
            cbv.go(deep); // deep enough for the small map in the corner
            cbv.fold(f); // a phone shuts the panel on the way
          }, folded);
          await page.settle();
          const { controls, groups } = await boxes(page);
          for (const list of [controls, ...groups]) {
            list.forEach((a, i) =>
              list
                .slice(i + 1)
                .forEach((b) =>
                  assert.ok(!overlap(a, b), `${language}, ${colour}, folded ${folded}: ${a.name} covers ${b.name}`),
                ),
            );
          }
          for (const c of controls)
            assert.ok(c.x >= -0.5 && c.y >= -0.5 && c.r <= width + 0.5 && c.b <= height + 0.5, `${c.name} leaves the screen`);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        }
      }
    }));
}

test('back from the code, the whole map is above the legend', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.setColour('age'));
    const bottom = () => page.evaluate(() => cbv.view.cam.sy(cbv.root.y + cbv.root.h));
    await page.settle();
    const at = await bottom();
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'fitName')));
    await page.settle();
    await page.evaluate(() => {
      cbv.setColour('area');
      cbv.home();
      cbv.setColour('age');
    });
    await page.settle();
    assert.equal(Math.round(await bottom()), Math.round(at));
    assert.ok(at < (await page.locator('#legend').boundingBox()).y);
  }));

test('the switches keep clear of the zoom buttons at every width, also with one more for changes', () =>
  open({}, async (page) => {
    await page.evaluate(() => {
      const { model } = cbv.graph;
      const lines = { 0: [[0, 3]] };
      cbv.update({ ...model, changes: { since: 'a-branch/with-a-long-name', base: 'abc', lines, removed: [], unseen: [] } });
    });
    for (let width = 870; width <= 1600; width += 73) {
      await page.setViewportSize({ width, height: 800 });
      for (const folded of [false, true]) {
        await page.evaluate((f) => cbv.fold(f), folded);
        await page.settle();
        const { controls } = await boxes(page);
        const layers = controls.find((c) => c.name === 'layers');
        for (const c of controls)
          assert.ok(c === layers || !overlap(c, layers), `${width}, folded ${folded}: ${c.name} lies on the switches`);
      }
    }
  }));

for (const colorScheme of ['light', 'dark']) {
  test(`${colorScheme}: no accessibility violations`, () =>
    open({ colorScheme }, async (page) => {
      await page.evaluate(AXE);
      const audit = () =>
        page.evaluate(async () =>
          (await axe.run(document, { resultTypes: ['violations'] })).violations.map(
            (v) => `${v.id}: ${v.nodes.map((n) => `${n.target} ${n.failureSummary.split('\n')[1] || ''}`).join(' | ')}`,
          ),
        );
      assert.deepEqual(await audit(), [], 'overview');
      await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize')));
      await page.settle();
      assert.deepEqual(await audit(), [], 'symbol');
      await page.evaluate(() => (cbv.setColour('age'), cbv.home()));
      await page.settle();
      assert.deepEqual(await audit(), [], 'colours by history');
      await page.fill('#q', 'lay');
      assert.deepEqual(await audit(), [], 'search');
      await page.evaluate(() => cbv.keys.toggle());
      assert.deepEqual(await audit(), [], 'list of keys');
    }));
}

const KEY = {
  use: 'uses',
  lesser: 'the weaker of two directions',
  out: 'it uses',
  in: 'uses it',
  'kin out': 'it extends',
  'kin in': 'extends it',
};
/** The rows of the key, and what they should be by the colours and dashes that are really drawn. */
const keyOf = async (page) => {
  await page.settle();
  await page.waitForTimeout(160);
  return page.evaluate((words) => {
    const { view } = cbv;
    const { theme } = view;
    const box = document.getElementById('meaning');
    const rows = box.checkVisibility() ? [...box.children].map((e) => e.innerText.trim()) : [];
    const should = new Set();
    for (const a of view.arrows) {
      const own = a.color === theme.out ? 'out' : a.color === theme.in ? 'in' : 'use';
      if (cbv.pair) should.add(a.dashed ? 'implemented by' : 'uses');
      else should.add(words[!a.dashed ? own : own === 'use' ? 'lesser' : `kin ${own}`]);
    }
    const frames = [...box.querySelectorAll('.frame')].map((e) => e.style.color);
    return { rows: rows.sort(), should: [...should].sort(), frames: frames.length, isAbove: box.classList.contains('above') };
  }, KEY);
};

for (const size of ['desktop', 'laptop'])
  test(`${size}: the key says what the arrows on the map stand for, and nothing else`, () =>
    open({ size, colorScheme: size === 'laptop' ? 'dark' : 'light' }, async (page) => {
      const seen = new Set();
      const check = async (what) => {
        const { rows, should, frames } = await keyOf(page);
        assert.deepEqual(rows, should, what);
        for (const r of rows) seen.add(r);
        return frames;
      };
      const pick = (path) => page.evaluate((p) => cbv.select(cbv.graph.files.find((f) => f.path === p)), path);
      await check('the whole map');
      await pick('viewer/calls.js');
      assert.ok((await check('a file')) >= 3, 'its own frame, and those at the other ends');
      await page.evaluate(() => cbv.select(cbv.graph.syms.find((s) => s.name === 'NamesInC')));
      await check('a class that extends another and is extended');
      await page.evaluate(() => cbv.go(cbv.findFolder('src')));
      await check('inside a folder');
      await page.evaluate(() => cbv.home());
      await page.evaluate(() => cbv.select(null));
      await page.evaluate(() => cbv.showArrow(...cbv.root.areaLinks[0]));
      await check('an arrow');
      await page.evaluate(() =>
        cbv.trace(
          cbv.findFolder('viewer'),
          cbv.graph.files.find((f) => f.path === 'viewer/theme.js'),
        ),
      );
      await check('a path');
      await page.evaluate(() => {
        cbv.home();
        cbv.select(null);
        cbv.view.arrowCount = 40;
        cbv.view.redraw();
      });
      await check('many arrows');
      await page.evaluate(() => (cbv.view.arrowCount = 0));
      await page.evaluate(() => cbv.view.redraw());
      await check('none');
      const spot = await centreOf(page, `graph.files.find((f) => f.path === 'viewer/heat.js')`);
      await page.mouse.move(...spot);
      await page.waitForTimeout(200);
      await check('what the pointer rests on');
      for (const text of ['uses', 'it uses', 'uses it', 'it extends']) assert.ok(seen.has(text), `${text} was never needed`);
      await page.evaluate(() => cbv.setColour('age'));
      await pick('viewer/heat.js');
      await check('with colours by history');
      const covers = await page.evaluate(() => {
        const r = (id) => document.getElementById(id).getBoundingClientRect();
        const k = r('meaning');
        const over = (b) => k.left < b.right && b.left < k.right && k.top < b.bottom && b.top < k.bottom;
        return ['layers', 'legend', 'zoom', 'info', 'mini'].filter((id) => over(r(id)));
      });
      assert.deepEqual(covers, []);
    }));

test('p saves what is on the map as a picture, with a line that says what it is, and leaves the page as it was', () =>
  open({ colorScheme: 'dark' }, async (page) => {
    await page.evaluate(() => cbv.select(cbv.graph.files.find((f) => f.path === 'viewer/calls.js')));
    await page.settle();
    const state = () => page.evaluate(() => [cbv.map.width, cbv.view.dpr, cbv.view.canvas === cbv.map, cbv.view.arrows.length]);
    const before = await state();
    for (const how of [() => page.keyboard.press('p'), () => page.click('#picture')]) {
      const [file] = await Promise.all([page.waitForEvent('download'), how()]);
      assert.match(file.suggestedFilename(), /^cbvisual.*\.png$/);
      const bytes = fs.readFileSync(await file.path());
      assert.equal(bytes.toString('latin1', 1, 4), 'PNG');
      const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
      const [w, h] = await page.evaluate(() => [Math.round(cbv.view.cam.w - cbv.covered), Math.round(cbv.view.cam.h)]);
      assert.deepEqual([width, height], [w * 2, (h + 40) * 2]);
    }
    await page.settle();
    assert.deepEqual(await state(), before);
  }));

test('on a narrow window the picture says what the colours mean in a line of its own', () =>
  open({ size: 'phone', hasTouch: true }, async (page) => {
    await page.evaluate(() => cbv.setColour('age'));
    await page.settle();
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => document.getElementById('picture').click()),
    ]);
    const height = fs.readFileSync(await file.path()).readUInt32BE(20);
    const [h, scale] = await page.evaluate(() => [Math.round(cbv.view.cam.h), Math.max(2, cbv.view.dpr)]);
    assert.equal(height, (h + 80) * scale);
  }));

test('the whole map stays whole when a kind of file is switched on, also among neighbours', () =>
  open({}, async (page) => {
    const isWhole = () =>
      page.evaluate(() => {
        const { cam } = cbv.view;
        return cam.get().every((v, i) => Math.abs(v - cam.fit(cbv.root)[i]) < 1e-6 * Math.max(1, Math.abs(v)));
      });
    for (const only of [false, true]) {
      if (only) await page.evaluate(() => cbv.isolate(cbv.nodeAt('src/scan.js')));
      await page.evaluate(() => cbv.view.cam.set(cbv.view.cam.fit(cbv.root)));
      const before = await page.evaluate(() => cbv.root.count);
      await page.evaluate(() => cbv.setClass(1, !cbv.shown[1]));
      assert.notEqual(await page.evaluate(() => cbv.root.count), before);
      assert.ok(await isWhole(), only ? 'among neighbours' : 'the whole repository');
    }
  }));

test('the overview names folders in a circle and, when asked, what nothing names', () =>
  open({}, async (page) => {
    const ask = page.getByText('Find functions that nothing names');
    await ask.click();
    assert.equal(await ask.count(), 0);
    assert.match(await page.innerText('#card'), /Named nowhere else|Every function is named somewhere/);
  }));
