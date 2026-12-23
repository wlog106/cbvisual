// Differential test: cbvisual's Go references against go/types.
//   (cd tools/oracle-go && go run . /path/to/module > /tmp/truth.tsv)
//   node tools/compare-go.js /path/to/module /tmp/truth.tsv
import fs from 'node:fs';
import { analyse } from '../src/analyse.js';

const [root, truthFile, show] = process.argv.slice(2);
const truth = new Map(), files = new Set();
for (const l of fs.readFileSync(truthFile, 'utf8').split('\n')) {
  const [a, b, kind] = l.split('\t');
  if (a === 'FILE') files.add(b); else if (a) truth.set(a, { def: b, kind });
}
const { table } = await analyse(root);
const bytes = (f, line, col) => Buffer.byteLength(f.src.slice(f.ix.at[line], f.ix.at[line] + col)) + 1;
const at = (f, line, col) => `${f.path}:${line + 1}:${bytes(f, line, col)}`;
const mine = new Map();
for (const f of table.files) {
  if (f.lang !== 'go' || !files.has(f.path)) continue;
  for (const [off, , target] of f.refs) {
    if (target < 0) continue;
    const [l, c] = f.ix.pos(off), s = table.syms[target];
    mine.set(at(f, l, c), at(s.file, s.line, s.col));
  }
}
const stat = {}, miss = [], wrong = [], extra = [];
for (const [use, t] of truth) {
  const s = (stat[t.kind] ||= { truth: 0, found: 0, wrong: 0 });
  s.truth++;
  const m = mine.get(use);
  if (m === t.def) s.found++; else if (m) { s.wrong++; wrong.push(`${use} -> ${m} (want ${t.def})`); } else miss.push(`${use} -> ${t.def} ${t.kind}`);
}
for (const [use, d] of mine) if (!truth.has(use)) extra.push(`${use} -> ${d}`);
const tot = Object.values(stat).reduce((a, s) => ({ truth: a.truth + s.truth, found: a.found + s.found, wrong: a.wrong + s.wrong }), { truth: 0, found: 0, wrong: 0 });
stat.TOTAL = tot;
for (const s of Object.values(stat)) s.recall = (100 * s.found / s.truth).toFixed(2) + '%';
console.table(stat);
console.log(`references reported: ${mine.size}, correct: ${tot.found}, precision: ${(100 * tot.found / mine.size).toFixed(2)}%, extra: ${extra.length}`);
if (show) for (const [n, a] of Object.entries({ miss, wrong, extra })) {
  const step = Math.max(1, Math.floor(a.length / +show));
  console.log(`\n${n} (${a.length})`); a.filter((_, i) => i % step === 0).slice(0, +show).forEach((x) => console.log('  ' + x));
}
