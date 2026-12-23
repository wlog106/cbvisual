// The lint rules have to catch the mistakes they were written for.
import test from 'node:test';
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
