// Pictures of a map in light and dark, on a desk and on a phone, to look at after a change:
//   node bin/cbvisual.js . -o out/map.html && node tools/pictures.js out/map.html out/pictures
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, devices } from 'playwright';

const [map, dir] = process.argv.slice(2);
if (!dir) {
  console.error('node tools/pictures.js <map.html> <folder>');
  process.exit(2);
}
fs.mkdirSync(dir, { recursive: true });
const SCREENS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  phone: devices['iPhone 13'],
};
/** What to look at. Each starts from the whole map. */
const SCENES = {
  whole: () => {},
  chosen: () => cbv.select(cbv.root.regions.toSorted((a, b) => b.weight - a.weight)[0]),
  folder: () => cbv.go(cbv.root.kids.toSorted((a, b) => b.lines - a.lines)[0]),
  code: () => cbv.go(cbv.graph.syms.toSorted((a, b) => b.weight - a.weight)[0]),
  arrow: () => {
    const [[a, b]] = cbv.root.areaLinks;
    cbv.showArrow(a, b, { fly: true });
  },
  history: () => cbv.setColour(cbv.heats[0] || 'area'), // the last one: it stays
};

const browser = await chromium.launch();
const shoot = async (screen, colorScheme) => {
  const context = await browser.newContext({ ...SCREENS[screen], colorScheme, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(pathToFileURL(map).href);
  await page.waitForFunction(() => self.cbv);
  await page.evaluate(() => document.fonts.ready);
  for (const [name, scene] of Object.entries(SCENES)) {
    await page.evaluate(() => cbv.home());
    await page.evaluate(scene);
    await page.waitForTimeout(250); // the panel follows a moment later
    await page.screenshot({ path: path.join(dir, `${screen}-${colorScheme}-${name}.png`) });
  }
  await context.close();
};
await Promise.all(Object.keys(SCREENS).flatMap((s) => ['light', 'dark'].map((c) => shoot(s, c))));
await browser.close();
console.log(`${fs.readdirSync(dir).length} pictures in ${dir}`);
