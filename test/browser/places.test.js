// Where one is, how one gets back, and what fits on which screen.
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
      cbv.view.fly = (to) => (seen.push(cbv.steps), fly.call(cbv.view, to));
      cbv.back();
      cbv.back();
      cbv.forward();
      cbv.back();
      cbv.forward();
      cbv.forward();
      await new Promise((r) => setTimeout(r, 400));
      delete cbv.view.fly;
      return { seen, state: history.state.step, steps: cbv.steps };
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
    assert.ok(await page.evaluate(() => Boolean(cbv.view.hint || cbv.view.over)));
    await page.mouse.down();
    await page.mouse.up();
    await page.settle();
    assert.equal(await page.evaluate(() => Boolean(cbv.view.hint || cbv.view.over)), false);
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
