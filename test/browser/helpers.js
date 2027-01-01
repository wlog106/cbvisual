import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { writeSingle } from '../../src/emit.js';
import { ROOT, SHOP, fakeRepo, modelOf, withProject } from '../helpers.js';

export const SIZES = {
  desktop: [1440, 900],
  laptop: [1100, 700],
  edge: [861, 700],
  tablet: [860, 1000],
  phone: [390, 844],
  small: [360, 640],
  side: [844, 390], // a phone, held sideways
};

/** With a history that is made up: a checkout in CI has only its last commit. One file has none. */
export function aged(model) {
  model.history = { asOf: Date.UTC(2026, 5, 1) / 1000, days: 365, from: null };
  const last = model.files.length - 1;
  model.files.forEach((f, i) => (f.h = i === last ? undefined : [[3, 20, 60, 200, 800, 2000][i % 6], (i * 7) % 23]));
  return model;
}

const RECORDS = process.env.CBV_RECORDS; // a folder for what failed; set in CI, for recording takes time
let failures = 0;

/** Run fn in a browser context and close it. If it fails, keep a trace and a picture of every page. */
export async function recorded(ctx, fn) {
  if (RECORDS) {
    fs.mkdirSync(RECORDS, { recursive: true });
    await ctx.tracing.start({ snapshots: true, screenshots: true });
  }
  try {
    return await fn();
  } catch (e) {
    if (RECORDS) {
      const what = String(e.message).replace(/\W+/g, '-').slice(0, 60);
      const base = path.join(RECORDS, `${path.basename(process.argv[1], '.test.js')}-${++failures}-${what}`);
      for (const [i, page] of ctx.pages().entries()) await page.screenshot({ path: `${base}-${i}.png` }).catch(() => {});
      await ctx.tracing.stop({ path: `${base}.zip` });
    }
    throw e;
  } finally {
    await ctx.close();
  }
}

/**
 * One browser and one set of maps for a test file. `open` gives a fresh page with a map in it and
 * fails the test if the page logs an error.
 */
export function maps(repos = ['own']) {
  const state = {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-pages-'));
  before(async () => {
    const long = 'word '.repeat(60);
    const wide = (mark, words) =>
      `package odd\n\n${mark} one:\tafter ${words}\n${`${mark} ${words}\n`.repeat(12)}var ${words.replace(/\W+/g, 'x').slice(0, 9)} = 1 ${mark} ${words}\n`;
    const odd = {
      'go.mod': 'module odd\n',
      'alone.go': 'package odd\n\n// nothing here is used\n',
      'wide_en.go': wide('//', long),
      'wide_zh.go': wide('//', '這是一段很長的中文註解，用來確認每個字都算兩格寬。'.repeat(8)),
      'wide_mixed.go': wide('//', `${'中文 and English 混在一起 '.repeat(9)}`),
      'constructor/a.go': 'package constructor\n\nfunc A() {}\n',
      'toString/b.go': 'package toString\n\nfunc B() {}\n',
    };
    const make = {
      odd: () => withProject(odd, (d) => modelOf(d, 'odd')),
      shop: () => withProject(SHOP, (d) => modelOf(d, 'shop')),
      own: async () => aged(await modelOf(ROOT, 'cbvisual')),
      big: () => withProject(fakeRepo({ seed: 5, packages: 70, biggest: 80 }), (d) => modelOf(d, 'made-up')),
    };
    for (const name of repos) writeSingle(await make[name](), path.join(dir, `${name}.html`));
    // Letters have the same shape whatever the system makes of fonts.
    state.browser = await chromium.launch({ args: ['--font-render-hinting=none', '--disable-lcd-text'] });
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
    await recorded(ctx, async () => {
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
    });
  };
}

/**
 * Pixel at the centre of a node, given as an expression over `graph` and `root`. Waits for a frame
 * first: which names can be clicked is known once they are drawn.
 */
export async function centreOf(page, find) {
  await page.settle();
  return page.evaluate((source) => {
    const node = new Function('graph', 'root', `return ${source}`)(cbv.graph, cbv.root);
    const r = cbv.view.cam.rect(node);
    return [r.x + r.w / 2, r.y + r.h / 2];
  }, find);
}
