// The command line: what it writes, and what it leaves alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sizeWarning } from '../src/emit.js';
import { withProject } from './helpers.js';

const BIN = path.join(import.meta.dirname, '..', 'bin', 'cbvisual.js');
const project = { 'code/a.js': 'function a() {}\na();\n', 'page/index.html': '<h1>Mine</h1>', 'notes.html': 'mine' };
const run = (cwd, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
  assert.doesNotMatch(stderr, /\n\s+at /, 'no stack traces');
  return { status, out: stdout + stderr };
};

test('writes one page, or a site, and may write them again', () =>
  withProject(project, (dir) => {
    for (let i = 0; i < 2; i++) {
      assert.equal(run(dir, 'code').status, 0);
      assert.equal(run(dir, 'code', '--site', 'site').status, 0);
    }
    assert.match(fs.readFileSync(path.join(dir, 'code.map.html'), 'utf8'), /^<!DOCTYPE html>/);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'site')).sort(), ['data.json', 'index.html']);
    assert.equal(run(dir, 'code', '--name', 'team/app: "x"').status, 0);
    assert.ok(fs.existsSync(path.join(dir, 'team-app- -x-.map.html')));
  }));

test('leaves files alone that it did not write', () =>
  withProject(project, (dir) => {
    const site = run(dir, 'code', '--site', 'page');
    assert.deepEqual([site.status, /not a map/.test(site.out)], [1, true]);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'page')), ['index.html'], 'nothing half done');
    const file = run(dir, 'code', '-o', 'notes.html');
    assert.deepEqual([file.status, /--force/.test(file.out)], [1, true]);
    assert.equal(fs.readFileSync(path.join(dir, 'notes.html'), 'utf8'), 'mine');
    assert.equal(run(dir, 'code', '-o', 'notes.html', '--force').status, 0);
    assert.match(run(dir, 'code', '-o', 'page').out, /is a folder/);
  }));

test('a page runs nothing but its own script, and a very large one comes with advice', () =>
  withProject(project, (dir) => {
    run(dir, 'code');
    run(dir, 'code', '--site', 'site');
    const policyOf = (file) => /Security-Policy" content="([^"]+)"/.exec(fs.readFileSync(path.join(dir, file), 'utf8'))[1];
    for (const [file, connect] of [
      ['code.map.html', 'none'],
      ['site/index.html', 'self'],
    ]) {
      const policy = policyOf(file);
      assert.match(policy, /^default-src 'none'; script-src 'sha256-[\w+/]{43}='; style-src 'sha256-[\w+/]{43}=';/);
      assert.ok(policy.includes(`connect-src '${connect}'`));
      assert.doesNotMatch(policy, /unsafe|\*/);
    }
    assert.equal(sizeWarning(40e6), '');
    assert.match(sizeWarning(63e6), /63 MB .*--exclude/);
  }));

test('says what is wrong with the arguments', () =>
  withProject({ ...project, 'empty/x.bin': 'a\0b' }, (dir) => {
    assert.match(run(dir, 'nowhere').out, /Not a folder: nowhere/);
    assert.match(run(dir, 'code', 'page').out, /One folder at a time/);
    assert.match(run(dir, 'empty').out, /No readable source files/);
    assert.match(run(dir, 'code', '--since', 'main').out, /Not a git revision/);
    assert.match(run(dir, 'code', '--serve', '--port', 'x').out, /Not a port/);
    assert.equal(run(dir, '--help').status, 0);
    assert.match(run(dir, '--version').out, /^\d+\.\d+\.\d+\n$/);
    // Options that would do nothing
    assert.match(run(dir, 'code', '--port', '99').out, /--port goes with --serve/);
    assert.match(run(dir, 'code', '-o', 'x.html', '--site', 'y').out, /Choose one/);
    for (const name of ['--out', '--site', '--name']) assert.match(run(dir, 'code', name, '').out, /needs a value/);
    assert.ok(!fs.existsSync(path.join(dir, 'code.map.html')));
  }));

test('says when a map holds a key, and when git would take the map in', () => {
  // In two pieces, or this file itself would seem to hold keys.
  const real = [['AKIA', 'Q3EGRTZK7WLB2MNA'], ['ghp', '_a8Kd02mVx7QpLr5TzYb31NcWe9UfHs64JgRt'], ['xoxb', '-83920174652-Kq2vNz8RtLp4']].map((x) => x.join('')); // prettier-ignore
  const fake = ['AKIAIOSFODNN7EXAMPLE', 'AKIAXXXXXXXXXXXXXXXX', `ghp_${'a'.repeat(36)}`];
  const files = {
    'code/a.js': `const a = 1;\nconst b = '${real[0]}';\n// ${real[1]}\n`,
    'code/b.py': `TOKEN = "${real[2]}"\n`,
    'code/c.js': fake.map((t) => `use('${t}');\n`).join(''),
  };
  return withProject(files, (dir) => {
    const { out } = run(dir, 'code');
    assert.match(out, /2 files seem to hold a key, and with it the map \(-v says where\)/);
    const told = run(dir, 'code', '-v').out;
    for (const at of ['a.js:2', 'a.js:3', 'b.py:1']) assert.ok(told.includes(`  ${at}\n`), at);
    assert.ok(!told.includes('c.js:'), told);
    for (const key of real) assert.ok(!told.includes(key), 'it is not said aloud');

    assert.doesNotMatch(out, /git would take/, 'this is no checkout');
    spawnSync('git', ['init', '-q', dir]);
    spawnSync('git', ['-C', dir, 'add', 'code']);
    assert.match(run(dir, 'code').out, /git would take it in here/);
    assert.match(run(dir, 'code', '--site', 'site').out, /git would take it in here/);
    // What is written through a link lands where that leads.
    fs.writeFileSync(path.join(dir, 'there.html'), '');
    const link = path.join(os.tmpdir(), `cbvisual-link-${process.pid}.html`);
    fs.symlinkSync(path.join(dir, 'there.html'), link);
    assert.match(run(dir, 'code', '--force', '-o', link).out, /git would take it in here/);
    fs.rmSync(link);
    fs.writeFileSync(path.join(dir, '.gitignore'), '*.map.html\nsite/\n');
    assert.doesNotMatch(run(dir, 'code').out, /git would take/);
    assert.doesNotMatch(run(dir, 'code', '--site', 'site').out, /git would take/);
    assert.doesNotMatch(run(dir, 'code', '-o', path.join(os.tmpdir(), `cbvisual-${process.pid}.map.html`)).out, /git would take/);
    fs.rmSync(path.join(os.tmpdir(), `cbvisual-${process.pid}.map.html`));
  });
});

test('files are chosen by patterns, and the README lists every option', () =>
  withProject(
    {
      'code/package.json': '{ "name": "app", "imports": { "#lib/*": "./lib/*.js" } }',
      'code/lib/a.js': 'export function a() {}\n',
      'code/lib/old/b.js': 'export function b() {}\n',
      'code/lib/draft.js': 'draft();\n',
      'code/src/main.js': "import { a } from '#lib/a';\na();\n",
      'code/.cbvisualignore': '# not ready\ndraft.js\n',
    },
    (dir) => {
      const files = (...args) => {
        const { status, out } = run(dir, 'code', '--site', 'site', ...args);
        assert.equal(status, 0, out);
        const { files: all, syms } = JSON.parse(fs.readFileSync(path.join(dir, 'site', 'data.json'), 'utf8'));
        return [all.map((f) => f.p).join(' '), all.reduce((n, f) => n + f.r.length / 4, 0) > 0, syms.n.length];
      };
      assert.deepEqual(files(), ['lib/a.js lib/old/b.js package.json src/main.js', true, 2]);
      assert.deepEqual(
        files('--exclude', 'old/', '--exclude', '*.json'),
        ['lib/a.js src/main.js', true, 1],
        'imports still work',
      );
      assert.deepEqual(files('--include', 'lib', '--include', '/src'), ['lib/a.js lib/old/b.js src/main.js', true, 2]);
      assert.match(run(dir, 'code', '--include', 'nothing').out, /No readable source files/);
      const readme = fs.readFileSync(path.join(import.meta.dirname, '..', 'README.md'), 'utf8');
      const help = run(dir, '--help').out;
      assert.ok(readme.includes(help.slice(help.indexOf('  -o, --out')).trimEnd()), 'copy the options of --help to the README');
    },
  ));
