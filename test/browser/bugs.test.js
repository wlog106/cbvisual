// Things that once went wrong on the screen. Most of them only show while the map is moving, so
// these pages, unlike the others, have motion on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { centreOf, maps } from './helpers.js';

const open = maps(['own', 'odd', 'big']);
const moving = { reducedMotion: 'no-preference' };
const FILE = (path) => `graph.files.find((f) => f.path === '${path}')`;
const landed = (page) => page.waitForFunction(() => !cbv.view.cam.trip);
const viewOf = (page) => page.evaluate(() => cbv.view.cam.get());
const ratio = (a, b) => Math.max(a / b, b / a);

test('a finger on the search results scrolls them; only a tap chooses', () =>
  open({ size: 'phone', hasTouch: true, isMobile: true }, async (page) => {
    await page.fill('#q', 'e');
    const box = await page.locator('#hits').boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x: 150, y }] : [] });
    await touch('touchStart', box.y + 300);
    for (let y = 290; y > 60; y -= 20) await touch('touchMove', box.y + y);
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('hits').scrollTop > 50);
    assert.equal(await page.evaluate(() => Boolean(cbv.view.selected)), false);
    assert.equal(await page.isVisible('#hits'), true);
    await page.locator('#hits .row').nth(8).tap();
    assert.ok(await page.evaluate(() => Boolean(cbv.view.selected)));
  }));

test('breadcrumbs lead to folders of the map that is shown', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'src/lang/go.js')));
    await page.click('#layers label:has(#show-test)');
    await page.settle();
    for (const name of ['lang', 'src', 'cbvisual']) {
      await page.locator('#crumbs button', { hasText: name }).first().click();
      await page.settle();
      assert.ok(
        await page.evaluate(() => {
          let n = cbv.view.selected || cbv.root;
          while (n.parent) n = n.parent;
          return n === cbv.root;
        }),
        name,
      );
      await page.waitForTimeout(360); // or it would count as a double-click
    }
  }));

test('+ adds up when pressed quickly', () =>
  open(moving, async (page) => {
    const [, , before] = await viewOf(page);
    for (let i = 0; i < 4; i++) {
      await page.click('#zin');
      await page.waitForTimeout(60);
    }
    await landed(page);
    assert.ok(ratio((await viewOf(page))[2] / before, 1.8 ** 4) < 1.02);
  }));

test('Back leads to where one was going, not to a spot on the way', () =>
  open(moving, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'viewer/render.js')));
    await page.waitForTimeout(120);
    await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'src/lang/go.js')));
    await page.waitForTimeout(120);
    await page.click('#back');
    await landed(page);
    const want = await page.evaluate(() => cbv.view.cam.viewOf(cbv.view.selected));
    const got = await viewOf(page);
    assert.equal(await page.evaluate(() => cbv.view.selected.path), 'viewer/render.js');
    want.forEach((v, i) => assert.ok(Math.abs(v - got[i]) < 1e-6 * Math.abs(v) + 1e-6));
  }));

test('Back finds a folder again after the map was laid out anew', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.findFolder('src/lang')));
    await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'test/scan.test.js')));
    await page.click('#back');
    await page.settle();
    assert.equal(await page.evaluate(() => cbv.view.selected?.path), 'src/lang');
    const share = await page.evaluate(() => cbv.view.cam.k / cbv.view.cam.viewOf(cbv.view.selected)[2]);
    assert.ok(ratio(share, 1) < 1.3, `the folder fills the view again: ${share}`);
  }));

test('double-clicking gets one to readable text, wherever one starts', () =>
  open(moving, async (page) => {
    const [x, y] = await centreOf(page, FILE('viewer/theme.js'));
    for (let i = 0; i < 9; i++) {
      await page.mouse.dblclick(x, y);
      await page.waitForTimeout(360);
      await landed(page);
    }
    // Where the pointer meets a name in the text, that leads to another file.
    const [isReadable, height] = await page.evaluate(() => {
      const n = cbv.view.selected || cbv.place;
      const f = n.type === 'sym' ? n.file : n;
      return [cbv.view.readable(f), cbv.view.cam.lineHeight(f)];
    });
    assert.ok(isReadable && height > 10, `lines are ${height} px high`);
  }));

test('a double-click beside a file that is selected comes closer to the file, not to nothing', () =>
  open(moving, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'viewer/theme.js')));
    await landed(page);
    const spot = await page.evaluate(() => {
      const { cam } = cbv.view;
      for (let y = 100; y < cam.h - 100; y += 10)
        for (let x = 20; x < cam.w - cam.inset.r; x += 10)
          if (
            [null, cbv.root, cbv.view.selected.parent].includes(cbv.view.pick(x, y)) &&
            document.elementFromPoint(x, y) === cbv.map
          )
            return [x, y];
      return null;
    });
    assert.ok(spot, 'there is ground beside it');
    const scale = () => page.evaluate(() => cbv.view.cam.k);
    const before = await scale();
    await page.mouse.dblclick(...spot);
    await page.waitForTimeout(360);
    await landed(page);
    assert.equal(await page.evaluate(() => cbv.view.selected?.path), 'viewer/theme.js');
    assert.ok((await scale()) > before * 1.8, `${(await scale()) / before} times closer`);
    assert.ok(await page.evaluate(() => cbv.sees(cbv.view.selected)));
  }));

test('a double-click on a name goes to its definition and stays there', () =>
  open(moving, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'drawText')));
    await landed(page);
    const spot = await page.evaluate(() => {
      const f = cbv.graph.files.find((x) => x.path === 'viewer/render.js');
      const line = f.src.split('\n').findIndex((l) => l.includes('tokenize(f)'));
      const column = f.src.split('\n')[line].indexOf('tokenize') + 3;
      const { cam } = cbv.view;
      const c = Math.floor(line / f.text.per);
      return [
        cam.sx(f.text.x + c * f.text.colW) + (f.text.gutter + column) * f.text.em * cam.k * 0.6,
        cam.sy(f.text.y) + (line - c * f.text.per + 0.5) * cam.lineHeight(f),
      ];
    });
    await page.mouse.dblclick(...spot);
    await landed(page);
    assert.equal(await page.evaluate(() => cbv.view.selected.name), 'tokenize');
    await page.waitForTimeout(360); // else this would be one more click of the double-click
    // The same for a row of the panel, which is gone by the time of the second click.
    const row = page.locator('#card .row').first();
    const name = await row.locator('b').innerText();
    await row.dblclick();
    await landed(page);
    assert.ok((await page.innerText('#card h1')).endsWith(name.split('.').pop()));
  }));

test('what is selected has an outline, also when nothing is related to it', () =>
  open({ repo: 'odd' }, async (page) => {
    const drawn = await page.evaluate(() => {
      const f = cbv.graph.files.find((x) => x.path === 'alone.go');
      const seen = [];
      const { outline } = cbv.view;
      cbv.view.outline = function (n, ...rest) {
        seen.push(n.path);
        return outline.call(this, n, ...rest);
      };
      cbv.select(f);
      cbv.view.draw();
      return seen;
    });
    assert.ok(drawn.includes('alone.go'));
  }));

test('arrow keys move the map after a button was used, and take the tip with them', () =>
  open({}, async (page) => {
    for (const id of ['zin', 'zout', 'home', 'back', 'fold']) {
      await page.click(`#${id}`);
      await page.settle();
      const [x] = await viewOf(page);
      await page.keyboard.press('ArrowRight');
      assert.notEqual((await viewOf(page))[0], x, id);
    }
    await page.mouse.move(...(await centreOf(page, FILE('viewer/render.js'))));
    for (const key of ['ArrowDown', '+', '0']) {
      await page.mouse.move(...(await centreOf(page, FILE('viewer/render.js'))));
      await page.waitForFunction(() => !document.getElementById('tip').hidden);
      await page.keyboard.press(key);
      assert.equal(await page.isVisible('#tip'), false, key);
      await page.mouse.move(5, 300);
      await page.keyboard.press('0');
      await page.settle();
    }
  }));

test('text stays in its column, also Chinese and after tabs; a cut line says so', () =>
  open({ repo: 'odd' }, async (page) => {
    const report = await page.evaluate(() => {
      const { view, graph } = cbv;
      const out = { lines: 0, wide: [], unmarked: [], shifted: [] };
      const files = graph.files.filter((f) => f.parent && /wide/.test(f.name));
      const { fillText } = CanvasRenderingContext2D.prototype;
      for (const f of files) {
        cbv.go(f, 0);
        const { x: left, colW, gw } = view.textFrame(f);
        const rows = new Map(); // one per line and newspaper column: [text, columns from the left of its column]
        const note = (y, x, s) => {
          const box = view.cam.rect(f);
          if (x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) return; // another file
          const key = `${y} ${Math.floor((x - left) / colW)}`;
          rows.set(key, [...(rows.get(key) || []), [s, ((x - left) % colW) / gw]]);
        };
        view.g.fillText = function (s, x, y) {
          if (this.textAlign === 'left' && this.font.includes('JetBrains')) note(y, x, s);
          return fillText.call(this, s, x, y);
        };
        view.draw();
        delete view.g.fillText;
        const cells = (s) => [...s].reduce((t, c) => t + (/[\u1100-\u{3FFFF}]/u.test(c) && c !== '…' ? 2 : 1), 0);
        for (const parts of rows.values()) {
          out.lines++;
          const [s, at] = parts.at(-1);
          const end = at + cells(s);
          if (end > colW / gw + 0.5) out.wide.push(s);
        }
        const lines = f.src.split('\n');
        if (lines.some((l) => l.length > f.wide) && ![...rows.values()].some((p) => p.at(-1)[0].endsWith('…')))
          out.unmarked.push(f.path);
        // "after" stands behind a tab inside a comment; its place on screen and its place for clicks must agree.
        const row = [...rows.values()].flat().find(([s]) => s.includes('after'));
        if (!row) out.shifted.push(f.path);
        else if (Math.abs(row[1] - f.text.gutter + row[0].indexOf('after') - 8) > 0.1) out.shifted.push([f.path, row]);
      }
      return { ...out, files: files.length };
    });
    assert.ok(report.files === 3 && report.lines > 20, JSON.stringify(report));
    assert.deepEqual([report.wide, report.unmarked, report.shifted], [[], [], []]);
  }));

test('a map that was drawn in a hidden frame fits once the frame is shown, and a resize keeps the whole map whole', () =>
  open({}, async (page) => {
    const fits = () => page.evaluate(() => cbv.view.cam.k / cbv.view.cam.fit(cbv.root)[2]);
    await page.evaluate(() => {
      const { view } = cbv;
      view.canvas.style.width = view.canvas.style.height = '0px'; // what a frame without a size amounts to
      dispatchEvent(new Event('resize'));
      view.canvas.style.width = view.canvas.style.height = '';
      dispatchEvent(new Event('resize'));
    });
    assert.ok(ratio(await fits(), 1) < 1.02);
    for (const [width, height] of [
      [700, 900],
      [390, 800],
      [1500, 700],
    ]) {
      await page.setViewportSize({ width, height });
      await page.settle();
      assert.ok(ratio(await fits(), 1) < 1.02, `${width}x${height}`);
    }
  }));

test('folders may be called constructor or toString', () =>
  open({ repo: 'odd' }, async (page) => {
    for (const name of ['constructor', 'toString']) {
      await page.evaluate((p) => cbv.go(cbv.findFolder(p)), name);
      await page.settle();
      assert.equal(await page.innerText('#card h1'), name);
      assert.doesNotMatch(await page.innerText('#card'), /native code/);
    }
  }));

test('a list in the panel can be opened to its end', () =>
  open({ repo: 'big' }, async (page) => {
    await page.evaluate(() => cbv.select(cbv.graph.syms.reduce((a, b) => (b.in.length > a.in.length ? b : a))));
    const [heading, users] = await page.evaluate(() => {
      const h = document.querySelector('#card h2.in');
      h.nextElementSibling.id = 'users';
      return [Number(h.querySelector('small').textContent.replace(/,/g, '')), cbv.view.selected.in.length];
    });
    assert.ok(users > 210, `only ${users} users: the test needs a longer list`);
    while (await page.locator('#users .more').count()) await page.locator('#users .more').click();
    assert.equal(await page.locator('#users .row').count(), heading);
  }));

test('an arrow can be pointed at and clicked: it shows what it stands for', () =>
  open({}, async (page) => {
    const [x, y, from, to] = await page.evaluate(() => {
      cbv.view.draw();
      const between = cbv.view.arrows.filter((r) => cbv.root.areaLinks.some((l) => l[0] === r.a && l[1] === r.b));
      const { a, b, p, m, q } = between.reduce((best, r) => {
        const long = (v) => Math.hypot(v.q.x - v.p.x, v.q.y - v.p.y);
        return long(r) > long(best) ? r : best;
      });
      return [(p.x + 2 * m.x + q.x) / 4, (p.y + 2 * m.y + q.y) / 4, a.name, b.name];
    });
    await page.mouse.move(x, y);
    await page.waitForFunction(() => !document.getElementById('tip').hidden);
    assert.match(await page.innerText('#tip'), new RegExp(`${from} → ${to}\\s+\\d+ references?`));
    await page.mouse.click(x, y);
    assert.equal(await page.innerText('#card h1'), `${from} → ${to}`);
    const sums = await page.evaluate(() => {
      const { from: a, to: b } = cbv.pair;
      const wanted = cbv.root.areaLinks.find((l) => l[0] === a && l[1] === b)[2];
      return [wanted, Number(/^[\d,]+/.exec(document.querySelector('#card .sub').textContent)[0].replace(/,/g, ''))];
    });
    assert.equal(sums[0], sums[1], 'the count of the arrow is the count of its references');
    // A row leads to the very line of the reference.
    await page.locator('#card .row small', { hasText: /:\d+$/ }).first().click();
    await page.settle();
    assert.equal(await page.evaluate(() => typeof cbv.view.mark.line), 'number');
    await page.click('#back');
    assert.equal(await page.innerText('#card h1'), `${from} → ${to}`);
  }));

test('one folder with its neighbours alone, and back again', () =>
  open({}, async (page) => {
    const all = await page.evaluate(() => cbv.root.count);
    await page.evaluate(() => cbv.select(cbv.findFolder('src/lang')));
    await page.click('.actions button:nth-child(2)');
    await page.settle();
    const files = await page.evaluate(() => cbv.graph.files.filter((f) => f.parent).map((f) => f.path));
    assert.ok(
      files.includes('src/lang/go.js') && files.includes('src/analyse.js') && !files.includes('viewer/main.js'),
      files.join(),
    );
    assert.match(await page.innerText('#only'), /Only lang and its neighbours/);
    await page.click('#back');
    assert.equal(await page.evaluate(() => cbv.root.count), all);
    await page.click('#forward');
    await page.click('#only button');
    assert.equal(await page.evaluate(() => cbv.root.count), all);
    assert.equal(await page.isVisible('#only'), false);
    // Going to something that is left out leaves the small map.
    await page.evaluate(() => cbv.isolate(cbv.findFolder('src/lang')));
    await page.evaluate(() => cbv.go(cbv.graph.files.find((f) => f.path === 'viewer/main.js')));
    assert.equal(await page.evaluate(() => cbv.root.count), all);
  }));

test('the address names what is selected, and opens there', () =>
  open({}, async (page) => {
    await page.evaluate(() => cbv.go(cbv.graph.syms.find((s) => s.name === 'zoomAt')));
    const address = page.url();
    assert.match(address, /#viewer\/camera\.js:Camera\.zoomAt$/);
    await page.goto('about:blank');
    await page.goto(address);
    await page.waitForFunction(() => self.cbv);
    assert.equal(await page.innerText('#card h1'), 'Camera.zoomAt');
    await page.evaluate(() => (location.hash = '#src/lang'));
    await page.waitForFunction(() => cbv.view.selected?.path === 'src/lang');
  }));

test('with nothing selected, the panel is about the place one is in', () =>
  open({}, async (page) => {
    const [x, y] = await centreOf(page, FILE('src/lang/go.js'));
    await page.mouse.move(x, y);
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, -120);
      await page.settle();
    }
    await page.waitForFunction(() => document.querySelector('#card h1').textContent !== 'cbvisual');
    const last = await page.locator('#crumbs button').last().innerText();
    assert.ok((await page.innerText('#card h1')).endsWith(last));
    await page.keyboard.press('0');
    await page.waitForFunction(() => document.querySelector('#card h1').textContent === 'cbvisual');
  }));

test('only what has its name on the map can be clicked, and an open folder has a rim to click', () =>
  open({ repo: 'big' }, async (page) => {
    const wrong = await page.evaluate(() => {
      const { view, root } = cbv;
      const out = [];
      view.draw();
      const names = new Set(view.placed.map((l) => l.node));
      const r = view.cam.rect(root);
      for (let i = 0; i < 4000; i++) {
        const n = view.pick(r.x + (r.w * ((i * 37) % 4001)) / 4001, r.y + (r.h * ((i * 911) % 4001)) / 4001);
        if (n && n !== root && !names.has(n)) out.push(n.path || n.name);
      }
      for (const d of names) {
        if (d.type !== 'dir') continue;
        const b = view.cam.rect(d);
        if (view.pick(b.x + b.w / 2, b.y + 3) !== d) out.push(`rim of ${d.path}`);
      }
      return [...new Set(out)];
    });
    assert.deepEqual(wrong, []);
  }));

test('on a phone, a tap is answered in one line that opens the panel', () =>
  open({ size: 'phone', hasTouch: true, isMobile: true }, async (page) => {
    await page.touchscreen.tap(...(await centreOf(page, `root.kids.find((k) => k.path === 'viewer')`)));
    assert.match(await page.innerText('#peek'), /used by \d+\s+uses \d+/);
    assert.equal(await page.isVisible('#layers'), false);
    await page.tap('#peek');
    assert.ok(await page.isVisible('#card h1'));
    assert.equal(await page.isVisible('#layers'), false, 'the sheet takes its place');
  }));

test('the card of a folder has the name that the folder has on the map', () =>
  open({ repo: 'big' }, async (page) => {
    const wrong = await page.evaluate(() => {
      const out = [];
      const look = (d) => {
        for (const k of d.kids) {
          if (k.type !== 'dir') continue;
          cbv.select(k);
          const title = document.querySelector('#card h1, #card h2')?.textContent;
          if (!title?.endsWith(k.name)) out.push([k.path, k.name, title]);
          look(k);
        }
      };
      look(cbv.root);
      return out;
    });
    assert.deepEqual(wrong, []);
  }));

test('the slider for the arrows stays where it is while it is moved', () =>
  open({ repo: 'big' }, async (page) => {
    const places = await page.evaluate(() => {
      const slider = document.getElementById('arrows');
      const seen = new Set();
      const said = new Set();
      for (let n = 0; n <= Number(slider.max); n++) {
        slider.value = n;
        slider.dispatchEvent(new Event('input'));
        seen.add(Math.round(slider.getBoundingClientRect().top));
        said.add(document.getElementById('arrows-about').textContent);
      }
      return { seen: [...seen], said: [...said] };
    });
    assert.equal(places.seen.length, 1, String(places.seen));
    assert.ok(places.said.includes(''));
  }));

test('rows of folders can be told apart, however deep they lie', () =>
  open({ repo: 'big' }, async (page) => {
    const same = await page.evaluate(() => {
      const names = [];
      const look = (d) => {
        for (const k of d.kids) {
          if (k.type !== 'dir') continue;
          names.push(cbv.panel.row(k).querySelector('b').textContent.slice(0, 40));
          look(k);
        }
      };
      look(cbv.root);
      return names.filter((n, i) => names.indexOf(n) !== i);
    });
    assert.deepEqual(same, []);
  }));
