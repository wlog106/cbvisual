// What each name in the PHP files of a folder means, as PHPStan has it. PHPStan reads the code and runs none of
// it; the folder has no vendor/autoload.php to load, for only what is in the archive is there.
//
//   node tools/accuracy/oracle-php.js <folder> <out.json> <phpstan.phar>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [root, out, phar] = process.argv.slice(2).map((p) => path.resolve(p));
const work = path.join(path.dirname(out), `${path.basename(out)}.work`);
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'parts'), { recursive: true });
const rules = path.join(import.meta.dirname, 'OraclePhp.php');
const config = path.join(work, 'phpstan.neon');
const quoted = (p) => JSON.stringify(p);
fs.writeFileSync(
  config,
  `parameters:
  customRulesetUsed: true
  paths: [${quoted(root)}]
  tmpDir: ${quoted(path.join(work, 'tmp'))}
  phpVersion: 80400
  fileExtensions: [php, phtml]
services:
  - class: OraclePhp
    tags: [phpstan.rules.rule]
`,
);
const args = [
  '-d',
  'memory_limit=4G',
  phar,
  'analyse',
  '-c',
  config,
  '-a',
  rules,
  '--no-progress',
  '--memory-limit=4G',
  '--error-format=raw',
];
try {
  execFileSync('php', args, { cwd: work, env: { ...process.env, ORACLE_OUT: path.join(work, 'parts') }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }); // prettier-ignore
} catch (e) {
  // It ends with 1 when it found something to say about the code, and also when it could not start.
  if (/Internal error/.test(e.stdout) || e.status !== 1 || !fs.readdirSync(path.join(work, 'parts')).length)
    throw new Error(`${e.stdout}${e.stderr}`, { cause: e });
}

const lines = fs
  .readdirSync(path.join(work, 'parts'))
  .flatMap((f) => fs.readFileSync(path.join(work, 'parts', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))); // prettier-ignore
const short = (f) => path.relative(root, f).split(path.sep).join('/');

/** PHPStan counts bytes, everybody else here counts UTF-16. */
const texts = new Map();
const offset = (file, end, name) => {
  if (!texts.has(file)) texts.set(file, fs.readFileSync(file));
  const bytes = texts.get(file);
  return bytes.subarray(0, end).toString('utf8').length - name.length;
};
const defs = new Map(); // kind:name -> definitions
const methods = new Map(); // file:name -> definitions
for (const d of lines.filter((l) => l.def)) {
  const at = [short(d.f), offset(d.f, d.e, d.n), d.def, true];
  const [map, key] = d.def === 'method' ? [methods, `${d.f}:${d.n.toLowerCase()}`] : [defs, keyOf(d.def, d.as)];
  if (!map.has(key)) map.set(key, []);
  if (map.get(key).some((x) => x.at[1] === at[1] && x.at[0] === at[0])) continue;
  map.get(key).push({ at, line: d.line, f: d.f });
  if (map === methods) methods.set(d.f, [...(methods.get(d.f) || []), { at, line: d.line, f: d.f }]);
}
function keyOf(kind, name) {
  if (kind !== 'class' && kind !== 'function') {
    const [, space, last] = /^(.*[\\:])?(.*)$/s.exec(name);
    return `${kind}:${(space || '').toLowerCase()}${last}`;
  }
  return `${kind}:${name.toLowerCase()}`;
}
/** Where [kind, file, name, line, ...] stands. */
function find([kind, file, name, from, to]) {
  if (kind === 'method') {
    const isIn = (d) => d.line >= from && d.line <= to;
    const named = file ? (methods.get(`${file}:${name.toLowerCase()}`) || []).filter(isIn) : [];
    // use Walks { go as walk; }: walk() stands where go() does.
    return (named.length ? named : (methods.get(file) || []).filter(isIn).slice(0, 1)).map((d) => d.at);
  }
  if (!name) return [];
  const all = defs.get(keyOf(kind, name.replace(/^\\/, ''))) || [];
  const near = all.filter((d) => d.f === file);
  return (near.length ? near : all).map((d) => d.at);
}

// Code of a trait is read once for each class that uses it.
const uses = new Map();
for (const u of lines.filter((l) => l.c)) {
  const o = offset(u.f, u.e, u.n);
  const key = `${u.f}:${o}`;
  const d = u.w.flatMap(find);
  const c = u.c === 'in' && !d.length ? 'out' : u.c;
  const old = uses.get(key);
  if (!old) uses.set(key, { f: short(u.f), o, n: u.n, c, k: u.w[0]?.[0] || '', d });
  else {
    old.d.push(...d.filter((x) => !old.d.some((y) => y[0] === x[0] && y[1] === x[1])));
    if (old.d.length) old.c = 'in';
    else if (c === 'unknown') old.c = c;
  }
}
const seen = [...new Set(lines.filter((l) => l.seen).map((l) => short(l.seen)))];
fs.writeFileSync(out, JSON.stringify({ lang: 'php', seen, uses: [...uses.values()] }));
fs.rmSync(work, { recursive: true });
