// Find the files worth mapping and put each one in a class.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const CLASS = { code: 0, test: 1, generated: 2, docs: 3 };

const CODE_EXT = {
  go: 'go',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  ino: 'cpp',
  inl: 'cpp',
  py: 'python',
  pyi: 'python',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  rs: 'rust',
  java: 'java',
  sh: 'bash',
  bash: 'bash',
  bats: 'bash',
};
const TEXT_EXT = new Set(
  (
    'md markdown rst txt adoc yaml yml json toml ini cfg conf env sql proto html css scss ' +
    'tmpl tpl xml cmake mk nix ps1 lua rb php cs kt swift zig asm s S ld service dockerfile graphql tf vue svelte'
  ).split(' '),
);
const TEXT_NAME =
  /^(Makefile|Dockerfile.*|CMakeLists\.txt|Kconfig|LICENSE.*|README.*|go\.mod|Justfile|Vagrantfile|\.clang-format)$/;
const SKIP_NAME =
  /^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|Cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|flake\.lock)$|\.min\.(js|css)$/;
const SKIP_DIR = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'target', 'dist', '.next', '.idea', '.cache']);
const VENDOR = /(^|\/)(vendor|third_party|thirdparty|external|node_modules)\//;
const TEST =
  /(^|\/)(tests?|testdata|testing|__tests__|specs?|fixtures|e2e|mocks?)\/|_test\.[a-z]+$|(^|\/)test_[^/]*\.py$|\.(test|spec)\.[a-z]+$|\.bats$|(^|\/)conftest\.py$/;
const GENERATED_NAME = /\.pb\.(go|cc|h)$|_pb2(_grpc)?\.py$|(^|\/)zz_generated|_generated\.|\.gen\.[a-z]+$|\.d\.ts$/;
const GENERATED_MARK =
  /\bgenerated\b.*\bdo not (edit|modify)|\bdo not (edit|modify)\b.*generated|@generated\b|\bauto-?(matically )?generated\b/i;
const HEAD_LINE = /^\s*($|\/\/|\/\*|\*|#|--|;|<!--|"""|'''|package\b|['"]use strict)/;

const MAX_CODE = 2_000_000,
  MAX_TEXT = 200_000;

function listFiles(root) {
  try {
    const top = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { stdio: ['ignore', 'pipe', 'ignore'] });
    if (top.length) {
      return execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        maxBuffer: 1 << 28,
      })
        .toString()
        .split('\0')
        .filter(Boolean);
    }
  } catch {
    /* not a git checkout: walk it */
  }
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIR.has(e.name)) walk(p);
      } else if (e.isFile()) out.push(p);
    }
  };
  walk('');
  return out;
}

const TOOLING = /(^|\/)\.[^/]+\//; // .github, .vscode, .circleci: not the program itself

/** Only the comments a file opens with count: code may well talk about generated files. */
function saysGenerated(src) {
  for (const line of src.slice(0, 4000).split('\n').slice(0, 40)) {
    if (!HEAD_LINE.test(line)) return false;
    if (GENERATED_MARK.test(line)) return true;
  }
  return false;
}

export function classify(p, src, isCode) {
  if (GENERATED_NAME.test(p) || VENDOR.test(p) || saysGenerated(src)) return CLASS.generated;
  if (TEST.test(p)) return CLASS.test;
  return isCode && !TOOLING.test(p) ? CLASS.code : CLASS.docs;
}

export function scan(root) {
  const files = [],
    skipped = [];
  for (const p of [...new Set(listFiles(root))].sort()) {
    const base = path.posix.basename(p),
      ext = base.includes('.') ? base.split('.').pop() : '';
    const lang = CODE_EXT[ext] || null;
    if (SKIP_NAME.test(base)) {
      skipped.push([p, 'lockfile or minified']);
      continue;
    }
    if (!lang && !TEXT_EXT.has(ext) && !TEXT_NAME.test(base)) {
      skipped.push([p, 'unknown type']);
      continue;
    }
    let st;
    try {
      st = fs.lstatSync(path.join(root, p));
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (st.size > (lang ? MAX_CODE : MAX_TEXT)) {
      skipped.push([p, `too large (${st.size} bytes)`]);
      continue;
    }
    const buf = fs.readFileSync(path.join(root, p));
    if (buf.subarray(0, 8000).includes(0)) {
      skipped.push([p, 'binary']);
      continue;
    }
    const src = buf
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\n+$/, '');
    if (!src) {
      skipped.push([p, 'empty']);
      continue;
    }
    files.push({ path: p, dir: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '', lang, cls: classify(p, src, !!lang), src });
  }
  // A .h that sits among C++ sources is C++.
  const cppDirs = new Set(files.filter((f) => f.lang === 'cpp').map((f) => f.dir));
  for (const f of files) if (f.lang === 'c' && f.path.endsWith('.h') && cppDirs.has(f.dir)) f.lang = 'cpp';
  return { files, skipped };
}
