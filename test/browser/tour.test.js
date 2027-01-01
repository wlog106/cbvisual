// Being shown around: the card with its words, and that what it speaks of can be seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { SIZES, maps } from './helpers.js';

const open = maps();
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

/** What of the map is covered by the controls, where the card is, and where the things are that this stop is about. */
const look = (page) =>
  page.evaluate(() => {
    const rect = (e) => {
      const r = e.getBoundingClientRect();
      return { name: e.id, x: r.x, y: r.y, r: r.right, b: r.bottom };
    };
    const { view, pair, tour } = cbv;
    const nodes = pair?.steps ? pair.steps.map((s) => s.node) : [view.selected || cbv.root];
    return {
      key: tour.stops[tour.at]?.key,
      card: rect(document.getElementById('tour')),
      others: ['bar', 'find', 'info', 'layers', 'legend', 'meaning', 'zoom', 'mini', 'peek']
        .map((id) => document.getElementById(id))
        .filter((e) => e.checkVisibility({ visibilityProperty: true }))
        .map(rect),
      about: nodes.map((n) => {
        const r = view.cam.rect(n);
        return { x: r.x, y: r.y, r: r.x + r.w, b: r.y + r.h };
      }),
      text: document.getElementById('tour').innerText,
      inset: view.cam.inset,
    };
  });
const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.x, b.x) > 0.5 && Math.min(a.b, b.b) - Math.max(a.y, b.y) > 0.5;

for (const [size, [width, height]] of Object.entries(SIZES))
  test(`${size}: through all stops, with the card clear of everything else and the thing in sight`, () =>
    open({ size, colorScheme: size.length % 2 ? 'light' : 'dark' }, async (page) => {
      for (const language of ['en', 'zh']) {
        await page.evaluate((l) => cbv.setLanguage(l), language);
        await page.keyboard.press('t');
        const count = await page.evaluate(() => cbv.tour.stops.length);
        assert.ok(count >= 6, `${count} stops`);
        for (let i = 0; i < count; i++) {
          await page.settle();
          const { key, card, others, about, inset } = await look(page);
          const where = `${language} ${key}`;
          assert.ok(card.x >= 0 && card.y >= 0 && card.r <= width && card.b <= height, `${where}: the card leaves the screen`);
          for (const o of others) assert.ok(!overlap(card, o), `${where}: the card covers ${o.name}`);
          const free = { x: 0, y: inset.t, r: width - inset.r, b: card.y };
          for (const a of about) assert.ok(overlap(a, free), `${where}: nothing to be seen of what it is about`);
          await page.click('#tour .next');
        }
        assert.equal(await page.isVisible('#tour'), false, 'after the last one it is over');
      }
    }));

test('begun from the panel, left with Escape, and undone with one step back', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.findFolder('viewer')));
    await page.evaluate(() => cbv.home());
    const at = () => page.evaluate(() => cbv.view.cam.get().map((v) => Math.round(v * 100) / 100));
    await page.settle();
    const before = await at();
    await page.click('#card .tour');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'next');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowLeft');
    assert.match(await page.innerText('#tour h2'), /3 of \d/);
    await page.keyboard.press('ArrowRight');
    assert.match(await page.innerText('#tour h2'), /4 of \d/);
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#tour'), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'map');
    await page.click('#back');
    await page.settle();
    assert.deepEqual(await at(), before);
    await page.waitForSelector('#card .tour');
  }));

test('the tour goes on after a change of language, of what is shown and of the window', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.isolate(cbv.findFolder('tools')));
    await page.keyboard.press('t');
    assert.equal(await page.isVisible('#only'), false, 'it shows everything');
    await page.click('#tour .next');
    await page.evaluate(() => cbv.setLanguage('zh'));
    assert.match(await page.innerText('#tour'), /第 2 個/);
    await page.evaluate(() => cbv.setClass(1, true));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.settle();
    const count = await page.evaluate(() => cbv.tour.stops.length);
    for (let i = 1; i < count; i++) {
      const { card, about } = await look(page);
      for (const a of about) assert.ok(a.b > 0 && a.y < card.y && a.r > 0 && a.x < 390);
      await page.click('#tour .next');
      await page.settle();
    }
    assert.equal(await page.isVisible('#tour'), false);
  }));

for (const colorScheme of ['light', 'dark'])
  test(`${colorScheme}: no accessibility violations on the way`, () =>
    open({ colorScheme, bypassCSP: true }, async (page) => {
      await page.keyboard.press('t');
      await page.addScriptTag({ content: AXE });
      for (let i = 0; i < 3; i++) {
        const { violations } = await page.evaluate(() => self.axe.run(document.getElementById('tour')));
        assert.deepEqual(
          violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' ')}`),
          [],
        );
        await page.click('#tour .next');
      }
    }));
