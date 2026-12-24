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

// Java and C# have it inside a class.
const MAIN = {
  java: /^\s*public\s+static\s+void\s+main\s*\(/m,
  csharp:
    /^\s*((public|private|internal|static|async|unsafe)\s+)*static\s+((async|unsafe)\s+)*(void|int|Task(<int>)?)\s+Main\s*\(/m,
};

/** Marks files with `entry`. */
export function markEntries(files) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const mark = (dir, target) => {
    if (typeof target !== 'string') return;
    const p = path.posix.normalize(path.posix.join(dir, target));
    const f = [p, `${p}.js`, `${p}.ts`, `${p}/index.js`, `${p}/index.ts`].map((x) => byPath.get(x)).find(Boolean);
    if (f?.lang) f.entry = true;
  };
  const markModule = (dir, module) => {
    const tail = module.replaceAll('.', '/');
    for (const p of [path.posix.join(dir, tail), path.posix.join(dir, 'src', tail)])
      for (const end of ['.py', '/__init__.py']) if (byPath.has(p + end)) byPath.get(p + end).entry = true;
  };
  for (const f of files) {
    const base = path.posix.basename(f.path);
    if (base === 'package.json') {
      const { bin, main, exports } = parsed(f.src);
      for (const target of typeof bin === 'object' && bin ? Object.values(bin) : [bin]) mark(f.dir, target);
      mark(f.dir, main);
      // exports: './a.js', or for each path and each condition: { '.': { import: './a.js' } }
      const collect = (v) => (typeof v === 'string' ? mark(f.dir, v) : Object.values(v || {}).forEach(collect));
      collect(exports?.['.'] ?? (Object.keys(exports || {}).some((k) => k[0] === '.') ? null : exports));
    } else if (base === 'pyproject.toml') {
      const tables = f.src.matchAll(/^\[(?:project\.(?:gui-)?scripts|tool\.poetry\.scripts)\]\n([^[]*)/gm);
      for (const [, scripts] of tables) for (const [, module] of scripts.matchAll(MODULE)) markModule(f.dir, module);
    } else if (/^setup\.(py|cfg)$/.test(base)) {
      const scripts = /\bconsole_scripts\b([^\]]*?)(\]|\n\[|\n\n|$)/.exec(f.src)?.[1] || '';
      for (const [, module] of scripts.matchAll(MODULE)) markModule(f.dir, module);
    } else if (f.lang === 'python') f.entry ||= base === '__main__.py' || RUN_BY_NAME.test(f.src.replace(LONG_STRING, ''));
    else if (MAIN[f.lang]) f.entry ||= MAIN[f.lang].test(f.src);
    else if (f.lang && f.lang !== 'bash') f.entry ||= f.src.startsWith('#!');
  }
}
