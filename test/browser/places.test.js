// Where one is, how one gets back, and what fits on which screen.
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { maps } from './helpers.js';

const open = maps(['own']);
const selected = (page) => page.evaluate(() => cbv.view.selected && cbv.addressOf(cbv.view.selected));
const go = async (page, place) => {
  await page.evaluate((p) => cbv.go(cbv.nodeAt(p)), place);
  await page.settle();
};

test('the Back of the browser leads through the same places as ours, also after a reload', () =>
  open({}, async (page) => {
    await go(page, 'src/lang');
    await go(page, 'viewer/render.js');
    await go(page, 'viewer/theme.js');
    await page.goBack();
    await page.waitForFunction(() => cbv.view.selected?.path === 'viewer/render.js');
    assert.match(page.url(), /#viewer\/render\.js$/);
    await page.click('#back');
    await page.waitForFunction(() => location.hash === '#src/lang');
    assert.equal(await selected(page), 'src/lang');
    await page.goForward();
    await page.waitForFunction(() => cbv.view.selected?.path === 'viewer/render.js');
    await page.click('#forward');
    await page.waitForFunction(() => location.hash === '#viewer/theme.js');
    // Faster than the browser can follow.
    const moved = await page.evaluate(async () => {
      const seen = [];
      const { fly } = cbv.view;
      cbv.view.fly = (to) => (seen.push(cbv.journey.step), fly.call(cbv.view, to));
      cbv.journey.back();
      cbv.journey.back();
      cbv.journey.forward();
      cbv.journey.back();
      cbv.journey.forward();
      cbv.journey.forward();
      await new Promise((r) => setTimeout(r, 400));
      delete cbv.view.fly;
      return { seen, state: history.state.step, steps: cbv.journey.step };
    });
    assert.equal(moved.seen.length, 6, 'the browser caught up without moving the map');
    assert.equal(moved.state, moved.steps);
    assert.match(page.url(), /#viewer\/theme\.js$/);
    assert.equal(await selected(page), 'viewer/theme.js');
    await page.reload();
    await page.waitForFunction(() => self.cbv);
    assert.equal(await selected(page), 'viewer/theme.js');
    await page.goBack();
    await page.waitForFunction(() => cbv.view.selected?.path === 'viewer/render.js');
  }));

test('an address may name a line, and one that leads nowhere says so', () =>
  open({}, async (page) => {
    await page.evaluate(() => (location.hash = '#src/scan.js:40'));
    await page.waitForFunction(() => cbv.view.mark);
    assert.deepEqual(await page.evaluate(() => [cbv.view.mark.file.path, cbv.view.mark.line]), ['src/scan.js', 39]);
    await page.evaluate(() => (location.hash = '#src/nowhere'));
    await page.locator('#missing').waitFor();
    assert.equal(await page.innerText('#missing'), 'src/nowhere is not on this map');
    await go(page, 'src/scan.js');
    assert.ok(await page.isHidden('#missing'));
  }));

test('a path has an address, and Back leads from it', () =>
  open({}, async (page) => {
    await go(page, 'viewer/theme.js');
    await page.evaluate(() => cbv.trace(cbv.nodeAt('viewer/main.js'), cbv.nodeAt('viewer/theme.js:THEMES')));
    await page.settle();
    assert.match(page.url(), /#viewer\/main\.js\.\.viewer\/theme\.js:THEMES$/);
    const steps = () => page.evaluate(() => cbv.view.trail?.map(({ node }) => node.name));
    const before = await steps();
    assert.ok(before.length > 1);
    await page.reload();
    await page.waitForFunction(() => self.cbv);
    await page.settle();
    assert.deepEqual(await steps(), before);
    assert.ok(await page.isHidden('#missing'));
    await page.goBack();
    await page.waitForFunction(() => cbv.view.selected?.path === 'viewer/theme.js');
  }));

test('a third-party package leads to the files that import it, however short its name is', () =>
  open({}, async (page) => {
    const tags = page.locator('.tags button');
    const names = await tags.allInnerTexts();
    const short = names.reduce((a, b) => (b.length < a.length ? b : a));
    for (const name of [names[0], short]) {
      await page.getByRole('button', { name, exact: true }).click();
      assert.match(await page.innerText('.importers h2'), new RegExp(`^Files that import ${name.replace(/[^\\w ]/g, '.')}`, 'i'));
      assert.ok((await page.locator('.importers .row').count()) > 0);
    }
    assert.equal(await page.locator('.importers').count(), 1);
    await page.locator('.importers .row').first().click();
    await page.waitForFunction(() => cbv.view.selected?.type === 'file');
    const text = await page.evaluate(() => cbv.view.mark.file.src.split('\n')[cbv.view.mark.line]);
    assert.ok(text.includes(short), text);
  }));

test('a path from a file with two dots in its name has an address too', () =>
  open({}, async (page) => {
    const ends = await page.evaluate(() => {
      cbv.graph.files.find((f) => f.path === 'viewer/main.js').path = 'app/[...slug]/page.js';
      cbv.visit('app/[...slug]/page.js..viewer/theme.js');
      return [cbv.pair?.from.name, cbv.pair?.to.name];
    });
    assert.deepEqual(ends, ['main.js', 'theme.js']);
  }));

test('while zooming in with the wheel, the panel is about what is under the pointer', () =>
  open({}, async (page) => {
    for (const path of ['viewer', 'src/lang', 'tools']) {
      await page.evaluate(() => cbv.home());
      await page.settle();
      const at = await page.evaluate((p) => {
        const r = cbv.view.cam.rect(cbv.nodeAt(p));
        return [r.x + r.w / 2, r.y + r.h / 2];
      }, path);
      await page.mouse.move(...at);
      for (let i = 0; i < 12; i++) {
        await page.mouse.wheel(0, -100);
        await page.settle();
        const isUnder = await page.evaluate(([x, y]) => {
          const [X, Y] = cbv.view.cam.at(x, y);
          const n = cbv.place.type === 'sym' ? cbv.place.file : cbv.place;
          return X >= n.x && X <= n.x + n.w && Y >= n.y && Y <= n.y + n.h ? '' : n.path;
        }, at);
        assert.equal(isUnder, '', `after ${i + 1} steps into ${path}`);
      }
    }
  }));

for (const size of ['desktop', 'phone'])
  test(`${size}: the numbers of a path lie on their boxes and on no other name, and a button ends it`, () =>
    open({ size }, async (page) => {
      const found = await page.evaluate(() => {
        cbv.trace(cbv.nodeAt('bin/cbvisual.js'), cbv.nodeAt('src/lang/rust.js'));
        cbv.view.cam.land();
        cbv.view.draw();
        const { badges, trail, tags, cam } = cbv.view;
        const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        return {
          steps: trail.length,
          texts: badges.map((b) => b.text),
          off: badges.filter(
            ({ x, y, w, h }) =>
              !cbv.root.regions.some((r) => {
                const b = cbv.view.cam.rect(r);
                return x < b.x + b.w && x + w > b.x && y < b.y + b.h && y + h > b.y;
              }),
          ).length,
          near: badges.filter((a, i) => badges.slice(0, i).some((b) => hits(a, b))).length,
          // The names beside them stay readable, and out from under the controls.
          covered: tags.filter((tag) => badges.some((b) => hits(tag, b))).map((tag) => tag.text),
          under: tags.filter((tag) => tag.y + tag.h > cam.h - cam.inset.b || tag.y < cam.inset.t).map((tag) => tag.text),
        };
      });
      assert.ok(found.steps > 2);
      assert.match(found.texts[0], /^1/);
      assert.deepEqual([found.off, found.near, found.covered, found.under], [0, 0, [], []], JSON.stringify(found));
      await page.click('#done');
      assert.equal(await page.evaluate(() => cbv.view.trail), null);
    }));

for (const [width, height, touch] of [
  [1440, 900],
  [1000, 1000],
  [390, 844, true],
  [750, 342, true],
  [768, 1024, true],
  [320, 640, true],
])
  test(`${width}x${height}: the map uses the room there is, and nothing lies on it`, () =>
    open({ viewport: { width, height }, hasTouch: Boolean(touch) }, async (page) => {
      const share = () =>
        page.evaluate(() => {
          const { cam } = cbv.view;
          const r = cam.rect(cbv.root);
          const { l, t, r: right, b } = cam.inset;
          const covers = (e) => {
            const o = document.getElementById(e).getBoundingClientRect();
            return o.width && o.left < r.x + r.w && o.right > r.x && o.top < r.y + r.h && o.bottom > r.y;
          };
          return {
            used: (r.w * r.h) / ((cam.w - l - right) * (cam.h - t - b)),
            over: ['bar', 'find', 'layers', 'only'].filter(covers),
          };
        });
      const whole = await share();
      assert.ok(whole.used > 0.5, `${Math.round(100 * whole.used)}% used`);
      assert.deepEqual(whole.over, []);
      await page.evaluate(() => cbv.isolate(cbv.nodeAt('src/lang')));
      await page.settle();
      assert.deepEqual((await share()).over, [], 'with neighbours only');
      if (!touch || width > 860) return;
      await page.evaluate(() => cbv.isolate(null));
      const small = await page.evaluate(() => {
        cbv.go(cbv.nodeAt('src/lang'));
        cbv.fold(false);
        const all = [...document.querySelectorAll('#bar button, #fold, #prefs label, .actions button, #card .row, #card .more')];
        return all
          .map((e) => [e.id || e.textContent.slice(0, 20), e.getBoundingClientRect()])
          .filter(([, r]) => r.height && (r.height < 43.5 || r.width < 43.5))
          .map(([n, r]) => `${n} ${r.width}x${r.height}`);
      });
      assert.deepEqual(small, [], 'too small for a finger');
    }));

test('a panel that changes under a mouse that rests points at nothing, and its heading stays', () =>
  open({}, async (page) => {
    await page.locator('#card .row').nth(8).hover();
    await page.waitForFunction(() => cbv.view.hint || cbv.view.over); // the panel may just have been made anew
    await page.mouse.down();
    await page.mouse.up();
    await page.settle();
    assert.equal(await page.evaluate(() => Boolean(cbv.view.hint || cbv.view.over)), false, 'still pointed at');
    await go(page, 'viewer/render.js');
    const lies = await page.evaluate(async () => {
      const card = document.getElementById('card');
      const icon = document.getElementById('fold').getBoundingClientRect();
      const out = [];
      for (let top = 0; top < 600; top += 23) {
        card.scrollTop = top;
        const under = document.elementsFromPoint(icon.x + icon.width / 2, icon.y + icon.height / 2);
        const [next] = under.filter((e) => !e.closest('#fold'));
        if (next.tagName !== 'H1') out.push(`${top}: ${next.tagName}`);
      }
      return out;
    });
    assert.deepEqual(lies, []);
  }));

test('methods stand out from their class', () =>
  open({}, async (page) => {
    const shades = await page.evaluate(() => {
      const { view, graph } = cbv;
      const f = graph.files.find((x) => x.path === 'viewer/minimap.js');
      const { l, t } = view.cam.inset;
      const k = (view.cam.k * 3) / view.cam.lineHeight(f);
      view.cam.set([f.x, f.y, k]);
      view.cam.pan(l + 20 - view.cam.sx(f.x), t + 20 - view.cam.sy(f.y));
      view.draw();
      const css = (kind) => view.tint(kind, view.hueOf(f));
      return [css('type') !== css('func'), f.blocks.filter((s) => s.up >= 0).length, f.blocks.some((s) => s.up < 0)];
    });
    assert.ok(shades[0] && shades[1] > 3 && shades[2], shades.join());
  }));

test('the name of a folder does not lie on the box in it that is selected', () =>
  open({}, async (page) => {
    const bad = await page.evaluate(() => {
      const { view, graph } = cbv;
      const out = [];
      for (const f of graph.files) {
        if (!f.parent || f.parent === cbv.root) continue;
        cbv.select(f);
        view.draw();
        if (!view.relations(f).out.length && !view.relations(f).in.length) continue; // nothing is dimmed then
        const r = view.cam.rect(f);
        for (const l of view.labels) {
          const { box: b, kind, node } = l;
          const hits = r.x < b.x + b.w && b.x < r.x + r.w && r.y < b.y + b.h && b.y < r.y + r.h;
          if (kind === 'centre' && node.type === 'dir' && hits) out.push(`${node.path} on ${f.path}`);
        }
      }
      return out;
    });
    assert.deepEqual(bad, []);
  }));

test('what is said about an arrow does not cover its head', () =>
  open({}, async (page) => {
    const spots = await page.evaluate(() => {
      cbv.view.draw();
      const { lines, arrows } = cbv.view;
      return lines.flatMap(({ xs, ys }, i) => {
        const at = [0.5, 0.8]
          .map((t) => Math.floor((xs.length - 1) * t))
          .find((j) => cbv.view.arrowAt(xs[j], ys[j], 5) === arrows[i]);
        return at === undefined ? [] : [{ x: xs[at], y: ys[at], head: [xs.at(-1), ys.at(-1)] }];
      });
    });
    assert.ok(spots.length);
    for (const { x, y, head } of spots) {
      await page.mouse.move(x, y);
      await page.waitForFunction(() => cbv.view.over && !document.getElementById('tip').hidden);
      const r = await page.locator('#tip').boundingBox();
      const hides = head[0] > r.x && head[0] < r.x + r.width && head[1] > r.y && head[1] < r.y + r.height;
      assert.ok(!hides, `the head at ${head}`);
      await page.mouse.move(2, 400);
      await page.settle();
    }
  }));

test('the hit that is chosen in the list is pointed out on the map, until the list is closed', () =>
  open({}, async (page) => {
    await page.fill('#q', 'scan.js');
    await page.settle();
    assert.equal(await page.evaluate(() => cbv.view.hint?.path), 'src/scan.js');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => cbv.view.hint), null);
  }));

const back = (page, path) => Promise.all([page.waitForFunction((p) => cbv.view.selected?.path === p, path), page.goBack()]);
const inStep = (page) =>
  page.waitForFunction(() => {
    const { journey } = cbv;
    return !journey.isCatching && journey.step === history.state.step && journey.entry === journey.step;
  });

test('Back works on after more places than a browser remembers', () =>
  open({}, async (page) => {
    const files = await page.evaluate(async () => {
      const all = cbv.graph.files.filter((f) => f.parent).map((f) => f.path);
      for (let i = 0; i < 60; i++) cbv.go(cbv.nodeAt(all[i % all.length]));
      for (let i = 0; i < 55; i++) cbv.journey.back();
      return all;
    });
    await inStep(page);
    await go(page, 'viewer/theme.js');
    await page.goBack();
    await page.waitForFunction(() => cbv.view.selected?.path !== 'viewer/theme.js');
    await inStep(page);
    assert.ok(files.includes(await selected(page)));
  }));

test('a typed address is a place like any other, also one that leads nowhere', () =>
  open({}, async (page) => {
    for (const place of ['src/lang', 'viewer/render.js', 'viewer/theme.js']) await go(page, place);
    await back(page, 'viewer/render.js');
    await page.evaluate(() => (location.hash = '#nowhere'));
    await page.locator('#missing').waitFor();
    assert.ok(await page.isDisabled('#forward'), 'the browser has thrown away what came after');
    await go(page, 'src/scan.js');
    await page.evaluate(() => (location.hash = '#viewer/graph.js'));
    await page.waitForFunction(() => cbv.view.selected?.path === 'viewer/graph.js');
    await back(page, 'src/scan.js');
    await back(page, 'viewer/render.js');
    await inStep(page);
  }));

test('after a reload, Back and Forward go by the addresses that are left', () =>
  open({}, async (page) => {
    for (const place of ['src/lang', 'viewer/render.js', 'viewer/theme.js']) await go(page, place);
    await page.reload();
    await page.waitForFunction(() => self.cbv);
    await go(page, 'src/scan.js');
    await back(page, 'viewer/theme.js');
    await back(page, 'viewer/render.js');
    await page.goForward();
    await page.waitForFunction(() => cbv.view.selected?.path === 'viewer/theme.js');
    assert.match(page.url(), /#viewer\/theme\.js$/);
  }));

test('where the browser refuses, our own Back leads on', () =>
  open({}, async (page) => {
    await go(page, 'src/lang');
    const pops = await page.evaluate(async () => {
      let count = 0;
      addEventListener('popstate', () => count++);
      const { pushState } = history;
      history.pushState = () => {
        throw new Error('too often');
      };
      cbv.go(cbv.nodeAt('viewer/render.js'));
      history.pushState = pushState;
      cbv.go(cbv.nodeAt('viewer/theme.js'));
      cbv.go(cbv.nodeAt('src/scan.js'));
      cbv.journey.back();
      await new Promise((r) => setTimeout(r, 500));
      return count;
    });
    assert.ok(pops <= 3, `${pops} moves of the browser for one`);
    assert.equal(await selected(page), 'viewer/theme.js');
    await page.evaluate(() => cbv.journey.back());
    assert.equal(await selected(page), 'viewer/render.js');
    await page.evaluate(() => cbv.journey.back());
    assert.equal(await selected(page), 'src/lang');
    await inStep(page);
  }));

test('in a page inside of another one, Back does not leave that', () =>
  open({}, async (page) => {
    const src = fs.readFileSync(new URL(page.map), 'utf8');
    await page.route('http://host.test/**', (route) => route.fulfill({ contentType: 'text/html', body: `<title>${route.request().url()}</title>` })); // prettier-ignore
    await page.goto('http://host.test/before');
    await page.goto('http://host.test/page');
    await page.evaluate((text) => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'width:1300px;height:800px';
      frame.src = URL.createObjectURL(new Blob([text], { type: 'text/html' }));
      document.body.append(frame);
    }, src);
    const frame = () => page.frames().find((f) => f.url().startsWith('blob:'));
    await page.waitForFunction(() => document.querySelector('iframe').contentWindow.cbv);
    await frame().evaluate(async () => {
      cbv.go(cbv.nodeAt('src/lang'));
      cbv.go(cbv.nodeAt('viewer/theme.js'));
      cbv.journey.back();
      cbv.journey.back();
      await new Promise((r) => setTimeout(r, 500));
    });
    assert.equal(await page.evaluate(() => location.pathname), '/page');
    assert.equal(await frame().evaluate(() => cbv.view.selected), null);
  }));

test('an address leads to a folder that is switched off, with or without a slash, and keeps its line', () =>
  open({}, async (page) => {
    for (const [place, want] of [
      ['test/browser', 'test/browser'],
      ['src/lang/', 'src/lang'],
    ]) {
      await page.evaluate((p) => (location.hash = `#${p}`), place);
      await page.waitForFunction((p) => cbv.view.selected?.path === p, want);
      assert.ok(await page.isHidden('#missing'));
    }
    await page.evaluate(() => (location.hash = '#src/scan.js:40'));
    await page.waitForFunction(() => cbv.view.mark?.line === 39);
    assert.match(page.url(), /#src\/scan\.js:40$/);
    await page.reload();
    await page.waitForFunction(() => self.cbv);
    assert.equal(await page.evaluate(() => cbv.view.mark?.line), 39);
    assert.match(await page.title(), / · /, 'the history of the browser shows where one was');
  }));

test('a double-click on a folder goes there, and the path at the top says so', () =>
  open({}, async (page) => {
    for (const path of ['viewer', 'src', 'tools']) {
      await page.evaluate(() => cbv.home());
      await page.settle();
      const at = await page.evaluate((p) => {
        const r = cbv.view.cam.rect(cbv.nodeAt(p));
        return [r.x + 14, r.y + 5];
      }, path);
      await page.mouse.dblclick(...at);
      await page.settle();
      const seen = await page.evaluate((p) => {
        const { cam } = cbv.view;
        const r = cam.rect(cbv.nodeAt(p));
        const { l, t, r: right, b } = cam.inset;
        const isWhole = r.x >= l - 1 && r.y >= t - 1 && r.x + r.w <= cam.w - right + 1 && r.y + r.h <= cam.h - b + 1;
        return { isWhole, crumb: document.querySelector('#crumbs button:last-child').innerText };
      }, path);
      assert.deepEqual(seen, { isWhole: true, crumb: path }, path);
      await page.waitForTimeout(450); // or the next click counts as a third
    }
  }));

test('neighbours alone are counted as they were among all others', () =>
  open({}, async (page) => {
    const rows = () =>
      page.evaluate(() => {
        const { out, in: users } = cbv.relations(cbv.view.selected);
        return [out, users].map((list) => list.map(([n, count]) => `${n.path} ${count}`));
      });
    for (const path of ['src/lang', 'viewer', 'src']) {
      await go(page, path);
      const before = await rows();
      assert.ok(before.flat().length, path);
      await page.evaluate(() => cbv.isolate(cbv.view.selected));
      const after = await rows();
      // A folder that has only one left in it shares its box with that, and has a longer name.
      const isSame = (a, b) => a.split(' ')[0].startsWith(b.split(' ')[0]) && a.split(' ')[1] === b.split(' ')[1];
      assert.ok(
        after.every((list, i) => list.length === before[i].length && list.every((x, j) => isSame(x, before[i][j]))),
        `${path}: ${JSON.stringify([before, after])}`,
      );
      await page.evaluate(() => cbv.isolate(null));
    }
  }));

for (const size of ['phone', 'side'])
  test(`${size}: opening the panel moves the map no closer, and closing it moves it back`, () =>
    open({ size, hasTouch: true }, async (page) => {
      const at = () => page.evaluate(() => cbv.view.cam.get());
      await page.evaluate(() => cbv.select(cbv.nodeAt('tools')));
      const before = await at();
      await page.evaluate(() => cbv.fold(false));
      await page.settle();
      const there = await at();
      assert.ok(Math.abs(there[2] / before[2] - 1) < 0.05, `${before[2]} -> ${there[2]}`);
      await page.evaluate(() => cbv.fold(true));
      await page.settle();
      assert.deepEqual((await at()).map((x) => x.toFixed(4)), before.map((x) => x.toFixed(4))); // prettier-ignore
    }));

test('a notice has some space around its words', () =>
  open({}, async (page) => {
    await page.evaluate(() => (location.hash = '#nowhere'));
    await page.locator('#missing').waitFor();
    const left = await page.evaluate(() => {
      const range = document.createRange();
      const box = document.getElementById('missing');
      range.selectNodeContents(box);
      const [a, b] = [range.getBoundingClientRect(), box.getBoundingClientRect()];
      return Math.min(a.left - b.left, b.right - a.right);
    });
    assert.ok(left >= 8, `${left} pixels`);
  }));

test('in a frame that is shown late, the map still goes where its address leads', () =>
  open({}, async (page) => {
    const src = fs.readFileSync(new URL(page.map), 'utf8');
    await page.route('http://host.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: route.request().url().includes('map') ? src : '<title>host</title>' }),
    );
    await page.goto('http://host.test/page');
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'display:none;position:fixed;inset:0;width:1300px;height:800px';
      frame.src = '/map#src/lang/rust.js';
      document.body.append(frame);
    });
    await page.waitForFunction(() => document.querySelector('iframe').contentWindow.cbv);
    await page.evaluate(() => (document.querySelector('iframe').style.display = 'block'));
    const inner = page.frames().find((f) => f.url().endsWith('rust.js'));
    await inner.waitForFunction(() => cbv.view.cam.w > 1000);
    const seen = await inner.evaluate(() => [cbv.view.arrowCount, cbv.isWhole(), cbv.view.selected.path]);
    assert.deepEqual(seen, [8, false, 'src/lang/rust.js']);
  }));
