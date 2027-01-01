// What each arrow in PHP should point at. The small programs are in test/php/cases.txt, each about something that once
// went wrong or easily could; where their arrows go was written down by PHPStan. Here stands what is not about arrows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse, arrowsOf } from '../src/analyse.js';
import { summarise } from '../src/docs.js';
import { markEntries } from '../src/entries.js';
import { CLASS, classify } from '../src/scan.js';
import { programs, compared } from '../tools/accuracy/cases.js';
import { docOf, signature } from '../viewer/excerpt.js';
import { tokenize } from '../viewer/highlight.js';
import { Graph } from '../viewer/graph.js';
import { arrows, modelOf, random, rounds, text, withProject } from './helpers.js';

const file = (path, src) => ({ path, dir: '', lang: 'php', cls: CLASS.code, src });

test('php: arrows go where PHPStan says', async () => {
  const { is, wouldBe } = await compared('php');
  const lines = (a, b) => a.split('\n').filter((l) => !b.includes(`${l}\n`));
  const hint = 'If this is better than before: node tools/accuracy/cases.js php --marks';
  assert.equal(
    lines(wouldBe, is).join('\n'),
    lines(is, wouldBe).join('\n'),
    `The arrows of test/php/cases.txt have changed. ${hint}`,
  );
});

const sources = () => [...programs('php')].map(([path, src]) => file(path, src));

test('php: the order of the files does not matter', async () => {
  const there = arrows(await arrowsOf(sources(), []));
  assert.ok(Object.keys(there).length > 100);
  assert.deepEqual(arrows(await arrowsOf(sources().reverse(), [])), there);
});

test('php: half a file is no reason to stop', async () => {
  const rnd = random(7);
  const damaged = (src) => {
    const cut = Math.floor(rnd() * src.length);
    const how = rnd();
    if (how < 0.2) return src.slice(0, cut);
    if (how < 0.6) return src.slice(0, cut) + src.slice(cut + 1 + Math.floor(rnd() * 20));
    return `${src.slice(0, cut)}${'(){};$[],>?:=&"|'[Math.floor(rnd() * 16)]}${src.slice(cut)}`;
  };
  for (let i = 0; i < rounds(40); i++) await arrowsOf(sources().map((f) => ({ ...f, src: rnd() < 0.5 ? damaged(f.src) : damaged(damaged(f.src)) })), []); // prettier-ignore
});

test('php: what is still being written is no reason to stop', async () => {
  const lines = [
    'isset($a, );',
    'isset($a, &);',
    'isset($a, x: );',
    'isset(...);',
    'empty(...);',
    'is_a($a, ...);',
    'unset($a, );',
  ];
  const more = ['array_map(...);', 'usort($a, ...);', 'get_class(...) === A::class;', 'assert(...);', 'preg_match($a, );'];
  const all = [...lines, ...more].map((l, i) => file(`${i}.php`, `<?php\nclass Shop${i} { }\n${l}\nnew Shop${i};\n`));
  const table = await arrowsOf(all, []);
  assert.deepEqual([...table.partly], []);
  for (const f of table.files) assert.equal(f.refs.length, 1, `${f.src} loses what comes after it`);
});

test('php: one long line does not take for ever', async () => {
  const of = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
  const all = {
    either: `$x = ${of(40, (i) => `$a${i} ?: `)}$b;`,
    match: `$x = ${of(25, () => 'match(')}$a${of(25, () => ') { 1 => 2, 3 => 4, default => 5 }')};`,
    pairs: `$x = new Shop; ${of(40, () => '$x = [$x, $x]; ')}$f = fn() => $x; $f();`,
    summary: `/** Sells. */ ${of(40, () => '#[A] ')} function f() { }`,
  };
  for (const [name, src] of Object.entries(all)) {
    const start = performance.now();
    const f = file(`${name}.php`, `<?php\n${src}\n`);
    await arrowsOf([f], []);
    summarise(f);
    const ms = performance.now() - start;
    assert.ok(ms < 3000, `${name} takes ${Math.round(ms)} ms`);
  }
});

test('php: of two that could be meant, the order of the files does not choose one', async () => {
  const shop = '<?php\nclass Shop { }\n';
  const all = () => [
    file('a/Shop.php', shop),
    file('b/Shop.php', shop),
    file('c/total.php', "<?php\nif (!function_exists('total')) { function total() { } }\n"),
    file('d/total.php', '<?php\nfunction total() { }\n'),
    file('use.php', '<?php\nnew Shop; total();\n'),
  ];
  for (const files of [all(), all().reverse()]) {
    const table = await arrowsOf(files, []);
    const { refs } = table.byPath.get('use.php');
    assert.deepEqual(refs.map(([, , to]) => table.syms[to].file.path), ['d/total.php']); // prettier-ignore
  }
});

test('php: a class above itself, a type inside itself, and a page without any code', async () => {
  const table = await arrowsOf(
    [
      file(
        'a.php',
        '<?php\nclass A extends B { use A; function f() { $this->g(); parent::g(); A::X; } }\nclass B extends A { }\n',
      ),
      file(
        'b.php',
        '<?php\n/** @template T of Box<T> */ class Box { /** @return Box<Box<T>> */ function up() { return $this->up()->up(); } }\n',
      ),
      file('c.php', '<?php\nfunction f($a) { while (true) { $a = [$a]; $a = fn() => $a; } }\n'),
      file('page.php', '<html>\n<p>$this->is not code</p>\n</html>\n'),
      file('empty.php', ''),
    ],
    [],
  );
  assert.deepEqual([...table.partly], []);
  assert.equal(table.byPath.get('page.php').refs.length, 0);
});

test('php: tests, summaries and where a program starts', async () => {
  const cls = (path) => classify(path, '<?php\n', true);
  assert.equal(cls('src/ShopTest.php'), CLASS.test);
  assert.equal(cls('src/Shop.php'), CLASS.code);
  const shop = file(
    'Shop.php',
    text`
<?php

declare(strict_types=1);

/*
 * This file is part of the Shop package. For the full license, view the LICENSE file.
 */

namespace Shop;

/**
 * Sells what there is.
 *
 * @author Somebody
 */
#[Service]
final class Shop {
}
`,
  );
  assert.equal(summarise(shop), 'Sells what there is.');
  shop.src = shop.src.replace('#[Service]', "#[Service] #[Route(\n  '/shop',\n  ['a']\n)]");
  assert.equal(summarise(shop), 'Sells what there is.', 'attributes may go over several lines');
  const tool = file('bin/tool', '#!/usr/bin/env php\n<?php\n');
  const other = file('bin/other.php', '<?php\n');
  markEntries([{ path: 'composer.json', dir: '', src: '{"bin": ["bin/tool", "bin/other.php"]}' }, tool, other, shop]);
  assert.deepEqual([tool.entry, other.entry, Boolean(shop.entry)], [true, true, false]);
});

test('php: the panel shows the head of a class and what its comment says, and colours what it should', () =>
  withProject(
    {
      'a.php': text`
<?php
/**
 * Keeps things.
 *
 * It keeps them well.
 *
 * @template T
 * @author Somebody
 */
#[Service] // not a comment
trait Keeps {
  /** @var int */
  private $n = 1; # a comment
  function keep(string $what): void {
    echo <<<HTML
      <b>class $what</b>
      HTML;
  }
}
`,
    },
    async (dir) => {
      const graph = new Graph(await modelOf(dir));
      const keeps = graph.syms.find((s) => s.name === 'Keeps');
      assert.equal(keeps.kind, 'trait');
      assert.equal(docOf(keeps), 'Keeps things.\n\nIt keeps them well.'.replace('\n\n', '\n'));
      assert.match(signature(keeps), /trait Keeps$/);
      const lines = tokenize(keeps.file).map((l) => l.map(([, t, c]) => `${c}:${t.trim()}`));
      const has = (line, token) => assert.ok(lines[line].includes(token), `${token} in ${lines[line].join(' | ')}`);
      has(12, '3:# a comment');
      has(10, '1:trait');
      assert.ok(!lines[9].some((t) => t.startsWith('3:#')), 'an attribute is no comment');
      assert.ok(!lines[15].some((t) => t === '1:class'), 'what stands in a long text is no code');
      assert.ok((await analyse(dir)).table.syms.length);
    },
  ));

test('php: a long text ends where it says, and what stands outside of the code is none', () => {
  const src = text`
<p>Don't use this class for anything</p>
<?php
$a = <<<SQL
  SELECT 'x
  FROM shops
  SQL;
$b = <<<'html'
  <b class="a">
  html;
$c = <<<A
A;
return 1; // done ?> <b>if</b>
<?= $a ?>
Isn't it?
<?php class Shop { }
`;
  const lines = tokenize({ ...file('a.php', src), name: 'a.php', syms: [], refAt: [], refLen: [], refTo: [] });
  const of = (line) => lines[line].map(([, t, c]) => `${c}:${t.trim()}`);
  assert.deepEqual(of(0), ["0:<p>Don't use this class for anything</p>"]);
  assert.deepEqual([of(4), of(7)], [['2:FROM shops'], ['2:<b class="a">']]);
  assert.ok(of(6).includes('0:$b'), of(6).join(' | '));
  assert.ok(of(9).includes('0:$c'), of(9).join(' | '));
  assert.ok(
    of(11).includes('1:return') && of(11).includes('3:// done') && of(11).at(-1) === '0:?> <b>if</b>',
    of(11).join(' | '),
  );
  assert.deepEqual(of(13), ["0:Isn't it?"]);
  assert.ok(of(14).includes('1:class'), of(14).join(' | '));
});
