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
    assert.equal(await picked(page), 'viewer', 'the folder one came from');
    assert.ok(await page.evaluate(() => cbv.isWhole()));
    await page.evaluate(() => cbv.setLanguage('zh'));
    await press(page, 'Enter');
    assert.match(await page.textContent('#say'), /資料夾 viewer.*第 \d+ 個/);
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

test('a small map that appears under the mouse lets clicks through until the mouse has left it', () =>
  open({}, async (page) => {
    const place = () => page.evaluate(() => [cbv.view.cam.x, cbv.view.cam.y, cbv.view.cam.k].map((v) => v.toFixed(3)).join());
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize')));
    await page.settle();
    const box = await page.locator('#mini').boundingBox();
    const spot = [box.x + box.width * 0.3, box.y + box.height * 0.3];
    await page.keyboard.press('0');
    await page.mouse.move(...spot);
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize')));
    await page.settle();
    assert.ok(await page.isVisible('#mini'));
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).id, spot), 'map');
    await page.mouse.move(box.x - 30, box.y - 30);
    await page.mouse.move(...spot);
    const before = await place();
    await page.mouse.click(...spot);
    await page.settle();
    assert.notEqual(await place(), before, 'now it is used');
  }));

test('the small map does not lie on a box that one flew to, until one moves or asks for it', () =>
  open({}, async (page) => {
    const small = ['viewer', 'src/lang', 'src/lang/csharp.js'];
    for (const path of small) {
      await page.evaluate((p) => cbv.go(cbv.nodeAt(p)), path);
      await page.settle();
      assert.ok(await page.isHidden('#mini'), path);
    }
    await page.focus('#map');
    await press(page, 'm');
    assert.ok(await page.isVisible('#mini'), 'asked for');
    await page.evaluate(() => cbv.go(cbv.nodeAt('src/lang/java.js')));
    await page.settle();
    assert.ok(await page.isHidden('#mini'));
    await press(page, 'ArrowLeft');
    assert.ok(await page.isVisible('#mini'), 'one has moved on');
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
    await page.waitForTimeout(400); // a click right after it appeared was meant for the map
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

test('to the panel and back without losing the box, and a ring around what has the focus', () =>
  open({}, async (page) => {
    const ring = () => page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
    await press(page, 'Tab');
    assert.deepEqual([await focused(page), await ring()], ['map', 'solid']);
    await page.evaluate(() => cbv.select(cbv.graph.files.find((f) => f.path === 'viewer/camera.js')));
    await press(page, 'i');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'camera.js');
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineWidth), '2px');
    await press(page, 'm', 'M');
    await press(page, 'Tab');
    assert.match(await page.evaluate(() => document.activeElement.textContent), /Find a path/);
    await press(page, 'Escape');
    assert.deepEqual([await focused(page), await picked(page)], ['map', 'viewer/camera.js']);
    await press(page, 'Escape');
    assert.equal(await picked(page), null);
  }));

test('Enter where there is nothing inside changes nothing, and history stays', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'smooth')));
    await page.settle();
    const past = () => page.evaluate(() => cbv.journey.past.length);
    const before = await past();
    await press(page, 'Enter', 'Enter');
    assert.equal(await past(), before);
    await press(page, 'Escape', 'Enter');
    assert.notEqual(await picked(page), null, 'with nothing selected, the place one is in');
  }));

test('what is spoken is news, in the right language, also for paths and arrows', () =>
  open({}, async (page) => {
    const said = () => page.textContent('#say');
    await page.evaluate(() => {
      self.times = 0;
      new MutationObserver(() => self.times++).observe(document.getElementById('say'), { childList: true });
      cbv.select(cbv.graph.files.find((f) => f.path === 'src/parse.js'));
    });
    const first = await said();
    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) cbv.update(cbv.graph.model);
    });
    assert.deepEqual([await said(), await page.evaluate(() => self.times)], [first, 1], 'an update without news');
    await page.evaluate(() => cbv.setClass(1, true));
    assert.notEqual(await said(), first, 'tests use it as well');
    await page.evaluate(() => cbv.setLanguage('zh'));
    assert.match(await said(), /^檔案 parse\.js/);
    await page.evaluate(() => {
      const file = (p) => cbv.graph.files.find((f) => f.path === p);
      cbv.setLanguage('en');
      cbv.trace(file('bin/cbvisual.js'), file('src/parse.js'));
    });
    assert.match(await said(), /^How cbvisual\.js reaches parse\.js, \d+ steps$/);
    await page.evaluate(() => cbv.trace(cbv.pair.to, cbv.pair.from));
    assert.match(await said(), /^No chain of calls or types leads from parse\.js to cbvisual\.js/);
    await page.evaluate(() => cbv.showArrow(...cbv.root.areaLinks[0]));
    assert.match(await said(), /references? from/);
  }));

for (const size of ['desktop', 'laptop', 'edge']) {
  test(`${size}: stepping through a file, each name can be seen and stands in the breadcrumbs`, () =>
    open({ size }, async (page) => {
      const bad = await page.evaluate(async () => {
        const out = [];
        const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        cbv.go(cbv.graph.files.find((f) => f.path === 'viewer/panel.js'));
        cbv.keys.enter();
        do {
          await frame();
          const n = cbv.view.selected;
          const r = cbv.view.cam.rect(n);
          const m = cbv.minimap.rect;
          const across = m ? Math.min(r.x + r.w, m.right) - Math.max(r.x, m.left) : 0;
          const down = m ? Math.min(r.y + r.h, m.bottom) - Math.max(r.y, m.top) : 0;
          if (across > 0 && down > 0 && across * down > 0.4 * r.w * r.h) out.push(`${n.name} is under the small map`);
          if (r.h < 8 || !cbv.sees(n)) out.push(`${n.name} cannot be seen`);
          const crumb = document.querySelector('#crumbs button:last-child');
          if (!crumb.textContent.endsWith(n.name)) out.push(`${n.name} is called ${crumb.textContent}`);
          if (crumb.scrollWidth > crumb.clientWidth + 1 && document.querySelectorAll('#crumbs button').length > 1)
            out.push(`${n.name} is cut although there are other names to leave out`);
        } while (cbv.keys.step(1));
        return out;
      });
      assert.deepEqual(bad, []);
    }));
}

test('the small map is in nobody’s way: wheel, double-click, search results, a shaky click', () =>
  open({}, async (page) => {
    // Zoom in where it is going to appear.
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize')));
    await page.settle();
    const { x, y, width, height } = await page.locator('#mini').boundingBox();
    const [px, py] = [x + width / 2, y + height / 2];
    await page.evaluate(() => cbv.home());
    await page.settle();
    const scale = () => page.evaluate(() => cbv.view.cam.k);
    await page.mouse.move(px, py);
    const start = await scale();
    for (let i = 0; i < 14; i++) await page.mouse.wheel(0, -100);
    await page.settle();
    assert.ok(await page.isVisible('#mini'));
    await page.mouse.wheel(0, -20);
    await page.waitForTimeout(250);
    assert.ok(await page.isHidden('#tip'), 'nothing is said about what lies behind the small map');
    assert.ok((await scale()) > start * 6, `${(await scale()) / start} times closer`);
    // It has only just appeared: a second click there was meant for the map.
    await page.evaluate(() => cbv.home());
    await page.settle();
    const jumps = await page.evaluate(
      ([cx, cy]) => {
        cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize'));
        cbv.view.cam.land();
        cbv.minimap.update();
        const before = cbv.journey.past.length;
        const at = { clientX: cx, clientY: cy, pointerId: 1, button: 0, bubbles: true };
        document.getElementById('mini').dispatchEvent(new PointerEvent('pointerdown', at));
        return cbv.journey.past.length - before;
      },
      [px, py],
    );
    assert.equal(jumps, 0);
    for (const viewport of [
      { width: 1440, height: 600 },
      { width: 1024, height: 768 },
      { width: 861, height: 700 },
    ]) {
      await page.setViewportSize(viewport);
      await page.fill('#q', 'e');
      await page.settle();
      const covered = await page.evaluate(
        () =>
          [...document.querySelectorAll('#hits .row')].filter((row) => {
            const r = row.getBoundingClientRect();
            const list = document.getElementById('hits').getBoundingClientRect();
            return r.bottom < list.bottom && !row.contains(document.elementFromPoint(r.right - 20, (r.top + r.bottom) / 2));
          }).length,
      );
      assert.equal(covered, 0, JSON.stringify(viewport));
      await page.keyboard.press('Escape');
    }
    await page.focus('#map');
    await press(page, 'm');
    assert.ok(await page.isHidden('#mini'));
    await page.start();
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'tokenize')));
    await page.settle();
    assert.ok(await page.isHidden('#mini'), 'the choice is kept');
    await press(page, 'm');
    assert.ok(await page.isVisible('#mini'));
  }));
