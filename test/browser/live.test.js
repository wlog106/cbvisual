// The map served by --serve: it follows the code, and the person looking at it keeps their place.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { serve } from '../../src/serve.js';
import { fakeRepo, withProject } from '../helpers.js';

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser?.close());

test('an edit shows up without a reload, marked, and nothing jumps', () =>
  withProject(fakeRepo({ seed: 9, packages: 12, biggest: 12 }), async (dir) => {
    const git = (...args) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
    git('init', '-qb', 'main');
    git('add', '-A');
    git('commit', '-qm', 'one');
    const live = await serve(dir, { port: 0, since: 'main', log() {} });
    const page = await browser.newPage({ viewport: { width: 1300, height: 850 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(live.url);
      await page.waitForFunction(() => self.cbv);
      assert.match(await page.innerText('#card'), /Nothing has changed since main/);
      // Stand in front of one function of a middling package.
      const spot = await page.evaluate(() => {
        const s = cbv.graph.syms.filter((x) => x.l1 - x.l0 > 8)[5];
        cbv.go(s);
        self.stay = 'same page';
        const r = cbv.view.cam.rect(s);
        return { path: s.file.path, name: s.name, x: r.x, y: r.y, size: cbv.view.cam.lineHeight(s.file) };
      });
      const other = await page.evaluate(
        (p) => cbv.graph.files.find((f) => f.path !== p && f.parent && f.lang === 'go').path,
        spot.path,
      );
      fs.appendFileSync(path.join(dir, other), '\nfunc Added() {\n\tprintln("new")\n}\n');
      await page.waitForFunction(() => cbv.graph.syms.some((s) => s.name === 'Added'));
      const later = await page.evaluate(() => {
        const s = cbv.view.selected;
        const r = cbv.view.cam.rect(s);
        const added = cbv.graph.syms.find((x) => x.name === 'Added');
        return {
          stay: self.stay,
          path: s.file.path,
          name: s.name,
          x: r.x,
          y: r.y,
          size: cbv.view.cam.lineHeight(s.file),
          marked: added.changed,
          files: cbv.view.changes.map((f) => f.path),
        };
      });
      assert.equal(later.stay, 'same page', 'the page was not reloaded');
      assert.deepEqual([later.path, later.name], [spot.path, spot.name], 'the selection stays');
      assert.ok(
        Math.abs(later.size / spot.size - 1) < 0.02 && Math.hypot(later.x - spot.x, later.y - spot.y) < 25,
        `the view moved: ${JSON.stringify([spot, later])}`,
      );
      assert.equal(later.marked, true);
      assert.deepEqual(later.files, [other]);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      live.close();
    }
  }));
