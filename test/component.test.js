// Vue and Svelte components: the code that is made of their markup. Where its arrows go is in resolution.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { codeOf } from '../src/lang/component.js';
import { analyse } from '../src/analyse.js';
import { random, rounds, withProject } from './helpers.js';

const PIECES = [
  ...'{}<>"\'`/()[]$:;,.= \n\r',
  '{#each ',
  ' as ',
  '{/each}',
  '{:else}',
  '{#await ',
  '{:then ',
  '{#snippet a(b)}',
  '{@const ',
  '{{',
  '}}',
  '<script>',
  '</script>',
  '<style>',
  '</style>',
  '<!--',
  '-->',
  '<Card ',
  '<my-card ',
  '/>',
  '</Card>',
  ' v-for="(a, b) in c"',
  ' #head="{ a }"',
  ' :a="b"',
  ' on:click={a}',
  ' let:a',
  '${',
  '\\',
  '...',
  '$store',
  '字',
  '🙂',
  'name',
];

test('the code of a component is as long as the component, whatever stands in it', () => {
  const next = random(7);
  for (let i = 0; i < rounds(400); i++) {
    const src = Array.from({ length: 60 }, () => PIECES[Math.floor(next() * PIECES.length)]).join('');
    assert.ok(src.length > 60);
    for (const lang of ['vue', 'svelte']) {
      const code = codeOf({ src, lang });
      assert.equal(code.length, src.length, JSON.stringify(src));
      // Every letter is where it was, or it is a blank, a mark around an expression, or a name that is not the script's.
      for (let at = 0; at < src.length; at++)
        assert.ok(code[at] === src[at] || /[\s;(){}_]/.test(code[at]), `${JSON.stringify(src)} at ${at}: ${code[at]}`);
      assert.equal(code.split('\n').length, src.split('\n').length, 'lines stay');
    }
  }
});

test('awkward text is read quickly, or not at all', () => {
  const long = (s) => s.repeat(Math.ceil(30_000 / s.length));
  const all = [
    '<a <a ',
    '{',
    '"',
    '<script ',
    '<!--',
    '<style',
    '{{',
    ':a="',
    '</script>',
    '<a.b',
    '{#if a}',
    '<li v-for="a in b">',
  ].map(long);
  for (const src of [...all, `{#each ${long(' as ')}}`, `<script "${long('a')}`, `{${long("'")}`])
    for (const lang of ['vue', 'svelte']) {
      const start = performance.now();
      assert.equal(codeOf({ src, lang }).length, src.length);
      const took = performance.now() - start;
      assert.ok(took < 3000, `${Math.round(took)} ms for ${src.slice(0, 20)}`);
    }
});

test('one long line in a script for zsh, and thousands of texts that never end', async () => {
  const src = `go() { :; }\nx="${'Ab9/'.repeat(30_000)}"\n${'cat <<word\n'.repeat(8000)}go\n`;
  const start = performance.now();
  await withProject({ 'a.zsh': src }, (dir) => analyse(dir));
  assert.ok(performance.now() - start < 10_000);
});

test('thousands of scripts in { } beside each other', async () => {
  const src = Array.from({ length: 8000 }, (_, i) => `{ function f${i}() {} f${i}(); }`).join('\n');
  const start = performance.now();
  await withProject({ 'a.js': src }, (dir) => analyse(dir));
  assert.ok(performance.now() - start < 10_000);
});
