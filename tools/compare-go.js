// Differential test: cbvisual's Go references against go/types.
//
//   (cd tools/oracle-go && go build -o /tmp/oracle-go .)
//   /tmp/oracle-go path/to/module > /tmp/truth.tsv
//   node tools/compare-go.js path/to/module /tmp/truth.tsv [--precision 99.9] [--recall 99.8] [--show 20]
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { analyse } from '../src/analyse.js';

const { values: limits, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    precision: { type: 'string', default: '0' },
    recall: { type: 'string', default: '0' },
    show: { type: 'string', default: '0' },
  },
});
const [root, truthFile] = positionals;

const truth = new Map(); // use -> { def, kind }
const kinTruth = new Set(); // 'type place -> interface place'
const loaded = new Set(); // files the type checker saw; others are for another platform
for (const line of fs.readFileSync(truthFile, 'utf8').split('\n')) {
  const [a, b, kind] = line.split('\t');
  if (a === 'FILE') loaded.add(b);
  else if (a === 'IMPL') kinTruth.add(`${b} -> ${kind}`);
  else if (a) truth.set(a, { def: b, kind });
}

const { table } = await analyse(root);
/** file:line:column as Go counts it, in bytes from 1. */
const place = (f, line, col) => {
  const bol = f.ix.at[line];
  return `${f.path}:${line + 1}:${Buffer.byteLength(f.src.slice(bol, bol + col)) + 1}`;
};
const found = new Map();
for (const f of table.files) {
  if (f.lang !== 'go' || !loaded.has(f.path)) continue;
  for (const [at, , target] of f.refs) {
    if (target < 0) continue;
    const s = table.syms[target];
    if (s.name === 'init' && s.kind === 'func') continue; // of import _ "m/plugin", which names nothing
    found.set(place(f, ...f.ix.pos(at)), place(s.file, s.line, s.col));
  }
}

const rows = {};
const missing = [];
const wrong = [];
for (const [use, { def, kind }] of truth) {
  const row = (rows[kind] ||= { truth: 0, right: 0, wrong: 0, missing: 0 });
  row.truth++;
  const mine = found.get(use);
  if (mine === def) row.right++;
  else if (mine) {
    row.wrong++;
    wrong.push(`${use} -> ${mine}, should be ${def}`);
  } else {
    row.missing++;
    missing.push(`${use} -> ${def}`);
  }
}
const invented = [...found].filter(([use]) => !truth.has(use)).map(([use, def]) => `${use} -> ${def}`);
const kin = new Set();
for (const [sub, base] of table.kin) {
  const [a, b] = [table.syms[sub], table.syms[base]];
  if (b.kind === 'interface' && a.file.lang === 'go' && a.file.cls !== 1 && b.file.cls !== 1)
    kin.add(`${a.file.path}:${a.line + 1} -> ${b.file.path}:${b.line + 1}`);
}
const kinWrong = [...kin].filter((x) => !kinTruth.has(x));
const kinMissing = [...kinTruth].filter((x) => !kin.has(x));
const right = Object.values(rows).reduce((t, r) => t + r.right, 0);
const precision = (100 * right) / found.size;
const recall = (100 * right) / truth.size;
console.table(rows);
console.log(`${truth.size} references. Precision ${precision.toFixed(3)}%, recall ${recall.toFixed(3)}%`);
console.log(`${kinTruth.size} implementations. ${kin.size} found, ${kinWrong.length} wrong, ${kinMissing.length} missing`);
const show = Number(limits.show);
if (show) {
  for (const [title, list] of Object.entries({ missing, wrong, invented, kinWrong, kinMissing })) {
    console.log(`\n${title}: ${list.length}`);
    for (const l of list.slice(0, show)) console.log(`  ${l}`);
  }
}
if (precision < Number(limits.precision) || recall < Number(limits.recall)) {
  console.error(`\nBelow the limits: precision ${limits.precision}%, recall ${limits.recall}%`);
  process.exit(1);
}
