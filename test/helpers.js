import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { analyse, arrowsOf } from '../src/analyse.js';
import { Table } from '../src/table.js';
import { buildModel } from '../src/model.js';
import { Graph } from '../viewer/graph.js';
import { layout } from '../viewer/layout.js';

/** A block of source text, without the line break that opens the template. */
export const text = ([source]) => source.replace(/^\n/, '');

Table.isStrict = true; // a fault in an analyser has to fail the tests
export const ROOT = path.join(import.meta.dirname, '..');

/** Write files to a fresh folder, run fn on it, and clean up. */
export async function withProject(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-'));
  try {
    for (const [name, src] of Object.entries(files)) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, src);
    }
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

/** With files that are not tracked yet: a test must see today what CI sees after the commit. */
export async function modelOf(dir, name = 'sample') {
  return buildModel(await analyse(dir, { untracked: true }), { name });
}

/** All files that were given to check(), for tests that need text in every language. */
export const checked = [];

export function arrows(table) {
  const got = {};
  for (const f of table.files) {
    for (const [o, l, t] of [...f.refs].sort((a, b) => a[0] - b[0])) {
      const s = t < 0 ? null : table.syms[t];
      const use = `${f.path}:${f.ix.pos(o)[0] + 1} ${f.src.slice(o, o + l)}`;
      (got[use] ||= []).push(s ? `${s.file.path}:${s.line + 1}` : table.files[~t].path);
    }
  }
  return got;
}

/**
 * Analyse a small project and check where its arrows lead. A use is 'file:line name'; what is
 * expected is 'file:line' for all uses of that name on that line, a list of them, or null for none.
 */
export function check(files, expect) {
  return withProject(files, async (dir) => {
    const { table } = await analyse(dir);
    const got = arrows(table);
    const deep = [...table.partly].filter(([, why]) => why === 'nested too deeply').map(([f]) => f.path);
    assert.deepEqual(deep, [], 'in a small file that is a loop of our own');
    // Which file is read first is an accident: it must not decide where an arrow goes.
    const again = table.files.map(({ path: at, dir: folder, lang, cls, src }) => ({ path: at, dir: folder, lang, cls, src }));
    checked.push(...again.map((f) => ({ ...f, packages: table.packages })));
    assert.deepEqual(arrows(await arrowsOf(again.reverse(), table.packages)), got, 'the order of the files matters');
    for (const [use, want] of Object.entries(expect)) {
      const found = Array.isArray(want) ? got[use] : [...new Set(got[use])];
      assert.deepEqual(found, want === null ? [] : [want].flat(), `${use}\n${JSON.stringify(got, null, 1)}`);
    }
    return table;
  });
}

/**
 * Small deterministic random numbers, so a failure can be repeated. `CBV_SEED=7 CBV_ROUNDS=20 npm test` tries others, and
 * twenty times as many.
 */
export const rounds = (count) => count * (Number(process.env.CBV_ROUNDS) || 1);
export function random(seed) {
  if (!Number.isInteger(seed)) throw new Error('random(seed) gives a function that gives numbers');
  let s = (seed + (Number(process.env.CBV_SEED) || 0)) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * A made-up Go repository: packages of very uneven size that depend on earlier ones, which is the
 * shape that breaks layouts.
 */
export function fakeRepo({ packages = 40, seed = 1, biggest = 60 } = {}) {
  const next = random(seed - (Number(process.env.CBV_SEED) || 0)); // always the same one
  const files = { 'go.mod': 'module ex.com/fake\n', 'README.md': '# Fake\n\nA made-up repository for tests.\n' };
  const made = [];
  for (let p = 0; p < packages; p++) {
    const name = `${'abcdefghijklmnopqrstuvwxyz'[p % 26]}${['store', 'net', 'parse', 'ui', 'core_things', 'x'][Math.floor(next() * 6)]}${p}`;
    const dir = next() < 0.3 && made.length ? `${made[Math.floor(next() * made.length)].dir}/${name}` : `pkg/${name}`;
    const uses = made.filter(() => next() < 0.12).slice(0, 5);
    const imports = uses.map((u) => `\t"ex.com/fake/${u.dir}"\n`).join('');
    const count = 1 + Math.floor(next() ** 4 * biggest);
    for (let f = 0; f < count; f++) {
      let src = `// Package ${name} does thing number ${p}.\npackage ${name}\n\nimport (\n${imports})\n\n`;
      const funcs = 1 + Math.floor(next() ** 2 * 12);
      for (let i = 0; i < funcs; i++) {
        const body = Array.from(
          { length: 1 + Math.floor(next() ** 2 * 40) },
          (_, l) => `\tx${l} := ${l} // ${'word '.repeat(Math.floor(next() * 12))}\n`,
        );
        const calls = uses.filter(() => next() < 0.5).map((u) => `\t${u.name}.F0x0()\n`);
        src += `// F${f}x${i} is made up.\nfunc F${f}x${i}() {\n${body.join('')}${calls.join('')}${f || i ? '\tF0x0()\n' : ''}}\n\n`;
      }
      files[`${dir}/file${f}.go`] = src;
    }
    made.push({ name, dir });
  }
  return files;
}

/** A small project in C#: overloads, a class in three files, properties, a string with holes. */
export const SHOP = {
  'src/Shop/Order.cs': text`
namespace Shop;

/// <summary>What a customer <c>wants</c>.</summary>
public partial class Order {
  public Order(int id) { }
  public Order(string name) : this(1) { }
  public int Total { get; set; }
  public void Pay(int cents) => Pay(cents / 100m, "EUR");
  public void Pay(decimal amount, string currency) { }
}
`,
  'src/Shop/Order.Rules.cs': 'namespace Shop;\npublic partial class Order {\n  void Check() { }\n}\n',
  'src/Shop/Order.Generated.cs': 'namespace Shop;\npublic partial class Order {\n  const int Limit = 1;\n}\n',
  'src/Shop/Till.cs': text`
namespace Shop;
class Till {
  string Close(Order order) {
    order.Pay(1);
    return $"{order.Total:N2} of {new Order(3).Total} \\"paid\\"";
  }
}
`,
  ...Object.fromEntries(
    ['Store', 'Mail', 'Web', 'Stock'].flatMap((name) =>
      [1, 2, 3].map((i) => [
        `src/Shop.${name}/${name}${i}.cs`,
        `namespace Shop.${name};\nclass ${name}${i} {\n${'  // what it does\n'.repeat(60)}  void Go() { }\n}\n`,
      ]),
    ),
  ),
};

export function mapOf(model, { show = [true, false, true, false, true], ...options } = {}) {
  const graph = new Graph(model);
  const root = layout(graph.tree(show), options);
  return { graph, root };
}

export function visit(n, fn) {
  fn(n);
  if (n.type === 'dir') for (const k of n.kids) visit(k, fn);
}

const END = Date.UTC(2026, 5, 1, 9) / 1000;

/** A repository in a folder, with commits that were made a number of days before 1 June 2026, or after, at any hour. */
export function committer(dir) {
  let when = `${END} +0000`;
  let hours = 0; // commits come at all times of the day
  const git = (...args) => {
    const who = ['-c', 'user.name=Somebody', '-c', 'user.email=somebody@example.com', '-c', 'commit.gpgsign=false'];
    return execFileSync('git', ['-C', dir, ...who, ...args], {
      stdio: 'pipe',
      env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
    }).toString();
  };
  git('init', '-qb', 'main');
  return {
    git,
    write: (file, content) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    },
    commit(daysBefore, { add = true } = {}) {
      hours = (hours + 5) % 14;
      when = `${END - daysBefore * 86400 + hours * 3600} +0000`;
      if (add) git('add', '-A');
      git('commit', '-qm', 'a message');
    },
  };
}
