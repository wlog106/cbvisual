// Arrows are there to be followed. These checks keep them from becoming a tangle, and names readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { centreOf, maps } from './helpers.js';

const open = maps(['own', 'big']);

/** What is wrong with the arrows that are on the map now. */
const faults = (page) =>
  page.evaluate(() => {
    const { arrows, placed, tags, cam } = cbv.view;
    const told = new Set([...placed, ...tags].map((x) => x.node));
    const name = ({ a, b }) => `${a.path || a.name} > ${b.path || b.name}`;
    const point = ({ p, m, q }, t) => ({
      x: (1 - t) ** 2 * p.x + 2 * t * (1 - t) * m.x + t * t * q.x,
      y: (1 - t) ** 2 * p.y + 2 * t * (1 - t) * m.y + t * t * q.y,
    });
    const isThrough = (arrow) =>
      placed.some(({ x, y, w, h }) => {
        for (let t = 0; t <= 1; t += 0.02) {
          const at = point(arrow, t);
          if (at.x > x && at.x < x + w && at.y > y && at.y < y + h) return true;
        }
        return false;
      });
    // A box that is hardly larger than an arrow head has no room for more than one.
    const isSmall = (n) => Math.min(cam.rect(n).w, cam.rect(n).h) < 55;
    const meets = (key, box) => (x) =>
      !isSmall(x[box]) && arrows.some((y) => y !== x && Math.hypot(y[key].x - x[key].x, y[key].y - x[key].y) < 10);
    return {
      count: arrows.length,
      short: arrows.filter(({ p, q }) => Math.hypot(q.x - p.x, q.y - p.y) < 30).map(name),
      piled: [...arrows.filter(meets('p', 'a')), ...arrows.filter(meets('q', 'b'))].map(name),
      unnamed: arrows.filter(({ a, b }) => !told.has(a) || !told.has(b)).map(name),
      through: arrows.filter(isThrough).map(name),
    };
  });

for (const repo of ['own', 'big'])
  for (const size of ['desktop', 'phone', 'side']) {
    test(`${repo}, ${size}: every arrow of the first view can be followed from one name to another`, () =>
      open({ repo, size }, async (page) => {
        const { count, short, piled, unnamed, through } = await faults(page);
        assert.ok(count >= 3 && count <= (size === 'desktop' ? 8 : 5), `${count} arrows`);
        assert.deepEqual({ short, piled, unnamed }, { short: [], piled: [], unnamed: [] });
        // On a phone names are about as wide as their boxes, and there is not always a way around.
        const most = size === 'desktop' ? 1 / 3 : 0.6;
        assert.ok(through.length <= count * most, `${through.length} of ${count} run through a name: ${through.join(', ')}`);
      }));

    test(`${repo}, ${size}: so can those around whatever is chosen, and there are no others`, () =>
      open({ repo, size }, async (page) => {
        const areas = await page.evaluate(() => cbv.root.regions.map((r) => r.path));
        let seen = 0;
        for (const area of areas.slice(0, 14)) {
          const others = await page.evaluate((path) => {
            const n = cbv.root.regions.find((r) => r.path === path);
            cbv.select(n);
            cbv.view.draw();
            return cbv.view.arrows.filter(({ a, b }) => a !== n && b !== n).length;
          }, area);
          const { count, short, piled, unnamed } = await faults(page);
          assert.equal(others, 0, `${others} arrows have nothing to do with ${area}`);
          assert.ok(count <= (size === 'desktop' ? 16 : 8), `${count} arrows around ${area}`);
          assert.deepEqual({ short, piled, unnamed }, { short: [], piled: [], unnamed: [] }, area);
          seen += count;
        }
        assert.ok(seen > 5, `${seen} arrows in all`);
      }));
  }

for (const size of ['desktop', 'side'])
  test(`${size}: whoever goes into a folder sees how what is in it hangs together`, () =>
    open({ size }, async (page) => {
      const found = await page.evaluate(() => {
        const out = [];
        const visit = (n) => {
          if (n.type !== 'dir') return;
          const { cam: camera } = cbv.view;
          const isCloser = camera.viewOf(n)[2] > camera.fit(cbv.root)[2] * 1.1; // or it is nearly the whole map
          if (n !== cbv.root && n.region && n.links?.length && isCloser) {
            cbv.go(n);
            cbv.view.cam.land();
            cbv.view.draw();
            const own = cbv.view.arrows.filter(({ a, b }) => n.links.some((l) => l[0] === a && l[1] === b));
            const { arrows, cam } = cbv.view;
            const r = cam.rect(n);
            const slack = 6;
            const isOut = (x, y) => x < r.x - slack || x > r.x + r.w + slack || y < r.y - slack || y > r.y + r.h + slack;
            const strays = own.filter((x) =>
              cbv.view.lines[arrows.indexOf(x)].xs.some((X, i) => isOut(X, cbv.view.lines[arrows.indexOf(x)].ys[i])),
            );
            const ghosts = arrows.filter((x) => !own.includes(x));
            out.push([n.path, n.links.length, Math.max(0, ...own.map((x) => x.alpha)), strays.length, ghosts.length]);
          }
          n.kids.forEach(visit);
        };
        visit(cbv.root);
        return out;
      });
      assert.ok(found.length > 2, `${found.length} folders`);
      for (const [path, links, alpha, strays, ghosts] of found) {
        assert.ok(alpha >= 0.45, `${path} has ${links} links, the clearest at ${alpha}`);
        assert.equal(strays, 0, `${strays} arrows in ${path} go out of it and back`);
        assert.equal(ghosts, 0, `${ghosts} arrows in ${path} are those of the whole map`);
      }
    }));

for (const repo of ['own', 'big'])
  test(`${repo}: a file seen from afar is no knot of arrows, and no tag lies on a foreign folder`, () =>
    open({ repo }, async (page) => {
      const found = await page.evaluate(() => {
        const files = [];
        const visit = (n) => (n.type === 'dir' ? n.kids.forEach(visit) : files.push(n));
        visit(cbv.root);
        files.sort((a, b) => b.lines - a.lines);
        const holds = (a, n) => a === n || (n.path || '').startsWith(`${a.path}/`) || a.path.startsWith(`${n.path}/`);
        const over = ({ x, y, w, h }, px, py) => px >= x && px <= x + w && py >= y && py <= y + h;
        const out = { most: 0, astray: [], covered: [], seen: 0, twice: [] };
        for (const f of files.slice(0, 40)) {
          cbv.select(f);
          cbv.view.draw();
          const { tags, arrows, away, cam } = cbv.view;
          out.most = Math.max(out.most, tags.length - away.size);
          out.seen += arrows.length;
          const ends = arrows.map(({ a, b, kind }) => `${a.path} > ${b.path} ${kind || ''}`);
          out.twice.push(...ends.filter((x, i) => ends.indexOf(x) !== i));
          for (const tag of tags) {
            if (away.has(tag.node)) continue;
            const at = cbv.root.regions.find((r) => over(cam.rect(r), tag.x + tag.w / 2, tag.y + tag.h / 2));
            if (at && !holds(at, tag.node)) out.astray.push(`${tag.text} on ${at.path}`);
            if (arrows.some(({ q }) => over(tag, q.x, q.y))) out.covered.push(tag.text);
          }
        }
        return out;
      });
      assert.ok(found.seen > 20, `${found.seen} arrows`);
      assert.ok(found.most <= 5, `${found.most} tags at once`);
      assert.deepEqual([found.astray, found.twice], [[], []]);
      assert.ok(found.covered.length < found.seen / 20, `tags cover ${found.covered.length} of ${found.seen} heads`);
    }));

test('arrows and tags to what is out of view have a place, also where both boxes line up', () =>
  open({}, async (page) => {
    const bad = await page.evaluate(() => {
      const out = [];
      const { view } = cbv;
      const whole = view.cam.fit(cbv.root)[2];
      for (const f of cbv.graph.files.filter((x) => x.parent && x.lines > 100))
        for (const k of [1.4, 2.2, 3]) {
          cbv.select(f);
          view.cam.set([f.x + f.w / 2, f.y + f.h / 2, whole * k]);
          // As if another lay exactly above or beside it.
          view.away.clear();
          view.draw();
          for (const [n, spot] of view.away) if (!Number.isFinite(spot.x + spot.y)) out.push(`${f.path}: ${n.path}`);
          for (const { a, b, p, q } of view.arrows)
            if (!Number.isFinite(p.x + p.y + q.x + q.y)) out.push(`${a.path} > ${b.path}`);
        }
      const [a, b] = cbv.graph.files.filter((x) => x.parent).sort((x, y) => x.y - y.y).filter((_, i, all) => !i || i === all.length - 1); // prettier-ignore
      b.x = a.x + a.w / 2 - b.w / 2;
      view.cam.set([a.x + a.w / 2, a.y, whole * 4]);
      view.draw();
      view.away.clear();
      view.putAside(a, [b]);
      const spot = view.away.get(b);
      if (!spot || !Number.isFinite(spot.x + spot.y) || !/[↓↑]/.test(spot.text))
        out.push(`straight below: ${JSON.stringify(spot)}`);
      return out;
    });
    assert.deepEqual(bad, []);
  }));

test('arrows do not flicker while the pointer sweeps over the map', () =>
  open({ repo: 'big' }, async (page) => {
    const spots = await page.evaluate(() => {
      const { cam, named } = cbv.view;
      const rects = cbv.root.regions.filter((n) => named.has(n)).map((n) => cam.rect(n));
      return rects.map((r) => [r.x + r.w / 2, r.y + r.h / 2]).slice(0, 10);
    });
    assert.ok(spots.length >= 8);
    await page.mouse.move(...spots[0]);
    await page.waitForFunction(() => cbv.view.settled);
    await page.settle();
    await page.evaluate(() => {
      const { view } = cbv;
      const before = view.onframe;
      self.seen = { arrows: new Set(), boxes: new Set(), moves: [] };
      addEventListener('pointermove', () => self.seen.moves.push(performance.now()));
      view.onframe = () => {
        before();
        self.seen.arrows.add(view.arrows.map(({ a, b }) => `${a.path}>${b.path}`).join());
        self.seen.boxes.add(view.hover?.path);
      };
    });
    for (const spot of spots) {
      await page.mouse.move(...spot, { steps: 3 });
      await page.waitForTimeout(40);
    }
    const seen = await page.evaluate(() => {
      const { arrows, boxes, moves } = self.seen;
      // A slow machine sends the moves so late that the pointer does rest in between.
      const rests = [...moves, performance.now()].filter((at, i, all) => i && at - all[i - 1] > 100).length;
      return { arrows: arrows.size, boxes: boxes.size, rests };
    });
    assert.ok(seen.boxes > 4, `the frame follows the pointer: ${seen.boxes} boxes`);
    assert.ok(seen.arrows <= 2 + seen.rests, `${seen.arrows} sets of arrows, ${seen.rests} rests`);
    await page.waitForFunction(() => cbv.view.settled && cbv.view.settled === cbv.view.hover);
  }));

test('what is out of view has a tag at the edge that leads there, and names come before arrows', () =>
  open({ repo: 'big' }, async (page) => {
    const tag = await page.evaluate(() => {
      const { view } = cbv;
      const { cam } = view;
      const busiest = [...cbv.root.regions].sort((x, y) => cbv.relations(y).out.length - cbv.relations(x).out.length)[0];
      cbv.select(busiest);
      const [x, y, k] = cam.fit(busiest);
      cam.set([x, y, Math.min(k, cam.fit(cbv.root)[2] * 2.2)]);
      view.draw();
      const found = [...view.away.values()][0];
      return (
        found && {
          x: found.x + found.w / 2,
          y: found.y + found.h / 2,
          text: found.text,
          path: found.node.path,
          name: found.node.name,
        }
      );
    });
    assert.ok(tag, 'something is out of view');
    assert.match(tag.text, /^← | [→↑↓]$/);
    assert.ok(tag.text.includes(tag.name));
    await page.mouse.click(tag.x, tag.y);
    assert.equal(await page.evaluate(() => cbv.view.selected.path), tag.path);
    const wrong = await page.evaluate(() => {
      cbv.home();
      cbv.view.cam.land();
      cbv.view.draw();
      return cbv.view.placed.filter((l) => cbv.view.arrowAt(l.x + l.w / 2, l.y + l.h / 2, 14)).map((l) => l.node.name);
    });
    assert.deepEqual(wrong, [], 'a click on a name means the name');
  }));

for (const repo of ['own', 'big']) {
  test(`${repo}: few arrows at any zoom, and none that only passes by`, () =>
    open({ repo }, async (page) => {
      const seen = await page.evaluate(() => {
        const { view } = cbv;
        const { cam } = view;
        const out = [];
        for (const area of [...cbv.root.regions].sort((a, b) => b.weight - a.weight).slice(0, 6)) {
          for (const share of [0.25, 0.45, 0.7, 1.1, 2]) {
            cam.set(cam.fit(area, share * (cam.fit(area)[2] / 0.94)));
            view.draw();
            const inside = (r) => Math.min(r.x + r.w, cam.w - cam.inset.r) > Math.max(r.x, 0) && r.y + r.h > 0 && r.y < cam.h;
            const box = cam.rect(area);
            const closer = cam.k / cam.fit(cbv.root)[2] > 1.5;
            // Beside a narrow area there may be a larger one, and arrows in that are in nobody's way.
            const visible = (n) => {
              const r = cam.rect(n);
              const along = (from, size, all) => Math.max(0, Math.min(from + size, all) - Math.max(from, 0));
              return along(r.x, r.w, cam.w - cam.inset.r) * along(r.y, r.h, cam.h);
            };
            const isMain = cbv.root.regions.every((n) => visible(n) <= visible(area));
            const large = closer && isMain && Math.max(box.w / (cam.w - cam.inset.r), box.h / cam.h) > 0.75;
            const inArea = (n) => {
              for (let p = n; p; p = p.parent) if (p === area) return true;
              return false;
            };
            out.push({
              at: `${area.path} x${share}`,
              count: view.arrows.length,
              loose: view.arrows.filter(({ a, b }) => !inside(cam.rect(a)) || !inside(cam.rect(b))).length,
              passing: large ? view.arrows.filter(({ a, b }) => !inArea(a) && !inArea(b)).length : 0,
            });
          }
        }
        return { out, most: view.arrowCount * 2 };
      });
      for (const { at, count, loose, passing } of seen.out) {
        assert.ok(count <= seen.most, `${count} arrows at ${at}`);
        assert.equal(loose, 0, `${loose} arrows from or to somewhere else at ${at}`);
        assert.equal(passing, 0, `${passing} arrows cross ${at} on their way`);
      }
    }));
}

test('the pointer passing over a box draws a handful of arrows, a click draws more', () =>
  open({ repo: 'big' }, async (page) => {
    const busiest = `root.regions.map((r) => [r, root.areaLinks.filter((l) => l[1] === r).length]).sort((a, b) => b[1] - a[1])[0][0]`;
    const at = await centreOf(page, busiest);
    const count = () =>
      page.evaluate(() => cbv.view.arrows.filter(({ a, b }) => [a, b].includes(cbv.view.selected || cbv.view.settled)).length);
    await page.mouse.move(...at);
    await page.waitForFunction(() => cbv.view.settled);
    await page.settle();
    const glance = await count();
    await page.mouse.click(...at);
    await page.settle();
    const chosen = await count();
    assert.ok(glance > 0 && glance <= 10 && chosen >= glance && chosen <= 16, `${glance} on hover, ${chosen} on click`);
  }));

test('names are written after the arrows, with a rim, and the numbers of a path after the names', () =>
  open({}, async (page) => {
    const log = await page.evaluate(() => {
      const { view } = cbv;
      const from = cbv.graph.syms.find((s) => s.name === 'layout' && s.file.path === 'viewer/layout.js');
      const to = cbv.graph.syms.find((s) => s.name === 'charWidth');
      cbv.trace(from, to);
      view.cam.land();
      const calls = [];
      const { g } = view;
      const real = { strokeText: g.strokeText, fillText: g.fillText, quadraticCurveTo: g.quadraticCurveTo };
      for (const name of Object.keys(real))
        g[name] = (...args) => {
          calls.push([name, String(args[0])]);
          real[name].apply(g, args);
        };
      const record = () => {
        calls.length = 0;
        view.draw();
        return calls.slice();
      };
      const path = record();
      const steps = cbv.pair.steps?.length;
      cbv.home();
      view.cam.land();
      const home = record();
      cbv.select(cbv.graph.files.find((f) => f.path === 'src/parse.js')); // most names are dimmed then
      const chosen = record();
      Object.assign(g, real);
      return { path, home, chosen, steps, area: cbv.root.regions.map((r) => r.name) };
    });
    for (const list of [log.home, log.chosen]) {
      const last = list.findLastIndex(([name]) => name === 'quadraticCurveTo');
      const names = list.map(([name, text], i) => [name, text, i]).filter(([, text]) => log.area.includes(text));
      assert.ok(last >= 0 && names.length > 2);
      for (const [name, text, i] of names) assert.ok(i > last, `${name} ${text} lies under an arrow`);
      assert.ok(names.some(([name]) => name === 'strokeText'));
    }
    assert.ok(log.steps > 2, `${log.steps} steps`);
    const digits = log.path.filter(([name]) => name === 'fillText').slice(-3);
    assert.ok(
      digits.every(([, text]) => /^\d$/.test(text)),
      `last drawn: ${digits}`,
    );
  }));

test('between a new map and its first frame, the pointer finds nothing of the old one', () =>
  open({}, async (page) => {
    const found = await page.evaluate(() => {
      const { view } = cbv;
      cbv.go(cbv.nodeAt('viewer'));
      view.cam.land();
      view.draw();
      const spots = view.lines.map((p) => [p.xs[p.xs.length >> 1], p.ys[p.ys.length >> 1]]);
      const before = spots.filter((p) => view.arrowAt(...p, 5)).length;
      cbv.setClass(1, !cbv.shown[1]);
      return [before > 0, spots.filter((p) => view.arrowAt(...p, 5) || view.tagAt(...p)).length];
    });
    assert.deepEqual(found, [true, 0]);
  }));
