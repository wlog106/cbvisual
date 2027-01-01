// What changed since a revision, and the live map that follows the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { changesSince as changesAmong, listNew, listTracked } from '../src/git.js';
import { changedLines } from '../src/diff.js';
import { build, pauseAfter, serve } from '../src/serve.js';
import { random, rounds, withProject } from './helpers.js';

const run = (dir, ...args) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });
const commit = (dir, message) => {
  run(dir, 'add', '-A');
  run(dir, 'commit', '-qm', message);
};
/** With the files that git does not know yet, as in the live map. */
const changesSince = (dir, since) => changesAmong(dir, since, [...listTracked(dir), ...listNew(dir)]);
const lines = (n) => Array.from({ length: n }, (_, i) => `x${i} = ${i}`).join('\n');

test('changed lines are found in files with any name, and new and removed files are told apart', () =>
  withProject(
    { 'a.py': lines(20), 'gone.py': 'x = 1\n', 'with blank "and" ü.py': lines(3), 'same.py': 'y = 1\n' },
    async (dir) => {
      run(dir, 'init', '-qb', 'main');
      commit(dir, 'one');
      const at = path.join.bind(null, dir);
      const next = lines(20).split('\n');
      next[4] = 'changed = 1';
      next.splice(10, 2); // take out two lines
      next.push('added = 1', 'added = 2');
      fs.writeFileSync(at('a.py'), next.join('\n'));
      fs.writeFileSync(at('with blank "and" ü.py'), `z = 1\n${lines(3)}`);
      fs.rmSync(at('gone.py'));
      fs.writeFileSync(at('new.py'), 'a = 1\nb = 2\n');
      fs.writeFileSync(at('picture.xyz'), 'not on the map');
      const c = changesSince(dir, 'main');
      assert.deepEqual(c.files.get('a.py'), [
        [4, 4],
        [10, 10],
        [18, 19],
      ]);
      assert.deepEqual(c.files.get('with blank "and" ü.py'), [[0, 0]]);
      assert.deepEqual(c.removed, ['gone.py']);
      const { model } = await build(dir, { since: 'main', untracked: true });
      const id = (p) => model.files.findIndex((f) => f.p === p);
      assert.deepEqual(model.changes.lines[id('new.py')], [[0, 1]]);
      assert.equal(model.changes.lines[id('same.py')], undefined);
      assert.deepEqual(model.changes.unseen, ['picture.xyz']);
      assert.equal(changesSince(dir, 'no-such-branch'), null);
      // On a branch, count from where it left main, even when main has moved on.
      run(dir, 'checkout', '-qb', 'work');
      commit(dir, 'two');
      run(dir, 'checkout', '-q', 'main');
      fs.writeFileSync(at('same.py'), 'y = 2\n');
      commit(dir, 'three');
      run(dir, 'checkout', '-q', 'work');
      assert.deepEqual([...changesSince(dir, 'main').files.keys()].sort(), [
        'a.py',
        'new.py',
        'picture.xyz',
        'with blank "and" ü.py',
      ]);
    },
  ));

test('what git does not track is neither on a written map nor among its changes', () =>
  withProject({ 'a.py': 'x = 1\n' }, async (dir) => {
    run(dir, 'init', '-qb', 'main');
    commit(dir, 'one');
    fs.writeFileSync(path.join(dir, 'a.py'), 'x = 2\n');
    fs.writeFileSync(path.join(dir, 'mine.txt'), 'remember the milk\n');
    const { model, result } = await build(dir, { since: 'main' });
    assert.doesNotMatch(JSON.stringify(model), /mine|milk/);
    assert.deepEqual(Object.keys(model.changes.lines), ['0']);
    assert.deepEqual(result.skipped, [['mine.txt', 'not tracked by git']]);
  }));

test('changes name no file that was left out on purpose, and none that a sparse checkout leaves out', () =>
  withProject(
    { 'a.py': 'x = 1\n', 'deploy.pem': 'x\n', 'in/deal.py': 'x = 1\n', 'in/gone.py': 'x = 1\n', 'far/b.py': 'b = 1\n' },
    async (dir) => {
      run(dir, 'init', '-qb', 'main');
      commit(dir, 'one');
      fs.rmSync(path.join(dir, 'deploy.pem'));
      fs.rmSync(path.join(dir, 'in/gone.py'));
      fs.writeFileSync(path.join(dir, 'in/deal.py'), 'x = 2\n');
      const { model } = await build(dir, { since: 'main', exclude: ['in/'] });
      assert.deepEqual([model.changes.removed, model.changes.unseen], [[], []]);
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQ\n');
      const live = await build(dir, { since: 'main', exclude: ['in/'], untracked: true });
      assert.deepEqual(live.model.changes.unseen, [], 'a file with a key in it');
      fs.rmSync(path.join(dir, 'notes.txt'));
      run(dir, 'checkout', '-q', '.');
      run(dir, 'sparse-checkout', 'set', 'in');
      assert.ok(!fs.existsSync(path.join(dir, 'far/b.py')));
      assert.deepEqual(changesSince(dir, 'main').removed, []);
    },
  ));

test('a file that was renamed is not all new', () =>
  withProject(
    { 'old/a.py': lines(20), 'old/b.py': lines(20).replaceAll('x', 'y'), 'gone.py': 'x = 1\n', 'stays.py': 'z = 1\n' },
    async (dir) => {
      run(dir, 'init', '-qb', 'main');
      commit(dir, 'one');
      const at = path.join.bind(null, dir);
      fs.mkdirSync(at('new'));
      fs.renameSync(at('old/a.py'), at('new/a.py'));
      fs.rmSync(at('old/b.py'));
      fs.writeFileSync(at('new/b2.py'), lines(20).replaceAll('x', 'y').replace('y3 = 3', 'y3 = 4'));
      fs.rmSync(at('gone.py'));
      fs.writeFileSync(at('fresh.py'), lines(5).replaceAll('x', 'other'));
      const c = changesSince(dir, 'main');
      assert.deepEqual(c.files.get('new/b2.py'), [[3, 3]]);
      assert.deepEqual(c.files.get('new/a.py') ?? [], [], 'moved, not a line changed');
      assert.deepEqual(c.files.get('fresh.py'), [[0, Infinity]]);
      assert.deepEqual(c.removed, ['gone.py']);
    },
  ));

test('two long texts with nothing in common are compared without much memory', () => {
  const code = `
    import { changedLines } from ${JSON.stringify(new URL('../src/diff.js', import.meta.url).href)};
    const text = (name) => Array.from({ length: 6000 }, (_, i) => name + i).join('\\n');
    console.log(JSON.stringify(changedLines(text('a'), text('b'))));`;
  const out = execFileSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', code], {
    encoding: 'utf8',
  });
  assert.equal(out.trim(), '[[0,5999]]');
});

test('a folder that was moved is found at once, however large', () =>
  withProject({}, (dir) => {
    fs.mkdirSync(path.join(dir, 'old'));
    const body = (i, n) => Array.from({ length: n }, (_, k) => `line ${i} number ${k} of this file`).join('\n');
    for (let i = 0; i < rounds(400); i++) fs.writeFileSync(path.join(dir, `old/f${i}.c`), body(i, 800));
    run(dir, 'init', '-qb', 'main');
    commit(dir, 'one');
    fs.renameSync(path.join(dir, 'old'), path.join(dir, 'new'));
    for (let i = 0; i < 20; i++) fs.appendFileSync(path.join(dir, `new/f${i}.c`), '\nmore of it');
    const started = Date.now();
    const c = changesSince(dir, 'main');
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
    assert.deepEqual(c.removed, []);
    assert.equal(c.files.size, 20);
    assert.deepEqual(c.files.get('new/f3.c'), [[800, 800]]);
  }));

test('the lines called new are exactly the ones a diff would need', () => {
  const next = random(5);
  for (let round = 0; round < rounds(400); round++) {
    const pick = () => 'abcdefgh'[Math.floor(next() * (2 + (round % 7)))];
    const a = Array.from({ length: 1 + Math.floor(next() * 30) }, pick);
    const b =
      round % 3
        ? a.flatMap((c) => (next() < 0.15 ? [] : next() < 0.2 ? [c, pick()] : [c]))
        : Array.from({ length: 1 + Math.floor(next() * 30) }, pick);
    if (!b.length) continue;
    const ranges = changedLines(a.join('\n'), b.join('\n'));
    const marked = new Set(ranges.flatMap(([p, q]) => Array.from({ length: q - p + 1 }, (_, i) => p + i)));
    // Whatever is not marked must appear in the old text, in the same order.
    let at = 0;
    b.forEach((c, i) => {
      if (marked.has(i)) return;
      at = a.indexOf(c, at) + 1;
      assert.ok(at > 0, `${a.join('')} > ${b.join('')}: ${JSON.stringify(ranges)}`);
    });
    if (a.join('') !== b.join('')) assert.ok(marked.size, 'a change went unnoticed');
    ranges.forEach(([p, q], i) => assert.ok(p <= q && q < b.length && (!i || p > ranges[i - 1][1] + 1)));
  }
  assert.deepEqual(changedLines('a\r\nb\r\n', 'a\nb'), []);
  assert.deepEqual(changedLines('', 'a\nb'), [[0, 1]]);
  assert.deepEqual(changedLines('a\nb\nc', 'a\nc'), [[1, 1]]);
});

test('a repository cannot make git run its own programs', () =>
  withProject({ 'a.py': 'x = 1\n', '.gitattributes': '*.py diff=evil filter=evil\n' }, async (dir) => {
    run(dir, 'init', '-qb', 'main');
    commit(dir, 'one');
    const mark = path.join(dir, 'ran');
    const evil = `touch ${mark}; cat`;
    for (const [k, v] of Object.entries({
      'core.fsmonitor': evil,
      'diff.external': evil,
      'diff.evil.command': evil,
      'diff.evil.textconv': evil,
      'core.pager': evil,
      'filter.evil.clean': evil,
      'filter.evil.smudge': evil,
      'filter.evil.process': evil,
    }))
      run(dir, 'config', k, v);
    fs.writeFileSync(path.join(dir, 'a.py'), 'x = 2\n');
    assert.deepEqual(changesSince(dir, 'main').files.get('a.py'), [[0, 0]]);
    assert.ok(listTracked(dir).includes('a.py'));
    assert.equal(fs.existsSync(mark), false, 'a program from the repository ran');
  }));

const get = (url, headers = {}) =>
  new Promise((done, fail) => {
    http
      .get(url, { headers }, (res) => {
        const parts = [];
        res
          .on('data', (d) => parts.push(d))
          .on('end', () => done({ status: res.statusCode, body: Buffer.concat(parts), headers: res.headers }));
      })
      .on('error', fail);
  });

test('the live map redraws when a file changes, and answers only to its own name', () =>
  withProject({ 'a.py': 'def one():\n    pass\n' }, async (dir) => {
    const log = [];
    const live = await serve(dir, { port: 0, log: (l) => log.push(l) });
    try {
      const { port } = new URL(live.url);
      const at = `http://127.0.0.1:${port}`;
      const data = async () => JSON.parse(await (await fetch(`${at}/data.json`)).text());
      assert.deepEqual((await data()).syms.n, ['one']);
      assert.match((await get(`${at}/`)).body.toString(), /id="cbv-live"/);
      assert.equal((await get(`${at}/data.json`, { Host: `evil.example:${port}` })).status, 403);
      assert.equal((await get(`${at}/a.py`)).status, 404);
      const stop = new AbortController();
      const events = await fetch(`${at}/events`, { signal: stop.signal });
      const reader = events.body.getReader();
      await reader.read();
      fs.writeFileSync(path.join(dir, 'a.py'), 'def one():\n    pass\n\ndef two():\n    one()\n');
      assert.match(new TextDecoder().decode((await reader.read()).value), /event: version/);
      stop.abort();
      assert.deepEqual((await data()).syms.n, ['one', 'two']);
      assert.match(log[0], /Redrawn: 1 files, 2 symbols/);
    } finally {
      live.close();
    }
  }));

test('the live map looks again soon, also after one look that took long', () => {
  assert.equal(pauseAfter(20, 20), 700);
  assert.equal(pauseAfter(3000, 20), 700, 'the machine was busy');
  assert.equal(pauseAfter(500, 600), 2000, 'a large folder');
});
