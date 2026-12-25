// Classes on the screen: what the panel says about one, about its parts in other files and about overloads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { maps } from './helpers.js';

const open = maps(['shop']);
const AT = "cbv.nodeAt('src/Shop/Order.cs:Order')";
const rows = (page, title) =>
  page.evaluate((t) => {
    const head = [...document.querySelectorAll('#card h2')].find((h) => h.firstChild.textContent === t);
    return [...(head?.nextElementSibling.querySelectorAll('.row') || [])].map((r) => r.querySelector('b').textContent);
  }, title);

for (const colorScheme of ['light', 'dark']) {
  test(`${colorScheme}: the card of a class lists its members and its other parts`, () =>
    open({ repo: 'shop', colorScheme }, async (page) => {
      await page.evaluate(`cbv.go(${AT})`);
      assert.deepEqual(await rows(page, 'Members'), ['Order(int)', 'Order(string)', 'Total', 'Pay(int)', 'Pay(decimal, string)']);
      assert.deepEqual(await rows(page, 'Other parts'), ['Order.Rules.cs', 'Order.Generated.cs']);
      assert.equal(await page.textContent('#card .sub'), 'Class, src/Shop/Order.cs:4');
      // Who uses a part uses the class, whichever part one looks at.
      const used = await rows(page, 'Used by');
      assert.ok(used.includes('Till.Close'), used.join());
      await page.click('#card .row:has-text("Order.Rules.cs")');
      assert.deepEqual(await rows(page, 'Used by'), used);
      assert.deepEqual(await rows(page, 'Members'), ['Check']);
    }));
}

test('a file with one class lists what is in the class', () =>
  open({ repo: 'shop' }, async (page) => {
    await page.evaluate("cbv.go(cbv.nodeAt('src/Shop/Till.cs'))");
    assert.deepEqual(await rows(page, 'In this file'), ['Till', 'Close']);
  }));

test('search shows a class once, and tells overloads apart', () =>
  open({ repo: 'shop' }, async (page) => {
    await page.fill('#q', 'Order');
    const hits = () =>
      page.evaluate(() => cbv.finder.hits.filter((x) => x.node).map(({ node }) => `${node.type} ${node.path || node.name}`));
    assert.equal((await hits()).filter((h) => h === 'sym Order').length, 3, 'the class and two constructors');
    await page.fill('#q', 'Pay');
    const names = await page.locator('#hits b').allTextContents();
    assert.deepEqual(names.sort(), ['Order.Pay(decimal, string)', 'Order.Pay(int)']);
  }));

test('on a phone the areas have names before the folder around them has room for its own', () =>
  open({ repo: 'shop', size: 'phone', hasTouch: true, isMobile: true }, async (page) => {
    const { bare, big } = await page.evaluate(() => {
      const { view, root } = cbv;
      view.draw();
      const all = [...root.regions].filter((r) => {
        const { w, h } = view.cam.rect(r);
        return w > 90 && h > 40;
      });
      return { big: all.length, bare: all.filter((r) => !view.named.has(r)).map((r) => r.path) };
    });
    assert.ok(big > 1);
    assert.deepEqual(bare, []);
  }));
