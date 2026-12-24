// What rustdoc says about every name in a crate without dependencies. It reads the code; nothing is built or run.
//   node oracle-rust.js <folder> <files.json> <truth.json> [options of rustdoc…]
// Its pages with the source have a link on every name, to the page of a library or to lines of the crate.
// The format of the truth file is described in compare.js. A use that leads to a trait gets `isTrait`:
// which impl is meant is more than rustdoc says there.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [root, list, out, ...options] = process.argv.slice(2);
const docs = `${out}.docs`;
const args = ['-Zunstable-options', '--generate-link-to-definition', '--document-private-items', '--cap-lints', 'allow'];
execFileSync('rustdoc', [...args, '--crate-name', 'it', '--edition', '2021', ...options, 'src/lib.rs', '-o', docs], {
  cwd: root,
  env: { ...process.env, RUSTC_BOOTSTRAP: '1' }, // the links are not in the stable version yet
  stdio: ['ignore', 'ignore', 'inherit'],
});

const text = new Map();
const lines = new Map();
for (const f of JSON.parse(fs.readFileSync(list, 'utf8')))
  if (f.lang === 'rust') {
    const src = fs.readFileSync(path.join(root, f.path), 'utf8');
    text.set(f.path, src);
    lines.set(f.path, [0, ...[...src.matchAll(/\n/g)].map((m) => m.index + 1)]);
  }

const ENTITY = { lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ', amp: '&' };
const plain = (s) => s.replace(/&(#?\w+);/g, (all, name) => ENTITY[name] ?? all);
const ITEM = 'fn|struct|enum|trait|type|const|static|union|mod|macro_rules!';

/** Where `name` is written in lines a to b of a file, and whether that is an item. */
function definition(f, a, b, name) {
  const at = lines.get(f);
  const src = text.get(f).slice(at[a - 1], at[b]);
  const m = new RegExp(`\\b(?:${ITEM})\\s+(?:mut\\s+)?${name}\\b`).exec(src);
  const first = src.search(new RegExp(`\\b${name}\\b`));
  // An item starts on the first of its lines; further on it is one inside something else.
  if (m && !/[;{}]\s*$/m.test(src.slice(0, m.index).split('\n').slice(0, -1).join('\n')))
    return { o: at[a - 1] + m.index + m[0].length - name.length, isItem: true };
  return first < 0 ? null : { o: at[a - 1] + first, isItem: false };
}
/** Is the item at this offset one of a trait? */
function isInTrait(f, o) {
  const above = text.get(f).slice(0, o).split('\n');
  const depth = /^\s*/.exec(above.pop())[0].length;
  const outer = above.reverse().find((l) => l.trim() && !/^\s*(\/\/|#|where\b|[)}])/.test(l) && /^\s*/.exec(l)[0].length < depth);
  return /\btrait\b/.test(outer || '');
}

const isImport = (src, o) => /(^|[;}\n])\s*(pub(\([^)]*\))?\s+)?use\s[^;]*$/.test(src.slice(Math.max(0, o - 1500), o));

const uses = [];
const seen = [];
function page(f, file) {
  const html = fs.readFileSync(file, 'utf8').replace(/<a href=#\d+ id=\d+ data-nosnippet>\d+<\/a>/g, '');
  const start = html.indexOf('<pre class="rust"><code>') + 24;
  const src = text.get(f);
  seen.push(f);
  let o = 0;
  let link = null;
  for (const [, close, tag, attributes, words] of html
    .slice(start, html.lastIndexOf('</code></pre>'))
    .matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (tag) {
      if (tag === 'a') link = close ? null : /href="([^"]*)"/.exec(attributes)?.[1] || null;
      continue;
    }
    const said = plain(words);
    if (src.slice(o, o + said.length) !== said) throw new Error(`${f}: lost at ${o}`);
    if (link)
      for (const m of said.matchAll(/[A-Za-z_]\w*/g)) {
        const use = judge(f, o + m.index, m[0], link);
        // The map shows what a file imports as one line between files, not name by name.
        if (use.c === 'in' && isImport(src, o)) use.c = 'import';
        uses.push(use);
      }
    o += said.length;
  }
}
function judge(f, o, n, link) {
  const use = { f, o, n };
  const m = /^((?:\.\.\/)*)([^:#]*)#(\d+)(?:-(\d+))?$/.exec(link);
  // The page of an item: that is its name where it is defined.
  if (!m) return { ...use, c: /^https?:/.test(link) ? 'out' : 'def', k: 'library', isTrait: /\/trait\.\w+\.html#/.test(link) };
  const [, up, to, a, b = a] = m;
  const file = to ? path.posix.join(path.posix.dirname(f), up, to).replace(/\.html$/, '') : f;
  const d = text.has(file) ? definition(file, Number(a), Number(b), n) : null;
  if (!d) return { ...use, c: 'unknown' };
  if (file === f && d.o === o) return { ...use, c: 'def' };
  const isTrait = d.isItem && isInTrait(file, d.o);
  return { ...use, c: d.isItem ? 'in' : 'out', k: 'item', d: [[file, d.o, 'item', 1, null]], isTrait };
}
const pages = path.join(docs, 'src/it');
for (const f of text.keys()) {
  const file = path.join(pages, `${path.posix.relative('src', f)}.html`);
  if (f.startsWith('src/') && fs.existsSync(file)) page(f, file);
}
fs.writeFileSync(out, JSON.stringify({ lang: 'rust', seen, uses }));
