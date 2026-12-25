// The panels and controls around the map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { SIZES, maps } from './helpers.js';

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
    const seen = (e) => e.getClientRects().length > 0;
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

test('a small key says what the arrows and frames on the map stand for', () =>
  open({}, async (page) => {
    const says = () =>
      page.evaluate(() => {
        const box = document.getElementById('meaning');
        return box.checkVisibility() ? [...box.children].map((e) => e.innerText.trim()) : null;
      });
    const all = await says();
    assert.equal(all[0], 'uses');
    const { used, alone } = await page.evaluate(() => {
      const ties = (f) => f.parent && cbv.relations(f);
      const has = (f, out, into) => ties(f) && ties(f).out.length > 0 === out && ties(f).in.length > 0 === into;
      return {
        used: cbv.graph.files.find((f) => has(f, true, true))?.path,
        alone: cbv.graph.files.find((f) => has(f, false, false))?.path,
      };
    });
    const pick = (path) => page.evaluate((p) => cbv.select(cbv.graph.files.find((f) => f.path === p)), path);
    await pick(used);
    assert.deepEqual((await says()).slice(0, 2), ['what it uses', 'what uses it']);
    // The colours are those on the map, in both themes.
    for (const mode of ['light', 'dark']) {
      await page.evaluate((m) => cbv.setMode(m), mode);
      const [shown, drawn] = await page.evaluate(() => {
        const colour = (c) => Object.assign(document.createElement('i'), { style: `color:${c}` }).style.color;
        const { out, in: into } = cbv.view.theme;
        return [[...document.querySelectorAll('#meaning i')].slice(0, 2).map((e) => e.style.color), [out, into].map(colour)];
      });
      assert.deepEqual(shown, drawn);
    }
    if (alone) {
      await pick(alone);
      assert.equal(await says(), null);
    }
    await page.evaluate(() => cbv.setLanguage('zh'));
    await pick(used);
    assert.deepEqual((await says()).slice(0, 2), ['它用到的', '用到它的']);
    await page.setViewportSize({ width: 700, height: 800 });
    assert.equal(await says(), null, 'no room');
  }));
