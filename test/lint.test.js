// The lint rules have to catch the mistakes they were written for.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RuleTester } from 'eslint';
import plugin from '../tools/lint/plugin.js';

RuleTester.describe = (_, fn) => fn();
RuleTester.it = test;
const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });
const run = (name, valid, invalid) =>
  tester.run(name, plugin.rules[name], { valid, invalid: invalid.map((code) => ({ code, errors: 1 })) });

run(
  'ui-text-in-strings',
  [
    "h('b', {}, words.uses)",
    "h('i', {}, '/')",
    "h('button', { class: 'row' }, name)",
    'el.textContent = words.loading',
    "e.setAttribute('role', 'button')",
    'g.fillText(`${count}…`, x, y)',
  ],
  [
    "h('b', {}, 'Used by')",
    "h('b', {}, `${n} files`)",
    "el.textContent = 'Loading'",
    "el.setAttribute('aria-label', 'Zoom in')",
    "const x = '找不到'",
    "g.fillText('lines', x, y)",
    "button.title = 'Back'",
  ],
);

run(
  'code-font-keeps-characters',
  [
    "function f() { g.font = `${s}px ${CODE_FONT}`; g.textRendering = 'optimizeSpeed'; }",
    'function f() { g.font = `${s}px ${UI_FONT}`; }',
  ],
  [
    'function f() { g.font = `${s}px ${CODE_FONT}`; g.fillText(a, 0, 0); }',
    "function f() { g.font = CODE_FONT; g.textRendering = 'auto'; }",
  ],
);

run('explicit-locale', ["n.toLocaleString('en-US')"], ['n.toLocaleString()', 'date.toLocaleDateString()']);

run(
  'no-markup-from-text',
  ['el.textContent = src', 'el.append(src)', 'stream.write(src)'],
  [
    'el.innerHTML = src',
    "el.insertAdjacentHTML('beforeend', src)",
    'document.write(src)',
    "new DOMParser().parseFromString(src, 'text/html')",
    'frame.srcdoc = src',
  ],
);

run(
  'match-may-fail',
  ['const [, a] = /x/.exec(s) || []', 'const m = /x/.exec(s)', "const [a] = s.split(':')"],
  ['const [, a] = /x/.exec(s)', 'const [a] = s.match(/x/)', 'const { index } = RX.exec(s)'],
);

run(
  'url-may-throw',
  ['try { x = new URL(s); } catch { x = null; }', 'const b = new Blob([s])'],
  ["const { pathname } = new URL(req.url, 'http://localhost')", 'try { f(); } catch { x = new URL(s); }'],
);

run(
  'null-is-not-an-id',
  ['for (let i = 9; i >= 0; i--) f(i)', 'if (found(id)) f()', 'const found = (id) => Number.isInteger(id) && id >= 0'],
  ['if (id >= 0) f()', 'const x = id >= 0 ? 1 : 2', 'if (0 <= id) f()', 'if (sym.parent >= 0) f()', 'if (this.find(x) >= 0) f()'],
);

run(
  'no-extra-arguments',
  [
    'class A { f(a) {} g() { this.f(1); } }',
    'class A { f(...a) {} g() { this.f(1, 2); } }',
    'class A { f() { return arguments; } g() { this.f(1, 2); } }',
    'class A { constructor(go) { this.go = go; } g() { this.go(1, 2); } }',
  ],
  ['class A { late(args) {} g() { this.late(args, hit); } }'],
);

run(
  'names-are-not-keys',
  [
    'const A = new Map(); A.get(name)',
    'const A = [1, 2]; A[i]',
    "const A = { b: 1 }; A['b']",
    'const A = { __proto__: null, b: 1 }; A[name]',
  ],
  ['const A = { b: 1 }; A[name]', 'const A = Object.fromEntries(all); A[t.x]'],
);

{
  const filename = new URL('../viewer/new.js', import.meta.url).pathname;
  tester.run('one-name-in-bundle', plugin.rules['one-name-in-bundle'], {
    valid: ['const unheardOf = 1;', 'function unheardOf() { const layout = 1; return layout; }'].map((code) => ({
      code,
      filename,
    })),
    invalid: ['export function layout() {}', 'const [a1, layout] = [];', 'const { a: { b: layout = 1 }, ...rest1 } = x;'].map(
      (code) => ({ code, filename, errors: 1 }),
    ),
  });
}

test('CI runs Actions by commit, for a tag can be moved to other code', () => {
  const dir = new URL('../.github/workflows/', import.meta.url);
  for (const file of fs.readdirSync(dir))
    for (const [line] of fs.readFileSync(new URL(file, dir), 'utf8').matchAll(/uses:.*/g))
      assert.match(line, /^uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, file);
});

test('a lock file says what its package.json says, or CI cannot install anything', () => {
  for (const dir of ['../', '../tools/accuracy/']) {
    const read = (name) => JSON.parse(fs.readFileSync(new URL(dir + name, import.meta.url), 'utf8'));
    const own = read('package.json');
    const locked = read('package-lock.json').packages[''];
    for (const key of ['engines', 'dependencies', 'devDependencies']) assert.deepEqual(locked[key], own[key], `${dir}${key}`);
  }
});

run(
  'iterators-are-read-once',
  [
    'shared(root, [...files.keys()])',
    'new Set(files.keys())',
    'Array.from(files.values())',
    'most(...sizes.values())',
    'shared(Object.keys(files))',
    'const all = text.matchAll(/a/g); for (const m of all) use(m);',
    'cache.keys(key)',
  ],
  [
    'shared(root, files.keys())',
    'new Finder(files.values())',
    'use(text.matchAll(/a/g))',
    'const names = files.keys(); for (const n of names) use(n); for (const n of names) use(n);',
  ],
);
