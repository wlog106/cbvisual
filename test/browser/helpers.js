import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { writeSingle } from '../../src/emit.js';
import { ROOT, fakeRepo, modelOf, withProject } from '../helpers.js';

export const SIZES = {
  desktop: [1440, 900],
  laptop: [1100, 700],
  edge: [861, 700],
  tablet: [860, 1000],
  phone: [390, 844],
  small: [360, 640],
};

/**
 * One browser and one set of maps for a test file. `open` gives a fresh page with a map in it and
 * fails the test if the page logs an error.
 */
export function maps(repos = ['own']) {
  const state = {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-pages-'));
  before(async () => {
    const make = {
      own: () => modelOf(ROOT, 'cbvisual'),
      big: () => withProject(fakeRepo({ seed: 5, packages: 70, biggest: 80 }), (d) => modelOf(d, 'made-up')),
    };
    for (const name of repos) writeSingle(await make[name](), path.join(dir, `${name}.html`));
    state.browser = await chromium.launch();
  });
  after(async () => {
    await state.browser?.close();
    fs.rmSync(dir, { recursive: true });
  });

  return async function open({ repo = 'own', size = 'desktop', ...context } = {}, fn) {
    const [width, height] = SIZES[size];
    const ctx = await state.browser.newContext({
      viewport: { width, height },
      locale: 'zh-TW',
      reducedMotion: 'reduce',
      ...context,
    });
    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      page.map = pathToFileURL(path.join(dir, `${repo}.html`)).href;
      page.settle = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      page.start = async () => {
        await page.goto(page.map);
        await page.waitForFunction(() => self.cbv);
        await page.evaluate(() => document.fonts.ready);
        await page.settle();
      };
      await page.start();
      await fn(page);
      assert.deepEqual(errors, [], 'the page logged errors');
    } finally {
      await ctx.close();
    }
  };
}

/** Pixel at the centre of a node, given as an expression over `graph` and `root`. */
export function centreOf(page, find) {
  return page.evaluate((source) => {
    const node = new Function('graph', 'root', `return ${source}`)(cbv.graph, cbv.root);
    const r = cbv.view.cam.rect(node);
    return [r.x + r.w / 2, r.y + r.h / 2];
  }, find);
}
