// Turn the analysis into the compact JSON the viewer reads.
import path from 'node:path';
import { markEntries } from './entries.js';
import { headOf } from './git.js';
import { summarise } from './docs.js';

/** Changed lines by file id, with the files that are gone or not on the map named apart. */
function changesFor(files, { since, base, files: changed, removed }, isHidden = () => false) {
  const lines = {};
  const known = new Set();
  for (const f of files) {
    const ranges = changed.get(f.path);
    if (!ranges) continue;
    known.add(f.path);
    const last = f.src.split('\n').length - 1;
    lines[f.id] = ranges.map(([a, b]) => [Math.min(a, last), Math.min(b, last)]);
  }
  // The names of files that were left out on purpose stay out too.
  const unseen = [...changed.keys()].filter((p) => !known.has(p) && !isHidden(p));
  return { since, base, lines, removed: removed.filter((p) => !isHidden(p)), unseen };
}

export function buildModel({ root, table, skipped, isHidden }, { name, changes = null, history = null } = {}) {
  const { files, syms } = table;
  const kinds = [...new Set(syms.map((s) => s.kind))],
    kindId = new Map(kinds.map((k, i) => [k, i]));
  const langs = [...new Set(files.map((f) => f.lang || ''))],
    langId = new Map(langs.map((k, i) => [k, i]));
  const dirDocs = Object.create(null); // a folder may be called constructor
  markEntries(files);
  for (const f of files) {
    f.doc = summarise(f);
    const base = f.path.split('/').pop();
    if (f.lang === 'go' && f.cls !== 1 && f.doc && (!dirDocs[f.dir] || base === 'doc.go')) dirDocs[f.dir] = f.doc;
    if (base === '__init__.py' && f.doc) dirDocs[f.dir] = f.doc;
  }
  for (const f of files) if (/(^|\/)readme(\.md)?$/i.test(f.path) && f.doc) dirDocs[f.dir] ||= f.doc;
  return {
    v: 1,
    name: name || path.basename(root),
    commit: headOf(root),
    changes: changes && changesFor(files, changes, isHidden),
    history: history && { asOf: history.asOf, days: history.days, from: history.from },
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
        e: Number(f.entry) || undefined,
        x: f.external.size ? Object.fromEntries(f.external) : undefined,
        h: history?.files.get(f.path),
        r: refs,
        s: f.src,
      };
    }),
    dirDocs,
    kin: table.kin.flat(),
    parts: table.parts.length ? table.parts : undefined,
    syms: {
      n: syms.map((s) => s.name),
      k: syms.map((s) => kindId.get(s.kind)),
      f: syms.map((s) => s.file.id),
      a: syms.map((s) => s.l0),
      b: syms.map((s) => s.l1),
      l: syms.map((s) => s.line),
      c: syms.map((s) => s.col),
      p: syms.map((s) => s.parent),
      o: syms.map((s) => s.recv?.replace(/#\d+$/, '') || 0),
    },
  };
}
