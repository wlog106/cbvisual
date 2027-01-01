// tree-sitter wrapper: source text -> a light tree of named nodes.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TS = require('@vscode/tree-sitter-wasm');
const WASM = path.dirname(require.resolve('@vscode/tree-sitter-wasm'));
const GRAMMAR = {
  go: 'go',
  c: 'cpp',
  cpp: 'cpp',
  python: 'python',
  javascript: 'javascript',
  typescript: 'typescript',
  tsx: 'tsx',
  vue: 'typescript',
  svelte: 'typescript',
  rust: 'rust',
  java: 'java',
  csharp: 'c-sharp',
  php: 'php',
  bash: 'bash',
};

/** Words that stand for a value but have no name in the grammar. */
const VALUES = { csharp: new Set(['this', 'base']) };

/** patience: ms for one file. Text that is not in the language at all can take minutes. */
export const limits = { patience: 8000 };

/** A file that cannot be read in full; the message says why. */
export class Unreadable extends Error {}

let parser;
const langs = {};

export async function initParser(names) {
  if (!parser) {
    await TS.Parser.init();
    parser = new TS.Parser();
  }
  for (const n of names) {
    const g = GRAMMAR[n];
    if (g && !langs[n]) langs[n] = await TS.Language.load(fs.readFileSync(path.join(WASM, `tree-sitter-${g}.wasm`)));
  }
}

/** f(a, /* how *\/ b) has two arguments: what the reader of a tree counts must not have comments in it. */
const isComment = (type) => type.endsWith('comment');

/** @returns {{t:string,s:number,e:number,f:string|null,k:any[],p:any}} a tree without comments */
export function parse(lang, src) {
  parser.setLanguage(langs[lang]);
  const end = Date.now() + limits.patience;
  const tree = parser.parse(src, null, { progressCallback: () => Date.now() > end });
  if (!tree) {
    parser.reset();
    throw new Unreadable('takes too long to parse');
  }
  const c = tree.walk();
  const values = VALUES[lang];
  const conv = (p) => {
    const o = { t: c.nodeType, s: c.startIndex, e: c.endIndex, f: c.currentFieldName || null, k: [], p };
    if (c.gotoFirstChild()) {
      do {
        if (c.nodeIsNamed ? !isComment(c.nodeType) : values?.has(c.nodeType)) o.k.push(conv(o));
      } while (c.gotoNextSibling());
      c.gotoParent();
    }
    return o;
  };
  const root = conv(null);
  c.delete();
  tree.delete();
  return root;
}

/** Places in a tree where the parser met something it does not know. */
export function countErrors(n) {
  let count = n.t === 'ERROR' ? 1 : 0;
  for (const c of n.k) count += countErrors(c);
  return count;
}
export const field = (n, f) => n.k.find((c) => c.f === f);
export const fields = (n, f) => n.k.filter((c) => c.f === f);
export const child = (n, ...t) => n.k.find((c) => t.includes(c.t));

/** Offset -> [line, col] lookup for one source text. */
export function lineIndex(src) {
  const at = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) at.push(i + 1);
  const line = (o) => {
    let a = 0,
      b = at.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (at[m] <= o) a = m;
      else b = m - 1;
    }
    return a;
  };
  return {
    at,
    line,
    pos: (o) => {
      const l = line(o);
      return [l, o - at[l]];
    },
  };
}
