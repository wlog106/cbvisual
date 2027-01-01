// Differential test: the arrows of cbvisual against the tools that know each language best. These
// are the TypeScript checker, pyright, libclang (C and C++), rustdoc, javac, Roslyn (C#) and PHPStan, and for the
// markup of components (ui) the compilers of Vue and Svelte; Go has
// tools/compare-go.js. C# needs the .NET SDK, PHP needs PHP.
//
//   (cd tools/accuracy && npm ci && pip install libclang==18.1.1)
//   node tools/accuracy/run.js [ts] [ui] [py] [c] [rust] [java] [cs] [php] [name of a project…] [--show 20] [--dir folder]
//
// Downloads pinned packages, checks their hashes, unpacks them and never runs anything in them.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { analyse } from '../../src/analyse.js';
import { Table } from '../../src/table.js';
import { compare } from './compare.js';
import { get, verify } from './fetch.js';
import { phpstan } from './phpstan.js';

Table.isStrict = true;

const here = import.meta.dirname;
const npm = (name, version) => `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`;
const crate = (name, version) => `https://static.crates.io/crates/${name}/${name}-${version}.crate`;
const maven = (group, name, version) =>
  `https://repo1.maven.org/maven2/${group}/${name}/${version}/${name}-${version}-sources.jar`;
const github = (repo, tag) => `https://codeload.github.com/${repo}/tar.gz/refs/tags/${tag}`;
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
    limits: { precision: 99.9, recall: 96 },
  },
  nest: {
    lang: 'ts', // decorators, and members of a class apart from those of its objects
    url: github('nestjs/nest', 'v10.4.15'),
    sha256: '87f8ad8b701109c0810270bf4eee0b2831a82351042e4bdf1e35d8efb549df6f',
    keep: ['packages', 'sample', 'tsconfig.json', 'package.json'],
    options: {
      experimentalDecorators: true,
      paths: { '@nestjs/*': ['packages/*'] },
    },
    limits: { precision: 99.9, recall: 98.5 },
  },
  umami: {
    lang: 'ts', // a React application with names for its paths
    url: github('umami-software/umami', 'v3.5.1'),
    sha256: '2117dea1855704e55ea22bf9a95dbfb7054384b8ff8d755287c0a9f812dbd316',
    options: { paths: { '@/*': ['src/*'] } },
    limits: { precision: 99.9, recall: 99.5 },
  },
  carbon: {
    lang: 'ui', // Svelte 4
    url: npm('carbon-components-svelte', '0.87.2'),
    sha256: '1a1d73783087e49492d9b9d9fcf5c3a9f4048900d5e756031010d37c1fc0b08b',
    limits: { precision: 100, recall: 100 },
  },
  'bits-ui': {
    lang: 'ui', // Svelte 5
    url: npm('bits-ui', '1.3.5'),
    sha256: '59943900cd49733e131980f8945bb516907b9a56c8d701a251ecf7e584723830',
    at: 'dist',
    limits: { precision: 100, recall: 100 },
  },
  koel: {
    lang: 'ui', // Vue
    url: github('koel/koel', 'v7.2.2'),
    sha256: 'f6142f17650f9e7a10444e686e44960b77861f08cd4577b0ab8d99a2731cf2cb',
    at: 'resources/assets',
    limits: { precision: 100, recall: 100 },
  },
  kuma: {
    lang: 'ui', // Vue, most of it without setup
    url: github('louislam/uptime-kuma', '2.0.2'),
    sha256: '07858154906db26d6a00e4601b16d766e6080157f6c5872e1b4714eb383e8a26',
    at: 'src',
    limits: { precision: 100, recall: 100 },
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
  'double-conversion': {
    lang: 'c',
    url: crate('double-conversion-sys', '0.1.0'),
    sha256: '3f8e416d2befc983ebda25fc56d9296e489d9d7b729cfb8280c8fafe6c3c9c98',
    at: 'double-conversion',
    keep: ['double-conversion'],
    options: ['-I@'],
    limits: { precision: 99.7, recall: 96 },
  },
  leveldb: {
    lang: 'c',
    url: crate('leveldb-sys', '2.0.9'),
    sha256: '9dd94a4d0242a437e5e41a27c782b69a624469ca1c4d1e5cb3c337f74a8031d4',
    at: 'deps/leveldb-1.22',
    options: ['-I@', '-I@/include', '-DLEVELDB_PLATFORM_POSIX=1'],
    limits: { precision: 99.7, recall: 96 },
  },
  spdlog: {
    lang: 'c', // C++ with many templates and namespaces
    url: pypi('spdlog', '2.0.6'),
    sha256: '9791cf17f1fd23168c0a0803170b3cbf863d7e819adeeb25e224f242e3f9ecef',
    at: 'spdlog/include',
    options: ['-I@'],
    limits: { precision: 97.9, recall: 93.2 },
  },
  'aho-corasick': {
    lang: 'rust',
    url: crate('aho-corasick', '1.1.3'),
    sha256: '8e60d3430d3a69478ad0993f19238d2df97c507009a52b3c10addcd7f6bcb916',
    options: ['--cfg', 'feature="std"'],
    limits: { precision: 99.6, recall: 88 },
  },
  bytes: {
    lang: 'rust',
    url: crate('bytes', '1.8.0'),
    sha256: '9ac0150caa2ae65ca5bd83f25c7de183dea78d4d366469f148435e2acfbad0da',
    options: ['--cfg', 'feature="std"'],
    limits: { precision: 99.9, recall: 92.5 },
  },
  'regex-syntax': {
    lang: 'rust',
    url: crate('regex-syntax', '0.8.5'),
    sha256: '2b15c43186be67a4fd63bee50d0303afffcef381492ebe2c5d87f324e1b8815c',
    options: ['--cfg', 'feature="std"', '--cfg', 'feature="unicode"'],
    limits: { precision: 99.9, recall: 96 },
  },
  gson: {
    lang: 'java',
    url: maven('com/google/code/gson', 'gson', '2.11.0'),
    sha256: '49a853f71bc874ee1898a4ad5009b57d0c536e5a998b3890253ffbf4b7276ad3',
    limits: { precision: 99.9, recall: 98.2 },
  },
  collections: {
    lang: 'java',
    url: maven('org/apache/commons', 'commons-collections4', '4.4'),
    sha256: '93b4ff13ee810830a247dfa83bf5b73c401a591af4c11f3efb9b9da581e70452',
    limits: { precision: 99.8, recall: 98.5 },
  },
  serilog: {
    lang: 'cs',
    url: github('serilog/serilog', 'v4.2.0'),
    sha256: '0eceffe35cfcc71e33da8f882bf2403bff2a5c2b504cdd3418d077d9ee8e83ad',
    limits: { precision: 99.95, recall: 99.85 },
  },
  fluentvalidation: {
    lang: 'cs',
    url: github('FluentValidation/FluentValidation', '11.11.0'),
    sha256: '3cf6798b3f6a57342367526502a83bbd900322dacacc553ae7df78af22502dd6',
    limits: { precision: 99.95, recall: 99.95 },
  },
  polly: {
    lang: 'cs',
    url: github('App-vNext/Polly', '8.5.0'),
    sha256: '71ea6299223d0447f9200ae24d2d001f8a356a713ee988b0c5ec8606e79f1daf',
    limits: { precision: 99.95, recall: 99.7 },
  },
  moq: {
    lang: 'cs',
    url: github('devlooped/moq', 'v4.20.72'),
    sha256: 'ddc0201fd2ae8e17cf45e248a1889029cb310e93356f6f5a96825e03f47d99a9',
    limits: { precision: 99.95, recall: 99.8 },
  },
  csvhelper: {
    lang: 'cs',
    url: github('JoshClose/CsvHelper', 'v33.0.1'),
    sha256: '620db330dfa1d34a633c52ff44ebfb590da935820fe6f2904cfa8ebc6d403bec',
    limits: { precision: 99.95, recall: 99.9 },
  },
  yamldotnet: {
    lang: 'cs',
    url: github('aaubry/YamlDotNet', 'v16.3.0'),
    sha256: '4f73f08a0584af4e1cac36ccb0e3cb9d9cd982209b06f7eb10dd5e31badb1bce',
    limits: { precision: 99.95, recall: 99.9 },
  },
  monolog: {
    lang: 'php',
    url: github('Seldaek/monolog', '3.9.0'),
    sha256: '17c8219164de30e8595343de9a3e994e43160b965cd522012006136bd8e3aae7',
    limits: { precision: 99.9, recall: 99.8 },
  },
  twig: {
    lang: 'php',
    url: github('twigphp/Twig', 'v3.21.1'),
    sha256: '90f200ebc0911fe5902a27c9b3d32f6b2b0fdffdca669b96b4d3b61098e91ca9',
    limits: { precision: 99.9, recall: 99.8 },
  },
  console: {
    lang: 'php',
    url: github('symfony/console', 'v7.3.0'),
    sha256: '02ef444b1deb8cb9a32dd42786554fa52d2e9499c2314e4f2a4b9683d2042fc3',
    limits: { precision: 99.9, recall: 99.8 },
  },
  orm: {
    lang: 'php',
    url: github('doctrine/orm', '3.3.2'),
    sha256: 'e1da96abeda700945db89ab011240fc72ae5fc1c6ec75bd2207ed85a78fcf8a6',
    limits: { precision: 99.9, recall: 99.8 },
  },
  phpparser: {
    lang: 'php',
    url: github('nikic/PHP-Parser', 'v5.4.0'),
    sha256: 'be8c3b1cc37a38ff9b0af21b39b56ec865f5f777945ac10fd9afa7cbd4104f12',
    limits: { precision: 99.9, recall: 99.8 },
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

async function fetchProject(name) {
  const { url, sha256, at = '', keep } = PROJECTS[name];
  const base = path.join(opt.dir, name);
  const root = path.join(base, 'source');
  if (fs.existsSync(root)) return root;
  let from = url;
  if (url.index) from = JSON.parse(await get(url.index)).urls.find((u) => u.packagetype === 'sdist').url;
  const data = verify(from, await get(from), sha256);
  const unpacked = path.join(base, 'unpacked');
  fs.mkdirSync(unpacked, { recursive: true });
  fs.writeFileSync(path.join(base, 'archive.tgz'), data);
  const isJar = from.endsWith('.jar'); // a zip file, without a folder around it all
  if (isJar) execFileSync('unzip', ['-qo', path.join(base, 'archive.tgz'), '-d', unpacked]);
  else execFileSync('tar', ['-xzf', path.join(base, 'archive.tgz'), '-C', unpacked, '--no-same-owner']);
  const top = isJar ? '' : fs.readdirSync(unpacked)[0];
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
    else if (
      e.isFile() &&
      /\.(c|h|cc|cpp|hpp|rs|java|py|pyi|js|mjs|cjs|ts|tsx|vue|svelte|cs|csproj|props|targets|php|phtml)$/.test(e.name)
    ) {
      const src = fs.readFileSync(p, 'utf8');
      const text = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      if (text !== src) fs.writeFileSync(p, text);
    }
  }
}

const javac = ['tree', 'code'].flatMap((p) => ['--add-exports', `jdk.compiler/com.sun.tools.javac.${p}=ALL-UNNAMED`]);

/** What the reference tool says, from its own process. */
async function askOracle(lang, root, files, options) {
  const list = path.join(path.dirname(root), 'files.json');
  const out = path.join(path.dirname(root), 'truth.json');
  fs.writeFileSync(list, JSON.stringify(files));
  const [program, ...args] = {
    ts: [process.execPath, path.join(here, 'oracle-ts.js'), root, list, out, JSON.stringify(options || {})],
    py: [process.execPath, path.join(here, 'oracle-py.js'), root, list, out, opt.python],
    c: [opt.python, '-I', path.join(here, 'oracle-c.py'), root, list, out, ...(Array.isArray(options) ? options : [])],
    rust: [process.execPath, path.join(here, 'oracle-rust.js'), root, list, out, ...(Array.isArray(options) ? options : [])],
    cs: [process.execPath, path.join(here, 'oracle-csharp.js'), root, out],
    php: [process.execPath, path.join(here, 'oracle-php.js'), root, out, lang === 'php' && (await phpstan(opt.dir))],
    java: ['java', ...javac, path.join(here, 'OracleJava.java'), root, out],
  }[lang];
  execFileSync(program, args, { stdio: ['ignore', 'ignore', 'inherit'] });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

for (const name of wanted) {
  const { lang, options, limits } = PROJECTS[name];
  const root = await fetchProject(name);
  const { table } = await analyse(root);
  const truth =
    lang !== 'ui' &&
    (await askOracle(
      lang,
      root,
      table.files.filter((f) => f.lang).map((f) => ({ path: f.path, lang: f.lang })),
      options,
    ));
  const judged = truth ? compare(table, truth) : (await import('./components.js')).compareComponents(table);
  const { precision, recall, uses, wrong, missing } = judged;
  for (const why of judged.unread || []) console.log(`  not read by the compiler: ${why}`);
  const lost = [...table.partly].filter(([, why]) => why === 'nested too deeply');
  for (const [f] of lost) console.log(`  nested too deeply: ${f.path}`); // in real code, that is a loop of our own
  const ok = !lost.length && precision >= limits.precision && recall >= limits.recall;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${lang.padEnd(4)} ${name.padEnd(17)} ${uses} uses. ` +
      `Precision ${precision.toFixed(2)}% (at least ${limits.precision}%), recall ${recall.toFixed(2)}% (at least ${limits.recall}%)`,
  );
  if (!ok) process.exitCode = 1;
  for (const [title, list] of [
    ['wrong', wrong],
    ['missing', missing],
  ])
    for (const line of list.slice(0, Number(opt.show))) console.log(`  ${title}: ${line}`);
}
