// What a small project looks like, against pictures of it that somebody has looked at: test/browser/look.
// After a change that is meant to be seen: CBV_LOOK=write node --test test/browser/look.test.js, and look at them.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { maps } from './helpers.js';

const open = maps(['shop']);
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'look');
const isWriting = process.env.CBV_LOOK === 'write';
const FAR = 20; // out of 255: more than what a font drawn a little differently makes of a pixel, seen from afar
const MOST = 0.001; // so much of a picture may be that far off

const file = (name) => `cbv.graph.files.find((f) => f.path.endsWith('${name}'))`;
const SCENES = [
  ['whole-light', {}, ''],
  ['whole-dark', { colorScheme: 'dark' }, ''],
  ['chosen-light', {}, `cbv.select(${file('Order.cs')})`],
  ['chosen-dark', { colorScheme: 'dark' }, `cbv.select(${file('Order.cs')})`],
  ['code-dark', { colorScheme: 'dark' }, `cbv.go(${file('Order.cs')}.syms[0])`],
  ['phone-light', { size: 'phone', hasTouch: true }, `cbv.select(${file('Order.cs')})`],
  ['phone-dark', { size: 'phone', hasTouch: true, colorScheme: 'dark' }, ''],
];

before(() => fs.mkdirSync(DIR, { recursive: true }));
after(() => {
  const known = new Set(SCENES.map(([name]) => `${name}.jpg`));
  assert.deepEqual(
    fs.readdirSync(DIR).filter((f) => !known.has(f)),
    [],
    'pictures of nothing',
  );
});

/** How much of two pictures differs, both seen from four times as far, by how much at most, and where most. */
const difference = (page, pictures) =>
  page.evaluate(
    async ([all, far]) => {
      const [a, b] = await Promise.all(
        all.map(async (data) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
          const canvas = new OffscreenCanvas(Math.round(image.width / 4), Math.round(image.height / 4));
          const g = canvas.getContext('2d', { willReadFrequently: true });
          g.imageSmoothingQuality = 'high';
          g.drawImage(image, 0, 0, canvas.width, canvas.height);
          return g.getImageData(0, 0, canvas.width, canvas.height);
        }),
      );
      if (a.width !== b.width || a.height !== b.height) return { share: 1, worst: 255, places: 'its size' };
      const cells = new Map();
      let [off, worst] = [0, 0];
      for (let i = 0; i < a.data.length; i += 4) {
        const by = Math.max(...[0, 1, 2].map((k) => Math.abs(a.data[i + k] - b.data[i + k])));
        worst = Math.max(worst, by);
        if (by <= far) continue;
        off++;
        const [x, y] = [(i / 4) % a.width, Math.floor(i / 4 / a.width)].map((v) => Math.floor(v / 25) * 100);
        cells.set(`${x},${y}`, (cells.get(`${x},${y}`) || 0) + 1);
      }
      const most = [...cells].sort((p, q) => q[1] - p[1]).slice(0, 8);
      return { share: (off * 4) / a.data.length, worst, places: most.map(([at, n]) => `${at} (${n})`).join(', ') };
    },
    [pictures.map((x) => x.toString('base64')), FAR],
  );

for (const [name, options, scene] of SCENES)
  test(`it looks as it did: ${name}`, () =>
    open({ repo: 'shop', ...options }, async (page) => {
      if (scene) await page.evaluate(scene);
      await page.settle();
      await page.waitForTimeout(250); // the key and the panel follow a moment later
      const now = await page.screenshot({ animations: 'disabled', type: 'jpeg', quality: 70 });
      const known = path.join(DIR, `${name}.jpg`);
      if (isWriting) return fs.writeFileSync(known, now);
      const { share, worst, places } = await difference(page, [fs.readFileSync(known), now]);
      if (share > MOST && process.env.CBV_RECORDS) {
        fs.mkdirSync(process.env.CBV_RECORDS, { recursive: true });
        fs.writeFileSync(path.join(process.env.CBV_RECORDS, `look-${name}.jpg`), now);
      }
      assert.ok(
        share <= MOST,
        `${(100 * share).toFixed(2)} % of ${name}.jpg looks different, by ${worst} at most; near ${places}`,
      );
    }));
