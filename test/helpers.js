import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyse } from '../src/analyse.js';
import { buildModel } from '../src/model.js';
import { Graph } from '../viewer/graph.js';
import { layout } from '../viewer/layout.js';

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

export async function modelOf(dir, name = 'sample') {
  return buildModel(await analyse(dir), { name });
}

/** Small deterministic random numbers, so a failure can be repeated. */
export function random(seed) {
  let s = seed >>> 0;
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
  const next = random(seed);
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

export function mapOf(model, { show = [true, false, true, false], aspect = 1.4 } = {}) {
  const graph = new Graph(model);
  const root = layout(graph.tree(show), aspect);
  return { graph, root };
}

export function visit(n, fn) {
  fn(n);
  if (n.type === 'dir') for (const k of n.kids) visit(k, fn);
}
