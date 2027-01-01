// Using the map the way a person does: mouse, keyboard, touch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { centreOf, maps } from './helpers.js';

const open = maps();
const FILE = (path) => `graph.files.find((f) => f.path === '${path}')`;
const state = (page) =>
  page.evaluate(() => {
    const { view } = cbv;
    const s = view.selected;
    return {
      selected: s && (s.path || s.name),
      k: view.cam.k,
      title: document.querySelector('#card h1').textContent,
      crumbs: document.getElementById('crumbs').innerText.replace(/\s+/g, ''),
    };
  });

test('the wheel goes from the whole map to readable text and back', () =>
  open({}, async (page) => {
    const [x, y] = await centreOf(page, FILE('src/lang/go.js'));
    await page.mouse.move(x, y);
    const height = () => page.evaluate(() => cbv.view.cam.lineHeight(cbv.graph.files.find((f) => f.path === 'src/lang/go.js')));
    const start = await height();
    assert.ok(start < 4);
    for (let i = 0; i < 40 && (await height()) < 18; i++) {
      await page.mouse.wheel(0, -120);
      await page.settle();
    }
    assert.ok((await height()) >= 18, 'the text can be read');
    assert.match((await state(page)).crumbs, /cbvisual\/src\/lang\/go\.js/);
    for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 120);
    await page.settle();
    assert.ok((await height()) <= start, 'and the way back is open');
  }));

test('click selects, double-click goes in, Escape lets go', () =>
  open({}, async (page) => {
    // A file, for a folder may fill nearly all of the map as this repository grows, and then there is little to go in.
    const [x, y] = await centreOf(page, FILE('viewer/camera.js'));
    await page.mouse.click(x, y);
    const first = await state(page);
    assert.match(await page.evaluate(() => (cbv.view.selected.file || cbv.view.selected).path), /^viewer\/camera/);
    assert.ok(first.title.endsWith(first.selected.split('/').pop()), `${first.title} is about ${first.selected}`);
    await page.waitForTimeout(400);
    await page.mouse.dblclick(x, y);
    await page.settle();
    assert.ok((await state(page)).k > first.k * 1.3, 'came closer');
    await page.keyboard.press('Escape');
    assert.equal((await state(page)).selected, null);
    await page.keyboard.press('0');
    await page.settle();
    assert.ok(Math.abs((await state(page)).k / first.k - 1) < 0.01, 'whole map again');
  }));

test('dragging moves the map and selects nothing', () =>
  open({}, async (page) => {
    const [x, y] = await centreOf(page, FILE('viewer/render.js'));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 40, { steps: 5 });
    await page.mouse.up();
    await page.settle();
    const [x2, y2] = await centreOf(page, FILE('viewer/render.js'));
    assert.ok(Math.hypot(x2 - x - 60, y2 - y - 40) < 1.5, 'the map follows the hand');
    assert.equal((await state(page)).selected, null);
  }));

test('a name in the text leads to its definition, and back leads back', () =>
  open({}, async (page) => {
    // From a use of tokenize in render.js to its definition in highlight.js.
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'drawText')));
    await page.settle();
    const spot = await page.evaluate(() => {
      const f = cbv.graph.files.find((x) => x.path === 'viewer/render.js');
      const line = f.src.split('\n').findIndex((l) => l.includes('tokenize(f)'));
      const column = f.src.split('\n')[line].indexOf('tokenize') + 3;
      const { cam } = cbv.view;
      const t = f.text;
      const c = Math.floor(line / t.per);
      const em = t.em * cam.k;
      return [
        cam.sx(t.x + c * t.colW) + (t.gutter + column) * em * 0.6,
        cam.sy(t.y) + (line - c * t.per + 0.5) * cam.lineHeight(f),
      ];
    });
    await page.mouse.move(...spot);
    await page.waitForFunction(() => !document.getElementById('tip').hidden);
    assert.match(await page.innerText('#tip'), /tokenize[\s\S]*Go to definition: viewer\/highlight\.js:\d+/);
    await page.mouse.click(...spot);
    await page.settle();
    assert.deepEqual(
      [(await state(page)).selected, await page.evaluate(() => cbv.view.selected.file.path)],
      ['tokenize', 'viewer/highlight.js'],
    );
    await page.click('#back');
    await page.settle();
    assert.equal((await state(page)).selected, 'drawText');
    await page.click('#forward');
    assert.equal((await state(page)).selected, 'tokenize');
  }));

test('search by keyboard', () =>
  open({}, async (page) => {
    await page.keyboard.press('/');
    await page.keyboard.type('camera.zoomat');
    assert.match(await page.innerText('#hits .row[aria-selected=true]'), /Camera\.zoomAt/);
    await page.keyboard.press('Enter');
    await page.settle();
    assert.equal((await state(page)).title, 'Camera.zoomAt');
    assert.equal(await page.isVisible('#hits'), false);
    await page.keyboard.press('/');
    await page.keyboard.type('zq'.repeat(5)); // written out, this very file would hold it
    assert.match(await page.innerText('#hits'), /Nothing matches/);
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#q'), '');
  }));

test('search finds text as well, and leads to the line', () =>
  open({}, async (page) => {
    await page.keyboard.press('/');
    await page.keyboard.type('"what passes under the pointer on the way');
    await page.waitForSelector('#hits .row');
    assert.match(await page.innerText('#hits .title'), /^In the text: 2 lines in 2 files$/i);
    assert.match(await page.innerText('#hits .row[aria-selected=true] mark'), /what passes under/i);
    await page.keyboard.press('Enter');
    await page.settle();
    const at = await page.evaluate(() => [cbv.view.mark?.file.path, cbv.view.mark?.line, cbv.view.reading > 0.5]);
    const line = await page.evaluate(() => {
      const { file, line: l } = cbv.view.mark;
      return file.src.split('\n')[l];
    });
    assert.deepEqual([at[0], at[2]], ['viewer/input.js', true]);
    assert.match(line, /What passes under the pointer/);
    // Letters that are only scattered over names come after lines that have them together.
    await page.keyboard.press('/');
    await page.keyboard.type('the free space behind');
    assert.ok(await page.locator('#hits mark').count());
  }));

test('names do not hide what was found in the text, and there is more of both', () =>
  open({}, async (page) => {
    const rows = () => page.locator('#hits .row').count();
    await page.keyboard.press('/');
    await page.keyboard.type('name');
    const title = await page.locator('#hits .title').boundingBox();
    const list = await page.locator('#hits').boundingBox();
    assert.ok(title.y + title.height < list.y + list.height, 'the text is in sight at once');
    const before = await rows();
    await page.getByText(/^[\d,]+ more names$/).click();
    const names = await rows();
    assert.ok(names > before + 5);
    await page.getByText(/^[\d,]+ more lines$/).click();
    assert.ok((await rows()) > names + 20);
    // By keyboard as well.
    await page.fill('#q', 'names');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
    assert.match(await page.innerText('#hits .row[aria-selected=true]'), /more names/);
    await page.keyboard.press('Enter');
    assert.ok((await rows()) > before);
    await page.fill('#q', '"if');
    assert.match(await page.innerText('#hits'), /at least 3 letters/);
  }));

test('a function that goes on in the next column says so, and one reads on there', () =>
  open({}, async (page) => {
    // The longest there is, whatever it is called.
    const { l0, l1, per } = await page.evaluate(() => {
      const spans = (s) => Math.floor(s.l1 / s.file.text.per) - Math.floor(s.l0 / s.file.text.per);
      const s = cbv.graph.syms.filter((x) => x.file.parent && x.kind !== 'class').sort((a, b) => spans(b) - spans(a))[0];
      cbv.go(s);
      return { l0: s.l0, l1: s.l1, per: s.file.text.per };
    });
    assert.ok(Math.floor(l1 / per) > Math.floor(l0 / per));
    const next = (Math.floor(l0 / per) + 1) * per;
    const turns = () => page.evaluate(() => cbv.view.turns.map(({ text, line, isFoot, x, y }) => ({ text, line, isFoot, x, y })));
    const pageTo = async (key, isFoot) => {
      for (let i = 0; i < 30; i++) {
        await page.settle();
        const turn = (await turns()).find((t) => t.isFoot === isFoot);
        if (turn) return turn;
        await page.keyboard.press(key);
      }
      throw new Error('never came to the end of the column');
    };
    const foot = await pageTo('PageDown', true);
    assert.equal(foot.line, next);
    assert.match(foot.text, /^Goes on at line [\d,]+ →$/);
    const seen = (line) =>
      page.evaluate((l) => {
        const { cam, selected: s } = cbv.view;
        const { text } = s.file;
        const y = cam.sy(text.y) + (l % text.per) * cam.lineHeight(s.file);
        const x = cam.sx(text.x + Math.floor(l / text.per) * text.colW);
        return y >= cam.inset.t - 1 && y < cam.h && x > -20 && x < 300;
      }, line);
    await page.mouse.click(foot.x + 6, foot.y + 6);
    await page.settle();
    assert.ok(await seen(next), 'the first line of the next column is in view');
    const head = (await turns()).find((t) => !t.isFoot);
    assert.equal(head.line, next - 1);
    await page.waitForTimeout(360);
    await page.keyboard.press('PageUp');
    await page.settle();
    assert.ok(await seen(next - 1), 'and Page Up leads back');
  }));

test('Page Down and Page Up go through all columns of a function, and no column twice', () =>
  open({}, async (page) => {
    await page.click('#fold');
    const columns = await page.evaluate(() => {
      const columnsOf = (s) => Math.floor(s.l1 / s.file.text.per) - Math.floor(s.l0 / s.file.text.per) + 1;
      const s = cbv.graph.syms.filter((x) => x.file.parent).sort((a, b) => columnsOf(b) - columnsOf(a))[0];
      self.column = () => {
        const { cam } = cbv.view;
        const { text } = s.file;
        return Math.floor((cam.at(...cam.middle())[0] - text.x) / text.colW) - Math.floor(s.l0 / text.per);
      };
      cbv.go(s);
      return columnsOf(s);
    });
    assert.ok(columns > 2, `only ${columns}`);
    for (const px of [18, 10])
      for (const [key, last] of [
        ['PageDown', columns - 1],
        ['PageUp', 0],
      ]) {
        // prettier-ignore
        const been = [];
        await page.evaluate((size) => {
          const { cam, selected: s } = cbv.view;
          const [x, y] = cam.get();
          cam.set([x, y, (size / cam.lineHeight(s.file)) * cam.k]);
          cbv.view.redraw();
        }, px);
        for (let i = 0; i < 60 && been.at(-1) !== last; i++) {
          await page.settle();
          const at = await page.evaluate(() => self.column());
          if (at !== been.at(-1)) been.push(at);
          await page.keyboard.press(key);
        }
        const all = Array.from({ length: columns }, (_, i) => (last ? i : columns - 1 - i));
        assert.deepEqual(been, all, `${key}, lines ${px} px high`);
      }
  }));

test('where no path leads there, the one back is shown', () =>
  open({}, async (page) => {
    await page.evaluate(() => {
      const file = (path) => cbv.graph.files.find((f) => f.path === path);
      cbv.trace(file('viewer/theme.js'), file('viewer/main.js'));
    });
    assert.match(await page.innerText('#card'), /No chain .* But main\.js leads to theme\.js:/);
    assert.ok(await page.locator('.steps .row').count());
  }));

test('what a function calls can be read in order, and unfolded', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'draw' && s.file.path === 'viewer/render.js')));
    await page.settle();
    await page.click('.order button:has-text("In order")');
    const lines = () =>
      page.evaluate(() => [...document.querySelectorAll('.at')].map((e) => Number(e.innerText.replace(',', ''))));
    const first = await lines();
    assert.ok(first.length > 5);
    assert.deepEqual(
      first,
      first.toSorted((a, b) => a - b),
    );
    const { selected } = await state(page);
    await page.locator('.unfold').first().click();
    assert.ok((await lines()).length > first.length);
    assert.equal((await state(page)).selected, selected, 'one is still where one was');
    await page.locator('.unfold').first().click();
    assert.deepEqual(await lines(), first);
    // The number leads to the line, and the choice is kept.
    await page.locator('.at').nth(2).click();
    await page.settle();
    assert.equal(await page.evaluate(() => cbv.view.mark.line + 1), first[2]);
  }));

test('a click on the way somewhere arrives there, and keys read on after a link in the panel', () =>
  open({ reducedMotion: 'no-preference' }, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'drawText')));
    await page.waitForTimeout(120);
    assert.ok(await page.evaluate(() => Boolean(cbv.view.cam.trip)));
    const goal = await page.evaluate(() => cbv.view.cam.goal());
    await page.mouse.click(500, 450);
    const [trip, at] = await page.evaluate(() => [cbv.view.cam.trip, cbv.view.cam.goal()]);
    assert.equal(trip, null);
    at.forEach((x, i) => assert.ok(Math.abs(x - goal[i]) < 1e-6 * Math.abs(goal[i]), `${at} is not ${goal}`));
    assert.equal((await state(page)).selected, 'drawText');
    await page.locator('#card .row').first().click();
    await page.evaluate(() => cbv.view.cam.land());
    await page.locator('#card h1').focus();
    const y = await page.evaluate(() => cbv.view.cam.goal()[1]);
    await page.keyboard.press('PageDown');
    assert.ok((await page.evaluate(() => cbv.view.cam.goal()[1])) > y);
  }));

test('kinds of files can be switched on and off, but never all off', () =>
  open({}, async (page) => {
    const files = () => page.evaluate(() => cbv.root.count);
    const before = await files();
    await page.click('#layers label:has(#show-test)');
    const more = await files();
    assert.ok(more > before);
    await page.click('#layers label:has(#show-test)');
    assert.equal(await files(), before);
    for (const c of ['code', 'generated', 'docs'])
      if (await page.locator(`#show-${c}:checked`).count()) await page.click(`#layers label:has(#show-${c})`);
    assert.ok((await files()) > 0);
    assert.equal(await page.locator('#layers input:checked').count(), 1);
    // Going to something hidden switches its kind on.
    await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'test/scan.test.js')));
    assert.equal(await page.isChecked('#show-test'), true);
  }));

test('touch: pinch zooms around the fingers, a tap selects', () =>
  open({ size: 'phone', hasTouch: true, isMobile: true }, async (page) => {
    await page.evaluate(() => (cbv.view.arrowCount = 0)); // or an arrow may lie where the finger comes down
    const [x, y] = await centreOf(page, FILE('viewer/render.js'));
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, points) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([px, py], id) => ({ x: px, y: py, id })) });
    const before = await state(page);
    await touch('touchStart', [
      [x - 20, y],
      [x + 20, y],
    ]);
    for (let d = 20; d <= 100; d += 10)
      await touch('touchMove', [
        [x - d, y],
        [x + d, y],
      ]);
    await touch('touchEnd', []);
    await page.settle();
    const [x2, y2] = await centreOf(page, FILE('viewer/render.js'));
    assert.ok(Math.abs((await state(page)).k / before.k - 5) < 0.3, 'five times as wide apart is five times as close');
    assert.ok(Math.hypot(x2 - x, y2 - y) < 6, 'the spot between the fingers stays');
    assert.equal((await state(page)).selected, null);
    await page.touchscreen.tap(x, y);
    assert.ok((await state(page)).selected);
  }));

test('a path from one thing to another: asked in the panel, answered by search or on the map', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'drawText')));
    await page.click('.actions button');
    assert.match(await page.getAttribute('#q', 'placeholder'), /from drawText/);
    await page.keyboard.type('isWide');
    await page.keyboard.press('Enter');
    await page.settle();
    assert.deepEqual(
      await page.locator('.steps .row b').allInnerTexts(),
      ['View.drawText', 'widthOf', 'charWidth', 'isWide'],
      'the steps are listed',
    );
    assert.equal(await page.evaluate(() => cbv.view.trail.length), 4);
    assert.equal(await page.getAttribute('#q', 'placeholder'), 'Find a name or text');
    // The other way round there is none, and it says so.
    await page.click('.actions button');
    assert.match(await page.innerText('#card'), /No chain of calls or types leads from isWide to View\.drawText/);
    await page.click('#back');
    assert.equal(await page.locator('.steps .row').count(), 4);
    // Escape leaves the question; a click on the map answers it.
    await page.evaluate(() => cbv.home());
    await page.evaluate(() => cbv.finder.askTarget(cbv.graph.files.find((f) => f.path === 'viewer/main.js')));
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => cbv.finder.from), null);
    await page.evaluate(() => cbv.finder.askTarget(cbv.graph.files.find((f) => f.path === 'viewer/main.js')));
    const spot = await centreOf(page, `graph.files.find((f) => f.path === 'src/scan.js')`);

    await page.mouse.click(...spot);
    assert.match(await page.innerText('#card'), /Path/);
  }));

test('switching tests on does not lose the place', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'drawText')));
    const at = () =>
      page.evaluate(() => {
        const r = cbv.view.cam.rect(cbv.view.selected);
        return [r.x, r.y, cbv.view.cam.lineHeight(cbv.view.selected.file) * 100];
      });
    const before = await at();
    await page.click('#layers label:has(#show-test)');
    const now = await at();
    before.forEach((v, i) => assert.ok(Math.abs(v - now[i]) < 20, `${before} became ${now}`));
    await page.evaluate(() => cbv.home());
    await page.click('#layers label:has(#show-test)');
    const fits = await page.evaluate(() => cbv.view.cam.k / cbv.view.cam.fit(cbv.root)[2]);
    assert.ok(Math.abs(fits - 1) < 0.02, 'the whole map stays whole');
  }));
