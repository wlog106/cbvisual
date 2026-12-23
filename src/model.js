// Turn the analysis into the compact JSON the viewer reads.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { summarise } from './docs.js';

export function buildModel({ root, table, skipped }, opts = {}) {
  const { files, syms } = table;
  const kinds = [...new Set(syms.map((s) => s.kind))],
    kindId = new Map(kinds.map((k, i) => [k, i]));
  const langs = [...new Set(files.map((f) => f.lang || ''))],
    langId = new Map(langs.map((k, i) => [k, i]));
  const dirDocs = {};
  for (const f of files) {
    f.doc = summarise(f);
    const base = f.path.split('/').pop();
    if (f.lang === 'go' && f.cls !== 1 && f.doc && (!dirDocs[f.dir] || base === 'doc.go')) dirDocs[f.dir] = f.doc;
    if (base === '__init__.py' && f.doc) dirDocs[f.dir] = f.doc;
  }
  for (const f of files) if (/(^|\/)readme(\.md)?$/i.test(f.path) && f.doc) dirDocs[f.dir] ||= f.doc;
  let commit = '';
  try {
    commit = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    /* no git */
  }
  return {
    v: 1,
    name: opts.name || path.basename(root),
    commit,
    skipped: skipped.length,
    langs,
    kinds,
    files: files.map((f) => {
      f.refs.sort((a, b) => a[0] - b[0]);
      const refs = [];
      let last = 0,
        end = -1;
      for (const [o, l, t, from] of f.refs) {
        if (o < end) continue;
        refs.push(o - last, l, t, from);
        last = o;
        end = o + l;
      }
      return {
        p: f.path,
        l: langId.get(f.lang || ''),
        c: f.cls,
        d: f.doc || undefined,
        x: f.external.size ? Object.fromEntries(f.external) : undefined,
        r: refs,
        s: f.src,
      };
    }),
    dirDocs,
    kin: table.kin.flat(),
    syms: {
      n: syms.map((s) => s.name),
      k: syms.map((s) => kindId.get(s.kind)),
      f: syms.map((s) => s.file.id),
      a: syms.map((s) => s.l0),
      b: syms.map((s) => s.l1),
      l: syms.map((s) => s.line),
      c: syms.map((s) => s.col),
      p: syms.map((s) => s.parent),
      o: syms.map((s) => s.recv || 0),
    },
  };
}
