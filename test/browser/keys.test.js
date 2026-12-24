// The keyboard from box to box, what a screen reader is told, the list of keys, and the small map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { maps } from './helpers.js';

const open = maps();
const picked = (page) => page.evaluate(() => cbv.view.selected && cbv.addressOf(cbv.view.selected));
const focused = (page) => page.evaluate(() => document.activeElement.id);
const press = async (page, ...keys) => {
  for (const k of keys) await page.keyboard.press(k);
  await page.settle();
};

test('Enter goes in, Tab goes along, Backspace goes out, and a listener hears where', () =>
  open({}, async (page) => {
    const kids = await page.evaluate(() => cbv.root.kids.map((k) => k.path));
    await press(page, 'Enter');
    assert.equal(await picked(page), kids[0]);
    assert.match(await page.textContent('#say'), new RegExp(`^(Folder|File) .*, 1 of ${kids.length}$`));
    await press(page, 'Tab', 'Tab');
    assert.equal(await picked(page), kids[2]);
    await press(page, 'Shift+Tab');
    assert.equal(await picked(page), kids[1]);
    // Down to a function, and up again.
    await page.evaluate(() => cbv.select(cbv.graph.files.find((f) => f.path === 'viewer/camera.js')));
    await press(page, 'Enter');
    assert.ok(await page.evaluate(() => cbv.keys.isAt(cbv.view.selected)));
    await press(page, 'Enter');
    const first = await picked(page);
    assert.match(first, /^viewer\/camera\.js:/);
    await press(page, 'Tab');
    assert.notEqual(await picked(page), first);
    const seen = await page.evaluate(() => cbv.sees(cbv.view.selected));
    assert.ok(seen, 'what is selected is in view');
    await press(page, 'Backspace');
    assert.equal(await picked(page), 'viewer/camera.js');
    await press(page, 'Backspace', 'Backspace');
    assert.equal(await picked(page), null);
    assert.ok(await page.evaluate(() => cbv.isWhole()));
    await page.evaluate(() => cbv.setLanguage('zh'));
    await press(page, 'Enter');
    assert.match(await page.textContent('#say'), /第 1 個/);
  }));

test('every box can be reached with the keyboard, and Tab never gets stuck on the map', () =>
  open({}, async (page) => {
    const missed = await page.evaluate(() => {
      const { keys, root, graph } = cbv;
      const reached = new Set();
      const visit = (n) => {
        cbv.select(n);
        keys.enter(); // goes there
        keys.enter(); // and in
        if (cbv.view.selected === n) return;
        const row = [cbv.view.selected];
        while (keys.step(1)) row.push(cbv.view.selected);
        for (const x of row) reached.add(x);
        row.forEach(visit);
      };
      visit(root.kids[0].parent.kids.find((k) => k.path === 'viewer'));
      const all = [...graph.files, ...graph.syms].filter((n) => (n.file || n).path.startsWith('viewer/') && (n.file || n).parent);
      return all.filter((n) => !reached.has(n)).map((n) => cbv.addressOf(n));
    });
    assert.deepEqual(missed, []);
    await page.evaluate(() => {
      document.getElementById('map').focus();
      cbv.select(cbv.root.kids.at(-1));
    });
    await press(page, 'Tab');
    assert.notEqual(await focused(page), 'map', 'after the last box');
    await page.focus('#map');
    await press(page, 'Enter', 'Escape', 'Tab');
    assert.notEqual(await focused(page), 'map', 'with nothing selected');
    // Keys belong to a control that has the focus.
    await page.focus('#zin');
    const before = await picked(page);
    await press(page, 'Backspace');
    assert.equal(await picked(page), before);
  }));

test('a question mark lists the keys, in both languages, and the map holds still meanwhile', () =>
  open({ size: 'laptop' }, async (page) => {
    const view = () => page.evaluate(() => cbv.view.cam.get().join());
    const before = await view();
    for (const language of ['en', 'zh']) {
      await page.evaluate((l) => cbv.setLanguage(l), language);
      await press(page, '?');
      assert.ok(await page.isVisible('#keys'));
      const box = await page.evaluate(() => {
        const e = document.getElementById('keys');
        return [e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth, e.querySelectorAll('dt').length];
      });
      assert.deepEqual(box.slice(0, 2), [0, 0], 'fits');
      assert.ok(box[2] >= 10);
      await press(page, 'ArrowLeft', '+');
      assert.equal(await view(), before);
      await press(page, language === 'en' ? 'Escape' : '?');
      assert.ok(await page.isHidden('#keys'));
    }
    await page.click('#help');
    await page.click('#keys button');
    assert.ok(await page.isHidden('#keys'));
  }));

test('the small map appears deep inside, shows where, and leads elsewhere', () =>
  open({}, async (page) => {
    assert.ok(await page.isHidden('#mini'));
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize')));
    await page.settle();
    assert.ok(await page.isVisible('#mini'));
    const box = await page.locator('#mini').boundingBox();
    const middle = () =>
      page.evaluate(() => {
        const { cam } = cbv.view;
        const [x, y] = cam.at(...cam.middle());
        return [(x - cbv.root.x) / cbv.root.w, (y - cbv.root.y) / cbv.root.h];
      });
    const near = ([x, y], [a, b]) => Math.hypot(x - a, y - b) < 0.03;
    const scale = await page.evaluate(() => cbv.view.cam.k);
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75);
    await page.settle();
    assert.ok(near(await middle(), [0.25, 0.75]), `${await middle()}`);
    assert.equal(await page.evaluate(() => cbv.view.cam.k), scale, 'as close as before');
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.75);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4, { steps: 4 });
    await page.settle();
    assert.ok(near(await middle(), [0.6, 0.4]), `${await middle()}`);
    await page.mouse.up();
    // Its frame is where the view is: light or dark, the ring stands out from what is around it.
    for (const mode of ['light', 'dark']) {
      await page.evaluate((m) => cbv.setMode(m), mode);
      await page.settle();
      const colours = await page.evaluate(() => {
        const c = document.getElementById('mini');
        const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        return new Set(Array.from({ length: data.length / 4 }, (_, i) => data.slice(4 * i, 4 * i + 3).join())).size;
      });
      assert.ok(colours > 4, `${mode}: ${colours} colours`);
    }
    await page.evaluate(() => cbv.home());
    await page.settle();
    assert.ok(await page.isHidden('#mini'));
  }));

test('text of a repository cannot run, even if it became markup', () =>
  open({}, async (page) => {
    page.removeAllListeners('console'); // the browser says what it refused
    const refused = await page.evaluate(async () => {
      const said = [];
      document.addEventListener('securitypolicyviolation', (e) => said.push(e.effectiveDirective));
      const box = document.createElement('div');
      document.body.append(box);
      box.innerHTML = '<img src="https://example.invalid/x" onerror="self.ran = 1"><b onclick="self.ran = 1">x</b>';
      box.querySelector('b').click();
      const script = document.createElement('script');
      script.textContent = 'self.ran = 1';
      box.append(script);
      await fetch('https://example.invalid/').catch(() => {});
      await new Promise((done) => setTimeout(done, 100));
      return { ran: self.ran, said: [...new Set(said)].sort() };
    });
    assert.deepEqual(refused, { ran: undefined, said: ['connect-src', 'img-src', 'script-src-attr', 'script-src-elem'] });
  }));
