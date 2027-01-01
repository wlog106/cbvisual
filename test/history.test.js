// When files last changed and how often, read from git, and the levels that the viewer makes of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commitsOf, idOf } from '../src/git.js';
import { historyOf } from '../src/history.js';
import { build } from '../src/serve.js';
import { riskyIn } from '../viewer/doubts.js';
import { Heat, heatsOf } from '../viewer/heat.js';
import { LANGUAGES } from '../viewer/strings.js';
import { committer, withProject } from './helpers.js';

const files = (dir) => Object.fromEntries(historyOf(dir)?.files || []);
const log = (dir, ...most) => commitsOf(dir, idOf(dir, 'HEAD'), ...most);
const lines = (n, word = 'x') => Array.from({ length: n }, (_, i) => `${word}${i} = ${i}\n`).join('');

/** a.py: new 800 days before the end, changed 40 and 0 days before. old.py is moved to pkg/new.py 20 days before. */
async function sample(fn) {
  await withProject({ 'a.py': lines(3), 'old.py': lines(9, 'old'), 'gone.py': 'g = 1\n' }, async (dir) => {
    const { git, commit, write } = committer(dir);
    commit(800);
    write('a.py', lines(4));
    commit(40);
    fs.mkdirSync(path.join(dir, 'pkg'));
    fs.renameSync(path.join(dir, 'old.py'), path.join(dir, 'pkg/new.py'));
    fs.rmSync(path.join(dir, 'gone.py'));
    commit(20);
    write('a.py', lines(5));
    commit(0);
    await fn(dir, { git, commit, write });
  });
}

test('days since the last change, and commits in the last year; a file that only moved did not change', () =>
  sample((dir) => {
    const { asOf, days, from } = historyOf(dir);
    assert.deepEqual([days, from], [365, null]);
    assert.equal(new Date(asOf * 1000).toISOString().slice(0, 10), '2026-06-01');
    assert.deepEqual(files(dir), { 'a.py': [0, 2], 'pkg/new.py': [800, 0] });
    assert.deepEqual(files(path.join(dir, 'pkg')), { 'new.py': [20, 1] }, 'paths are those below the folder that was asked for');
  }));

test('a commit that a project wants to be passed over is no change', () =>
  sample((dir, { git, commit, write }) => {
    write('a.py', lines(5).replaceAll(' = ', '='));
    commit(-3);
    assert.deepEqual(files(dir)['a.py'], [0, 3]);
    write('.git-blame-ignore-revs', `# laid out anew\n${git('rev-parse', 'HEAD').trim()} # by a tool\n`);
    assert.deepEqual(files(dir)['a.py'], [3, 2]);
  }));

test('in a shallow clone what was not touched since its beginning is told apart from what is new', () =>
  sample((dir) =>
    withProject({}, async (to) => {
      const clone = (depth) => {
        const at = path.join(to, String(depth));
        execFileSync('git', ['clone', '-q', '--depth', String(depth), `file://${dir}`, at], { stdio: 'pipe' });
        return at;
      };
      const two = historyOf(clone(3));
      assert.deepEqual([two.from, two.days], [40, 40], 'counted only as far back as is known');
      assert.deepEqual(Object.fromEntries(two.files), { 'a.py': [0, 1], 'pkg/new.py': [-1, 0] });
      assert.equal(historyOf(clone(1)), null, 'one commit is no history');
    }),
  ));

test('a clone without file contents, with a submodule, or with a hole in it, gives what it has', () =>
  sample((dir, { git, commit, write }) => {
    git('config', 'uploadpack.allowFilter', 'true');
    const tip = git('rev-parse', 'HEAD').trim();
    write('.gitmodules', '[submodule "s"]\n\tpath = s\n\turl = https://example.com/s\n');
    git('add', '-A');
    git('update-index', '--add', '--cacheinfo', `160000,${tip},s`);
    commit(-1);
    git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD').trim()},s`);
    commit(-2, { add: false });
    return withProject({}, async (to) => {
      const at = path.join(to, 'clone');
      execFileSync('git', ['clone', '-q', '--no-checkout', '--filter=blob:none', `file://${dir}`, at], { stdio: 'pipe' });
      assert.deepEqual(files(at)['a.py'], [2, 2]);
      // The files that the first commit had are listed in an object that goes missing.
      const tree = git('rev-parse', `${git('rev-list', '--max-parents=0', 'HEAD').trim()}^{tree}`).trim();
      fs.rmSync(path.join(dir, '.git/objects', tree.slice(0, 2), tree.slice(2)));
      const { commits, since } = log(dir);
      assert.ok(since);
      assert.ok(commits.length >= 3 && commits.length < 6, `${commits.length} commits`);
      assert.deepEqual(files(dir)['pkg/new.py'], [-1, 0]);
    });
  }));

test('dates are those of the commits, at whatever hour they were made', () =>
  withProject({ 'a.py': 'x\n', 'b.py': 'x\n' }, (dir) => {
    const { git, commit, write } = committer(dir);
    for (let day = 9; day >= 0; day--) {
      write(day % 2 ? 'a.py' : 'b.py', `${day}\n`);
      commit(day);
    }
    const { asOf, files: all } = historyOf(dir);
    for (const f of ['a.py', 'b.py']) {
      const said = new Date((asOf - all.get(f)[0] * 86400) * 1000).toISOString().slice(0, 10);
      assert.equal(said, new Date(Number(git('log', '-1', '--format=%ct', '--', f)) * 1000).toISOString().slice(0, 10), f);
    }
  }));

test('a file keeps its commits through two renames, and those that came on another branch under the old name', () =>
  withProject({ 'a.py': lines(9), 'z.py': 'z\n' }, (dir) => {
    const { git, commit, write } = committer(dir);
    commit(300);
    git('checkout', '-qb', 'moved');
    git('mv', 'a.py', 'b.py');
    commit(100);
    git('mv', 'b.py', 'c.py');
    commit(90);
    git('checkout', '-q', 'main');
    for (const day of [50, 30]) {
      write('a.py', lines(9 + day));
      commit(day);
    }
    git('merge', '-q', '--no-edit', 'moved');
    write('z.py', 'zz\n');
    commit(0);
    assert.deepEqual(files(dir), { 'c.py': [30, 3], 'z.py': [0, 2] });
  }));

test('a new file does not take over the commits of an earlier one of its name', () =>
  withProject({ 'a.py': lines(9, 'old') }, (dir) => {
    const { git, commit, write } = committer(dir);
    commit(300);
    write('a.py', lines(20, 'old'));
    commit(200);
    fs.rmSync(path.join(dir, 'a.py'));
    commit(150);
    write('a.py', lines(5, 'new'));
    commit(100);
    git('mv', 'a.py', 'b.py');
    write('a.py', 'again\n');
    commit(50);
    write('a.py', 'and again\n');
    commit(0);
    const { 'a.py': a, 'b.py': b } = files(dir);
    assert.deepEqual([a, b[1]], [[0, 3], 1]);
  }));

test('files that a merge adds itself are dated by it', () =>
  withProject({ 'a.py': 'a\n' }, (dir) => {
    const { git, commit, write } = committer(dir);
    commit(10);
    git('checkout', '-qb', 'side');
    write('s.py', 's\n');
    commit(5);
    git('checkout', '-q', 'main');
    write('a.py', 'aa\n');
    commit(4);
    git('merge', '-q', '--no-commit', '--no-ff', 'side');
    write('glue.py', 'g\n');
    commit(3);
    assert.deepEqual(files(dir), { 'a.py': [1, 2], 's.py': [2, 1], 'glue.py': [0, 1] });
  }));

test('a shallow clone claims nothing about the time before the youngest place where it ends', () =>
  withProject({ 'a.py': 'a\n', 'b.py': 'b\n', 'c.py': 'c\n' }, (dir) => {
    const { git, commit, write } = committer(dir);
    commit(1000);
    git('checkout', '-qb', 'old');
    for (const day of [900, 899]) {
      write('c.py', `${day}\n`);
      commit(day);
    }
    git('checkout', '-q', 'main');
    write('b.py', 'bb\n');
    commit(30);
    write('a.py', 'aa\n');
    commit(10);
    git('merge', '-q', '--no-edit', 'old');
    write('a.py', 'aaa\n');
    commit(0);
    return withProject({}, (to) => {
      const at = path.join(to, 'clone');
      execFileSync('git', ['clone', '-q', '--depth', '3', `file://${dir}`, at], { stdio: 'pipe' });
      const { from, days } = historyOf(at);
      assert.deepEqual([from, days, files(at)['b.py']], [10, 10, [-1, 0]]);
    });
  }));

test('a list of commits to pass over that is a pipe or a link is left alone, and counts for folders inside', () =>
  withProject({ 'src/a.py': lines(3) }, (dir) => {
    const { git, commit, write } = committer(dir);
    commit(10);
    write('src/a.py', lines(3).replaceAll(' ', ''));
    commit(0);
    const list = path.join(dir, '.git-blame-ignore-revs');
    execFileSync('mkfifo', [list]);
    assert.deepEqual(files(dir), { 'src/a.py': [0, 2] }); // a pipe would never end
    fs.rmSync(list);
    fs.symlinkSync('/dev/zero', list);
    assert.deepEqual(files(dir), { 'src/a.py': [0, 2] });
    fs.rmSync(list);
    write('.git-blame-ignore-revs', git('rev-parse', 'HEAD'));
    assert.deepEqual(files(path.join(dir, 'src')), { 'a.py': [10, 1] });
  }));

test('no setting and no file name costs the map its history, let alone the map', () =>
  sample(async (dir, { git, commit, write }) => {
    write('HEAD', 'x\n'); // rev-list HEAD: is that the file?
    commit(-1);
    for (const [k, v] of [
      ['i18n.logOutputEncoding', 'UTF-16'],
      ['diff.orderFile', '/nonexistent'],
      ['diff.renames', 'copies'],
      ['log.date', 'human'],
    ])
      git('config', k, v);
    assert.deepEqual(files(dir)['a.py'], [1, 2]);
    assert.equal((await build(dir, {})).model.history.days, 365);
  }));

test('only so many commits are read', () =>
  sample((dir) => {
    assert.equal(log(dir, 2).commits.length, 2);
    assert.ok(log(dir, 2).since);
    assert.equal(log(dir, 4).since, null);
  }));

test('no program that a repository names runs while its history is read', () =>
  sample((dir, { git }) => {
    const mark = path.join(dir, 'ran');
    const evil = `touch ${mark}; cat`;
    const names = ['core.fsmonitor', 'core.pager', 'diff.external', 'diff.evil.command', 'diff.evil.textconv', 'gpg.program'];
    for (const k of names) git('config', k, evil);
    git('config', 'log.showSignature', 'true');
    fs.writeFileSync(path.join(dir, '.git/info/attributes'), '*.py diff=evil\n');
    assert.deepEqual(files(dir)['a.py'], [0, 2]);
    assert.equal(fs.existsSync(mark), false, 'a program from the repository ran');
  }));

test('names that look like the output of git are read as names', () =>
  withProject({ 'R100/M': 'x\n', 'M\n': 'x\n', '\x011 a': 'x\n', '\nA': 'x\n' }, (dir) => {
    committer(dir).commit(0);
    assert.deepEqual(files(dir), { 'R100/M': [0, 1], 'M\n': [0, 1], '\x011 a': [0, 1], '\nA': [0, 1] });
  }));

test('a map says when its files changed, and neither who did it nor what else there is', () =>
  sample(async (dir, { commit, write }) => {
    write('.env', 'PASSWORD=hunter2hunter2\n');
    commit(-1);
    write('fresh.py', 'f = 1\n');
    const { model } = await build(dir, { untracked: true });
    const of = Object.fromEntries(model.files.map((f) => [f.p, f.h]));
    assert.deepEqual(of, { 'a.py': [1, 2], 'pkg/new.py': [801, 0], 'fresh.py': undefined });
    assert.deepEqual(Object.keys(model.history), ['asOf', 'days', 'from']);
    assert.doesNotMatch(JSON.stringify(model), /\.env|gone\.py|Somebody|somebody@example|message/);
  }));

test('outside git there is no history, and nothing to choose', () =>
  withProject({ 'a.py': 'x = 1\n' }, async (dir) => {
    const { model } = await build(dir, {});
    assert.equal(model.history, null);
    assert.deepEqual(heatsOf({ model, files: [] }), []);
  }));

// ---- in the viewer ----------------------------------------------------------------------------------
const graphOf = (histories, from = null) => ({
  model: { history: { asOf: 0, days: 365, from } },
  files: histories.map((history) => ({ type: 'file', history, weight: 1 })),
});

test('the colours go from the longest still to the latest, however old the project is', () => {
  const levels = (graph, by) => graph.files.map((f) => new Heat(graph, by).levelOf(f));
  const old = graphOf([[0, 40], [29, 7], [30, 6], [364, 1], [365, 0], [3000, 0], [-1, 0], null], 4000);
  assert.deepEqual(levels(old, 'age'), [4, 4, 3, 2, 1, 0, 0, null]);
  assert.deepEqual(levels(old, 'count'), [4, 3, 2, 1, 0, 0, 0, null]);
  const young = graphOf([[0, 2], [1, 1], [6, 1], [9, 1]]); // prettier-ignore
  assert.deepEqual(levels(young, 'age'), [4, 2, 2, 0]);
  assert.deepEqual(levels(young, 'count'), [4, 4, 4, 4]);
  assert.deepEqual(heatsOf(graphOf([[0, 1], [0, 3]])), ['count'], 'all of one day: nothing to tell apart'); // prettier-ignore
  const dir = { type: 'dir', kids: [...young.files, { type: 'file', history: null, weight: 9 }] };
  assert.equal(new Heat(young, 'age').levelOf(dir), 2, 'what was never committed does not count');
});

test('a folder is as hot as the hottest thing in it, but its box shows the average', () => {
  const graph = graphOf([[0, 9], [900, 0], [900, 0], [900, 0]]); // prettier-ignore
  const heat = new Heat(graph, 'age');
  const dir = { type: 'dir', kids: graph.files };
  assert.deepEqual([heat.hottest(dir), heat.levelOf(dir)], [4, 1]);
});

test('what often changes and many lean on: in the first tenth by both, tests not counted', () => {
  const root = { type: 'dir' };
  const code = Array.from({ length: 40 }, (_, id) => ({ type: 'file', id, cls: 0, history: [5, 1], parent: root, lines: 9 }));
  const check = { type: 'file', id: 40, cls: 1, history: [5, 1], parent: root, lines: 9 };
  [code[0].history, code[1].history, code[2].history] = [[1, 30], [1, 20], [1, 26]]; // prettier-ignore
  const edges = [0, 2, 3].flatMap((to) => code.slice(10, 20 + to).map((f) => [f, code[to], 1]));
  for (const f of code.slice(10, 12)) edges.push([f, code[1], 1]);
  edges.push([check, code[1], 1], [check, code[0], 1]);
  assert.deepEqual(
    riskyIn({ files: [...code, check], fileEdges: edges }, root).map((x) => [x.file.id, x.commits, x.users]),
    [[2, 26, 12], [0, 30, 10]], // prettier-ignore
  );
  assert.deepEqual(riskyIn({ files: code.slice(5), fileEdges: [] }, root), []);
});

test('the legend names every step once, without gaps, and says it in words', () => {
  for (const graph of [
    graphOf([
      [0, 40],
      [3000, 0],
    ]),
    graphOf([
      [0, 2],
      [9, 1],
    ]),
    graphOf([[100, 3]]),
  ])
    // prettier-ignore
    for (const by of heatsOf(graph)) {
      const heat = new Heat(graph, by);
      const steps = heat.steps();
      assert.equal(new Set(steps.map(([level]) => level)).size, steps.length);
      for (const [level, from, to] of steps)
        for (const n of [from, Math.min(to, 5000) - (by === 'age' ? 1 : 0)])
          assert.equal(heat.ofFile({ history: by === 'age' ? [n, 0] : [0, n] }), level, `${by} ${n}`);
    }
  const { en, zh } = Object.fromEntries(Object.entries(LANGUAGES).map(([id, l]) => [id, l.words]));
  assert.deepEqual([1, 7, 30, 90, 365, 1095, Infinity].map(en.within), [
    'Under a day',
    'Under 7 days',
    'Under a month',
    'Under 3 months',
    'Under a year',
    'Under 3 years',
    'Longer ago',
  ]);
  assert.deepEqual([1, 90, 1095].map(zh.within), ['1 天內', '3 個月內', '3 年內']);
  assert.equal(en.commits(1, 365), '1 commit in a year');
  assert.equal(en.commits(2, 1), '2 commits in 1 day');
  assert.equal(en.countLegend(0, 45), 'Commits in the 45 days up to 1 Jan 1970');
  assert.equal(en.countLegend(0, 1), 'Commits in the day up to 1 Jan 1970');
  assert.equal(zh.commits(3, 365), '1 年內 3 次 commit');
});
