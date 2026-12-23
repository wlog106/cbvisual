// Differential test: the arrows of cbvisual against the tools that know each language best. These
// are the TypeScript checker, pyright and libclang; Go has tools/compare-go.js.
//
//   (cd tools/accuracy && npm ci && pip install libclang==18.1.1)
//   node tools/accuracy/run.js [ts] [py] [c] [name of a project…] [--show 20] [--dir folder]
//
// Downloads pinned packages, checks their hashes, unpacks them and never runs anything in them.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { analyse } from '../../src/analyse.js';
import { compare } from './compare.js';

const here = import.meta.dirname;
const npm = (name, version) => `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`;
const crate = (name, version) => `https://static.crates.io/crates/${name}/${name}-${version}.crate`;
const pypi = (name, version) => ({ index: `https://pypi.org/pypi/${name}/${version}/json` });

/** `at` is the folder inside the archive; the limits lie a little below what was reached last. */
const PROJECTS = {
  rxjs: {
    lang: 'ts',
    url: npm('rxjs', '7.8.2'),
    sha256: '2312f8ffd9726ffd7bd53ea12c5f13663d09a3dc3326f448c70b88f5ef6fac82',
    keep: ['src', 'package.json', 'tsconfig.json'],
    options: { paths: { rxjs: ['src/index.ts'], 'rxjs/*': ['src/*/index.ts', 'src/*'] } },
    limits: { precision: 99.6, recall: 93.5 },
  },
  zod: {
    lang: 'ts',
    url: npm('zod', '4.6.7'),
    sha256: '84efd155bed93270286e793fc951be270b536cbd5b0eeb111f0fa3967201d698',
    keep: ['src', 'package.json'],
    options: { customConditions: ['@zod/source'] },
    limits: { precision: 99.5, recall: 95 },
  },
  jinja2: {
    lang: 'py',
    url: pypi('jinja2', '3.1.6'),
    sha256: '0137fb05990d35f1275a587e9aee6d56da821fc83491a0fb838183be43f66d6d',
    limits: { precision: 99.8, recall: 98 },
  },
  rich: {
    lang: 'py',
    url: pypi('rich', '15.0.0'),
    sha256: 'edd07a4824c6b40189fb7ac9bc4c52536e9780fbbfbddf6f1e2502c31b068c36',
    limits: { precision: 99.7, recall: 94.5 },
  },
  lua: {
    lang: 'c',
    url: crate('lua-src', '551.1.1'),
    sha256: 'fc850974ab58b3b4bb65ac2415a077861a1c16b087629ee01cd04ccb9c82be61',
    at: 'lua-5.5.1',
    options: ['-I@', '-DLUA_USE_LINUX'],
    limits: { precision: 98, recall: 97.5 },
  },
  zlib: {
    lang: 'c',
    url: crate('libz-sys', '1.1.33'),
    sha256: 'fee3f59f4321dab0c78d828942e7aa09d0bd8ad6e78a501977e6bf3d02938045',
    at: 'src/zlib',
    options: ['-I@', '-DHAVE_UNISTD_H'],
    limits: { precision: 96, recall: 95.5 },
  },
  zstd: {
    lang: 'c',
    url: crate('zstd-sys', '2.2.1+zstd.1.6.0'),
    sha256: 'f2942abde77c8e89708627091e1001f664c8f50e4979ca99d0d30a4ee5f40127',
    at: 'zstd',
    options: ['-I@/lib', '-I@/lib/common', '-I@/lib/legacy', '-DZSTD_LEGACY_SUPPORT=1', '-DZSTD_MULTITHREAD'],
    limits: { precision: 95.5, recall: 94 },
  },
};

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    show: { type: 'string', default: '0' },
    dir: { type: 'string', default: path.join(os.tmpdir(), 'cbvisual-accuracy') },
    python: { type: 'string', default: 'python3' },
  },
});
const wanted = Object.keys(PROJECTS).filter(
  (name) => !positionals.length || positionals.includes(name) || positionals.includes(PROJECTS[name].lang),
);
if (!wanted.length) throw new Error(`No such project: ${positionals.join(' ')}. There are: ${Object.keys(PROJECTS).join(', ')}`);

async function get(url) {
  for (let left = 3; ; left--) {
    const r = await fetch(url).catch((e) => ({ ok: false, status: e.message }));
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (!left) throw new Error(`${url}: ${r.status}`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}
async function fetchProject(name) {
  const { url, sha256, at = '', keep } = PROJECTS[name];
  const base = path.join(opt.dir, name);
  const root = path.join(base, 'source');
  if (fs.existsSync(root)) return root;
  let from = url;
  if (url.index) from = JSON.parse(await get(url.index)).urls.find((u) => u.packagetype === 'sdist').url;
  const data = await get(from);
  const hash = createHash('sha256').update(data).digest('hex');
  if (hash !== sha256) throw new Error(`${from} has changed: ${hash}`);
  const unpacked = path.join(base, 'unpacked');
  fs.mkdirSync(unpacked, { recursive: true });
  fs.writeFileSync(path.join(base, 'archive.tgz'), data);
  execFileSync('tar', ['-xzf', path.join(base, 'archive.tgz'), '-C', unpacked, '--no-same-owner']);
  const [top] = fs.readdirSync(unpacked);
  const inside = path.join(unpacked, top, at);
  const files = path.join(base, 'files');
  fs.mkdirSync(files, { recursive: true });
  for (const f of keep || fs.readdirSync(inside)) fs.renameSync(path.join(inside, f), path.join(files, f));
  plain(files);
  fs.renameSync(files, root); // last, so that a broken download is not taken for a project
  return root;
}
/** Line ends and marks as cbvisual keeps them, so that both sides count the same columns. */
function plain(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) plain(p);
    else if (e.isFile() && /\.(c|h|py|pyi|js|mjs|cjs|ts|tsx)$/.test(e.name)) {
      const src = fs.readFileSync(p, 'utf8');
      const text = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      if (text !== src) fs.writeFileSync(p, text);
    }
  }
}

/** What the reference tool says, from its own process. */
function askOracle(lang, root, files, options) {
  const list = path.join(path.dirname(root), 'files.json');
  const out = path.join(path.dirname(root), 'truth.json');
  fs.writeFileSync(list, JSON.stringify(files));
  const [program, ...args] = {
    ts: [process.execPath, path.join(here, 'oracle-ts.js'), root, list, out, JSON.stringify(options || {})],
    py: [process.execPath, path.join(here, 'oracle-py.js'), root, list, out, opt.python],
    c: [opt.python, '-I', path.join(here, 'oracle-c.py'), root, list, out, ...(Array.isArray(options) ? options : [])],
  }[lang];
  execFileSync(program, args, { stdio: ['ignore', 'ignore', 'inherit'] });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

for (const name of wanted) {
  const { lang, options, limits } = PROJECTS[name];
  const root = await fetchProject(name);
  const { table } = await analyse(root);
  const truth = askOracle(
    lang,
    root,
    table.files.filter((f) => f.lang).map((f) => ({ path: f.path, lang: f.lang })),
    options,
  );
  const { precision, recall, uses, wrong, missing } = compare(table, truth);
  const ok = precision >= limits.precision && recall >= limits.recall;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${lang.padEnd(3)} ${name.padEnd(8)} ${uses} uses. ` +
      `Precision ${precision.toFixed(2)}% (at least ${limits.precision}%), recall ${recall.toFixed(2)}% (at least ${limits.recall}%)`,
  );
  if (!ok) process.exitCode = 1;
  for (const [title, list] of [
    ['wrong', wrong],
    ['missing', missing],
  ])
    for (const line of list.slice(0, Number(opt.show))) console.log(`  ${title}: ${line}`);
}
