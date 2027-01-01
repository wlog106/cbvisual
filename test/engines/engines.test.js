// The map in the browsers that other people have: CBV_ENGINES=firefox,webkit npm run test:engines
// What test/browser asks of Chromium in detail is asked of these once: does it work at all?
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as playwright from 'playwright';
import { writeSingle } from '../../src/emit.js';
import { ROOT, modelOf } from '../helpers.js';

const RECORDS = process.env.CBV_RECORDS;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-engines-'));
const map = path.join(dir, 'map.html');
before(async () => writeSingle(await modelOf(ROOT, 'cbvisual'), map));
after(() => fs.rmSync(dir, { recursive: true }));

for (const engine of (process.env.CBV_ENGINES || 'chromium').split(','))
  for (const colorScheme of ['light', 'dark'])
    test(`${engine}, ${colorScheme}: look, zoom, search, read, save a picture`, async () => {
      const browser = await playwright[engine].launch();
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme, reducedMotion: 'reduce' });
        page.setDefaultTimeout(10_000);
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        // For a picture of WebKit, Playwright writes a style into the page, which the page refuses, as it should.
        let isShooting = false;
        const isOurs = (m) => m.type() === 'error' && !(isShooting && /^Refused to apply a stylesheet/.test(m.text()));
        page.on('console', (m) => isOurs(m) && errors.push(m.text()));
        const shoot = async (name) => {
          if (!RECORDS) return;
          fs.mkdirSync(RECORDS, { recursive: true });
          isShooting = true;
          await page.screenshot({ path: path.join(RECORDS, `${engine}-${colorScheme}-${name}.png`) });
          await settle(); // so that what it says has arrived
          isShooting = false;
        };
        const settle = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await page.goto(pathToFileURL(map).href);
        await page.waitForFunction(() => self.cbv);
        await settle();
        await shoot('whole');
        const names = await page.evaluate(() => cbv.view.labels.length);
        assert.ok(names > 10, `${names} names`);
        // The canvas is painted, and in the colours of the theme.
        const ground = await page.evaluate(() => [...cbv.map.getContext('2d').getImageData(3, 300, 1, 1).data]);
        assert.ok(colorScheme === 'dark' ? ground[0] < 60 : ground[0] > 200, String(ground));

        const spot = await page.evaluate(() => {
          const r = cbv.view.cam.rect(cbv.graph.files.find((f) => f.path === 'viewer/panel.js'));
          return [r.x + r.w / 2, r.y + r.h / 2];
        });
        await page.mouse.click(...spot);
        await settle();
        assert.match(page.url(), /#viewer\/panel\.js/);
        assert.ok(await page.evaluate(() => cbv.view.arrows.length));
        await shoot('chosen');
        const scale = () => page.evaluate(() => cbv.view.cam.k);
        const was = await scale();
        for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
        await page.waitForTimeout(200);
        assert.ok((await scale()) > was * 1.2);

        await page.keyboard.press('/');
        await page.keyboard.type('camera.zoomat');
        await page.keyboard.press('Enter');
        await settle();
        assert.equal(await page.innerText('#card h1'), 'Camera.zoomAt');
        await shoot('code');
        const [file] = await Promise.all([page.waitForEvent('download'), page.click('#picture')]);
        assert.ok(fs.statSync(await file.path()).size > 10_000);
        await page.goBack();
        await page.waitForFunction(() => cbv.view.selected?.path === 'viewer/panel.js');
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    });
