// Where programs start, as far as the files themselves say so. Main functions are found by the
// viewer; this is for what has none: package.json, scripts, Python modules that can be run.
import path from 'node:path';

const RUN_BY_NAME = /^if\s+__name__\s*==\s*['"]__main__['"]/m;

const LONG_STRING = /("""|''')[\s\S]*?\1/g; // documentation may show how a module is run
const MODULE = /=\s*["']?([\w.]+)(?::[\w.]+)?["']?/g; // tool = "package.module:function"

function parsed(src) {
  try {
    return JSON.parse(src) || {};
  } catch {
    return {}; // someone's half-written or commented package.json is not our problem
  }
}

const RUNNER = /^(.*\/)?(node|tsx|ts-node|nodemon|bun|deno)$/;
// Options whose value is the next word, and not the program.
const WITH_VALUE =
  /^(-r|--require|--loader|--experimental-loader|--import|-w|--watch|--exec|-x|-e|--ext|-i|--ignore|--env-file|-P|--project|-C|--conditions)$/;
const TOOL = /(^|\/)(x?tasks?|tools?|scripts?|build|ci|hack|extra)\//i; // what builds the program, and is not it

/** The files that the scripts called start, serve and the like run: "start-server": "node --import=tsx server/server.js" */
function startedBy(scripts) {
  const isRun = ([name, run]) => /^(start|serve|dev)([-:]?(server|app|prod))?$/.test(name) && typeof run === 'string';
  const commands = Object.entries(scripts || {})
    .filter(isRun)
    .flatMap(([, run]) => run.slice(0, 2000).split(/[&|;]+/));
  return commands.map(programIn).filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !TOOL.test(file));
}
function programIn(command) {
  const list = command.replace(/["']/g, ' ').trim().split(/\s+/);
  let i = list.findIndex((w) => RUNNER.test(w)) + 1;
  if (!i) return '';
  while (/^(run|watch|-.*)$/.test(list[i] || '')) i += WITH_VALUE.test(list[i]) ? 2 : 1;
  return list[i] || '';
}

// Java has it inside a class. For C#, see csharp-declare.js.
const JAVA_MAIN = /^[ \t]*public\s+static\s+void\s+main\s*\(/m;

const SAID = 3;
export const RUNS = 2;
const LIBRARY = 1;
/** Marks files with `entry`: 3 if the project says so, 2 if the file can be run, 1 if it is what those get who import the project. */
export function markEntries(files) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const mark = (dir, target, how = SAID) => {
    if (typeof target !== 'string') return;
    const p = path.posix.normalize(path.posix.join(dir, target));
    const f = [p, `${p}.js`, `${p}.ts`, `${p}/index.js`, `${p}/index.ts`].map((x) => byPath.get(x)).find(Boolean);
    if (f?.lang) f.entry = Math.max(f.entry || 0, how);
  };
  const runs = (f, does) => {
    if (does) f.entry = Math.max(f.entry || 0, RUNS);
  };
  const markModule = (dir, module) => {
    const tail = module.replaceAll('.', '/');
    for (const p of [path.posix.join(dir, tail), path.posix.join(dir, 'src', tail)])
      for (const end of ['.py', '/__init__.py']) if (byPath.has(p + end)) byPath.get(p + end).entry = SAID;
  };
  for (const f of files) {
    const base = path.posix.basename(f.path);
    if (base === 'package.json') {
      const { bin, main, exports, scripts } = parsed(f.src);
      for (const target of startedBy(scripts)) mark(f.dir, target);
      for (const target of typeof bin === 'object' && bin ? Object.values(bin) : [bin]) mark(f.dir, target);
      mark(f.dir, main, LIBRARY); // what one gets who imports it
      // exports: './a.js', or for each path and each condition: { '.': { import: './a.js' } }
      const collect = (v) => (typeof v === 'string' ? mark(f.dir, v, LIBRARY) : Object.values(v || {}).forEach(collect));
      collect(exports?.['.'] ?? (Object.keys(exports || {}).some((k) => k[0] === '.') ? null : exports));
    } else if (base === 'composer.json') {
      for (const target of [parsed(f.src).bin].flat()) mark(f.dir, target);
    } else if (base === 'pyproject.toml') {
      const tables = f.src.matchAll(/^\[(?:project\.(?:gui-)?scripts|tool\.poetry\.scripts)\]\n([^[]*)/gm);
      for (const [, scripts] of tables) for (const [, module] of scripts.matchAll(MODULE)) markModule(f.dir, module);
    } else if (/^setup\.(py|cfg)$/.test(base)) {
      const scripts = /\bconsole_scripts\b([^\]]*?)(\]|\n\[|\n\n|$)/.exec(f.src)?.[1] || '';
      for (const [, module] of scripts.matchAll(MODULE)) markModule(f.dir, module);
    } else if (f.lang === 'python') runs(f, base === '__main__.py' || RUN_BY_NAME.test(f.src.replace(LONG_STRING, '')));
    else if (f.lang === 'java') runs(f, JAVA_MAIN.test(f.src));
    else if (f.lang && f.lang !== 'bash') runs(f, /^#!(?!\s*\[)/.test(f.src)); // #![allow(x)] is Rust
  }
}
