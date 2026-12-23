// Where programs start, as far as the files themselves say so. Main functions are found by the
// viewer; this is for what has none: package.json, scripts, Python modules that can be run.
import path from 'node:path';

const RUN_BY_NAME = /^if\s+__name__\s*==\s*['"]__main__['"]/m;

function parsed(src) {
  try {
    return JSON.parse(src) || {};
  } catch {
    return {}; // someone's half-written or commented package.json is not our problem
  }
}

/** Marks files with `entry`. */
export function markEntries(files) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const mark = (dir, target) => {
    if (typeof target !== 'string') return;
    const p = path.posix.normalize(path.posix.join(dir, target));
    const f = [p, `${p}.js`, `${p}.ts`, `${p}/index.js`, `${p}/index.ts`].map((x) => byPath.get(x)).find(Boolean);
    if (f?.lang) f.entry = true;
  };
  for (const f of files) {
    const base = path.posix.basename(f.path);
    if (base === 'package.json') {
      const { bin, main } = parsed(f.src);
      for (const target of typeof bin === 'object' && bin ? Object.values(bin) : [bin]) mark(f.dir, target);
      mark(f.dir, main);
    } else if (base === 'pyproject.toml') {
      const scripts = /^\[project\.(?:gui-)?scripts\]\n([^[]*)/m.exec(f.src)?.[1] || '';
      for (const [, module] of scripts.matchAll(/=\s*["']([\w.]+)(?::[\w.]+)?["']/g)) {
        const tail = module.replaceAll('.', '/');
        const at = path.posix.join(f.dir, tail);
        const src = path.posix.join(f.dir, 'src', tail);
        for (const p of [at, src])
          for (const end of ['.py', '/__init__.py']) if (byPath.has(p + end)) byPath.get(p + end).entry = true;
      }
    } else if (f.lang === 'python') f.entry ||= base === '__main__.py' || RUN_BY_NAME.test(f.src);
    else if (f.lang && f.lang !== 'bash') f.entry ||= f.src.startsWith('#!');
  }
}
