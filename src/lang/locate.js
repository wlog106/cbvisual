// Which file an import means, for each family of languages.
import path from 'node:path';
import { TsConfigs } from './tsconfig.js';
import { FAMILY, common } from './walk.js';

const join = (...a) => path.posix.normalize(path.posix.join(...a)).replace(/^\.\/?/, '');
const ENDINGS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.d.ts', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];
/** Where nothing else decides, the name does: the order in which files are read must not. */
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
function nearest(f, c) {
  if (c.length < 2) return c[0] || null;
  return c
    .map((x) => [common(f.dir, x.dir) * 100 - x.path.split('/').length, x])
    .sort((a, b) => b[0] - a[0] || byPath(a[1], b[1]))[0][1];
}
function crateRoot(f, P) {
  let d = f.dir;
  for (;;) {
    if (P.get(d ? `${d}/lib.rs` : 'lib.rs') || P.get(d ? `${d}/main.rs` : 'main.rs')) return d;
    if (!d) return f.dir;
    d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
  }
}

export class Places {
  constructor(table) {
    this.table = table;
    this.stem = new Map(); // name of a file without its ending -> files
  }
  /** What there is to find: files by their names, and what package.json says. */
  survey(files) {
    const { table } = this;
    for (const f of files) {
      const parts = f.path.replace(/\.[^./]+$/, '').split('/');
      const key = parts[parts.length - 1];
      if (!this.stem.has(key)) this.stem.set(key, []);
      this.stem.get(key).push(f);
    }
    this.tsConfigs = new TsConfigs(table.manifests);
    this.pkgJson = new Map();
    this.pkgMain = new Map(); // folder -> the files its package.json opens with
    this.privateImports = []; // [folder, entries of "imports" in its package.json]
    for (const f of table.manifests) {
      if (!f.path.endsWith('package.json')) continue;
      try {
        const { name, imports, source, types, module, main } = JSON.parse(f.src) || {};
        this.pkgMain.set(f.dir, { typed: [types, source, module, main], plain: [source, module, main, types] });
        if (typeof name === 'string') this.pkgJson.set(name, f.dir);
        if (imports) this.privateImports.push([f.dir, Object.entries(imports)]);
      } catch {
        /* not ours to fix */
      }
    }
  }

  /** import '#lib/x': package.json says where that is, for one name or for a pattern with a star. */
  privateImport(spec, open) {
    for (const [dir, entries] of this.privateImports) {
      for (const [from, target] of entries) {
        const [head, tail] = from.split('*');
        if (tail === undefined ? spec !== from : !spec.startsWith(head) || !spec.endsWith(tail)) continue;
        const star = tail === undefined ? '' : spec.slice(head.length, spec.length - tail.length);
        const all = [];
        const collect = (v) => (typeof v === 'string' ? all.push(v) : Object.values(v || {}).forEach(collect));
        collect(target); // one path, or one for each condition
        for (const to of all) {
          const file = open(dir, to.replaceAll('*', star));
          if (file) return file;
        }
      }
    }
    return null;
  }
  bySuffix(f, want, fam) {
    const key = want.split('/').pop();
    const c = (this.stem.get(key) || []).filter(
      (x) => FAMILY[x.lang] === fam && `/${x.path.replace(/\.[^./]+$/, '')}`.endsWith(`/${want}`),
    );
    return nearest(f, c);
  }
  /** The file that an import, #include or `source` in file f means, or null. */
  locate(f, fam, spec) {
    const inFamily = {
      c: this.inC,
      js: this.inJavascript,
      py: this.inPython,
      java: this.inJava,
      sh: this.inShell,
      rs: this.inRust,
    }[fam];
    return inFamily ? inFamily.call(this, f, spec) : null;
  }
  /** #include "a/b.h" */
  inC(f, spec) {
    const P = this.table.byPath;
    const rel = P.get(join(f.dir, spec));
    if (rel) return rel;
    const base = spec.split('/').pop();
    const c = (this.stem.get(base.replace(/\.[^.]+$/, '')) || []).filter((x) =>
      `/${x.path}`.endsWith(`/${spec.replace(/^(\.\.?\/)+/, '')}`),
    );
    return nearest(f, c);
  }
  /** import './x.js', '#lib/x', '@/x' or 'a-package-of-this-repository' */
  inJavascript(f, spec) {
    const P = this.table.byPath;
    const tryAll = (b) => {
      for (const e of ENDINGS) {
        const x = P.get(`${b}${e}`.replace(/^\//, ''));
        if (x?.lang) return x;
      }
      const m = /^(.*)\.[mc]?js$/.exec(b); // TypeScript sources import "./x.js"
      return m ? P.get(`${m[1]}.ts`) || P.get(`${m[1]}.tsx`) || null : null;
    };
    if (spec.startsWith('.')) {
      const at = join(f.dir, spec).replace(/\/$/, '');
      const mains =
        this.pkgMain.get(at)?.[f.lang === 'javascript' ? 'plain' : 'typed'].filter((m) => typeof m === 'string') || [];
      for (const b of [at, ...mains.map((m) => join(at, m))]) {
        const x = tryAll(b);
        if (x) return x;
      }
      return null;
    }
    const said = this.tsConfigs.locate(f, spec, tryAll);
    if (said !== undefined) return said;
    if (spec[0] === '#') return this.privateImport(spec, (dir, to) => tryAll(join(dir, to)));
    if (/^\$lib(\/|$)/.test(spec)) {
      // SvelteKit's own name for src/lib; the settings that say so are only made when it is built.
      for (let d = f.dir; ; d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '') {
        const x = tryAll(join(d, 'src/lib', spec.slice(5)));
        if (x || !d) return x;
      }
    }
    for (const [name, dir] of this.pkgJson) {
      if (spec !== name && !spec.startsWith(`${name}/`)) continue;
      const rest = spec.slice(name.length + 1);
      for (const b of rest ? [rest, `src/${rest}`] : ['src/index', 'index', 'src/main', 'lib/index']) {
        const x = tryAll(join(dir, b));
        if (x) return x;
      }
    }
    const alias = /^[@~]\/(.+)/.exec(spec);
    if (alias) {
      const w = alias[1].replace(/\.([jt]sx?|vue|svelte)$/, '');
      return this.bySuffix(f, w, 'js') || this.bySuffix(f, `${w}/index`, 'js');
    }
    return null;
  }
  /** import a.b, from ..a import b */
  inPython(f, spec) {
    const P = this.table.byPath;
    const dots = /^\.*/.exec(spec)[0].length,
      rest = spec.slice(dots).replace(/\./g, '/');
    const at = (b) => P.get(`${b}.py`) || P.get(b ? `${b}/__init__.py` : '__init__.py') || P.get(`${b}.pyi`);
    if (dots) {
      let d = f.dir;
      for (let i = 1; i < dots; i++) d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
      return at(join(d, rest)) || null;
    }
    // An absolute import starts above the package a file is in, so `import json` in a package that
    // has a json.py means the library.
    let d = f.dir;
    while (this.table.packages.has(d)) {
      if (!d) return null;
      d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
    }
    for (;;) {
      const x = at(join(d, rest));
      if (x) return x;
      if (!d) break;
      d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
    }
    return rest.includes('/')
      ? this.bySuffix(f, rest, 'py') || this.bySuffix(f, `${rest}/__init__`, 'py')
      : at(`src/${rest}`) || null;
  }
  /** import a.b.Outer.Inner */
  inJava(f, spec) {
    const parts = spec.split('.');
    // a.b.Outer.Inner and static a.b.Outer.Inner.name live in Outer.java
    for (let n = parts.length; n > 0; n--) {
      if (!/^[A-Z$]/.test(parts[n - 1])) continue;
      const x = this.bySuffix(f, parts.slice(0, n).join('/'), 'java');
      if (x) return x;
    }
    return null;
  }
  /** source ./lib.sh, . "$DIR/lib.sh", . "$(dirname "$0")/lib.sh" */
  inShell(f, spec) {
    const P = this.table.byPath;
    const way = spec.replace(/["']/g, '');
    const lead = /^(\$\(.*\)|\$\{.*?\}|\$\w+)\//s.exec(way)?.[0] || '';
    const rest = way.slice(lead.length);
    if (/[$`*]/.test(rest) || !rest) return null;
    // What lies at home or belongs to Homebrew is not ours, but for the .aliases of somebody's dotfiles.
    if (/^(~|\$\{?HOME\b|\$\(brew )/.test(way))
      return (/^(~|\$\{?HOME\}?)\/\.\w/.test(way) && P.get(way.replace(/^[^/]*\//, ''))) || null;
    const beside = P.get(/show-toplevel/.test(lead) ? join(rest) : join(f.dir, rest));
    if (beside) return beside;
    const want = rest.replace(/^(\.\.?\/)+/, '');
    const all = (
      this.stem.get(
        want
          .split('/')
          .pop()
          .replace(/\.[^.]+$/, ''),
      ) || []
    ).filter((x) => `/${x.path}`.endsWith(`/${want}`));
    if (want.includes('/')) return nearest(f, all);
    // $DIR/nvm.sh may well be on the disk of whoever runs it. Above the script it is ours, or where the variable says.
    const variable = /\w+/.exec(lead)?.[0];
    const said = variable ? [variable, ...f.src.matchAll(new RegExp(`\\b${variable}=(.*)`, 'g'))].join(' ').toLowerCase() : '';
    const words = new Set(said.match(/[a-z\d-]+/g));
    return nearest(
      f,
      all.filter((x) => !x.dir || `${f.dir}/`.startsWith(`${x.dir}/`) || words.has(x.dir.split('/').pop().toLowerCase())),
    );
  }
  /** use crate::a::b, mod a */
  inRust(f, spec) {
    const P = this.table.byPath;
    let seg = spec.split('::');
    const crate = crateRoot(f, P),
      stem = f.path.split('/').pop().replace(/\.rs$/, '');
    const own = /^(mod|lib|main)$/.test(stem) ? f.dir : `${f.dir}/${stem}`;
    let base;
    let root = null; // of another crate, when it is not called lib.rs
    if (seg[0] === 'crate') {
      base = crate;
      seg = seg.slice(1);
    } else if (seg[0] === 'self') {
      base = own;
      seg = seg.slice(1);
    } else if (seg[0] === 'super') {
      base = own;
      while (seg[0] === 'super') {
        base = base.replace(/\/?[^/]*$/, '');
        seg = seg.slice(1);
      }
    } else if (P.get(join(own, `${seg[0]}.rs`)) || P.get(join(own, seg[0], 'mod.rs'))) base = own;
    else {
      const lib = this.crateFor(f, seg[0]);
      if (!lib) return null;
      ({ base, root } = lib);
      seg = seg.slice(1);
    }
    for (let n = seg.length; n >= 0; n--) {
      if (/^(std|core|alloc)$/.test(seg[n])) return null; // crate::lib::std, a common trick to go without it
      const b = join(base || '.', ...seg.slice(0, n));
      const x =
        (n && (P.get(`${b}.rs`) || P.get(`${b}/mod.rs`))) ||
        (!n &&
          (P.get(root) || P.get(join(b, 'lib.rs')) || P.get(join(b, 'main.rs')) || P.get(join(b, 'mod.rs')) || P.get(`${b}.rs`)));
      if (x) return x;
    }
    return null;
  }
  /** Which crate a name means to a file: several may be called so, like a library and what makes it known to Python. */
  crateFor(f, name) {
    const all = this.crates().get(name);
    if (!all) return null;
    const own = this.manifestOf(f);
    const paths = own ? [...own.src.matchAll(/\bpath[ \t]*=[ \t]*["']([^"']+)["']/g)].map((m) => join(own.dir || '.', m[1])) : [];
    if (/^(std|core|alloc)$/.test(name) && !new RegExp(`^[ \\t]*(\\[dependencies\\.)?${name}\\b`, 'm').test(own?.src))
      return null;
    const pick = [(c) => paths.includes(c.manifest.dir || '.'), (c) => c.manifest === own, (c) => c.isPackage, () => true].find(
      (is) => all.some(is),
    );
    const manifest = nearest(
      f,
      all.filter(pick).map((c) => c.manifest),
    );
    return all.find((c) => c.manifest === manifest);
  }
  /** The Cargo.toml that a file belongs to. */
  manifestOf(f) {
    this._cargo ||= new Map(this.table.manifests.filter((m) => m.path.endsWith('Cargo.toml')).map((m) => [m.dir, m]));
    for (let d = f.dir; ; d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '') {
      if (this._cargo.has(d) || !d) return this._cargo.get(d) || null;
    }
  }
  /** name -> the crates that are called so */
  crates() {
    if (this._crates) return this._crates;
    this._crates = new Map();
    for (const f of this.table.manifests) {
      if (!f.path.endsWith('Cargo.toml')) continue;
      const [pack, lib] = ['package', 'lib'].map((name) => tableIn(f.src, name));
      const name = (lib('name') || pack('name') || '').replace(/-/g, '_');
      if (!name) continue;
      const root = join(f.dir || '.', lib('path') || 'src/lib.rs');
      const isPackage = pack('name')?.replace(/-/g, '_') === name;
      if (!this._crates.has(name)) this._crates.set(name, []);
      this._crates.get(name).push({ base: root.replace(/\/?[^/]*$/, ''), root, manifest: f, isPackage });
    }
    return this._crates;
  }
}

/** What the table [name] of a TOML file gives for a key, if that is a text. Lists in it may have brackets too. */
function tableIn(src, name) {
  const body =
    new RegExp(
      `^[ \\t]*\\[[ \\t]*${name}[ \\t]*\\][^\\n]*\\n([\\s\\S]*?)(?=^[ \\t]*\\[[^\\n]*\\][ \\t]*(?:#[^\\n]*)?\\r?$|$(?![\\s\\S]))`,
      'm',
    ).exec(src)?.[1] || '';
  return (key) => new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*["']([^"']+)["']`, 'm').exec(body)?.[1];
}

/** What an import is called that leads out of this repository. */
export function externalName(fam, spec) {
  if (fam === 'c') return `<${spec}>`;
  if (fam === 'py') return spec.split('.')[0];
  if (fam === 'js')
    return spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.replace(/^node:/, '').split('/')[0];
  if (fam === 'rs') {
    const s = spec.split('::')[0];
    return ['crate', 'self', 'super'].includes(s) ? null : s;
  }
  if (fam === 'java') return spec.split('.').slice(0, 3).join('.');
  return null;
}

/** strict: give up on a tie rather than guess. */
export function nearestSym(table, f, c, strict = false) {
  if (c.length < 2) return c[0] ?? null;
  const s = c
    .map((id) => [common(f.path, table.syms[id].file.path), id])
    .sort((a, b) => b[0] - a[0] || byPath(table.syms[a[1]].file, table.syms[b[1]].file) || a[1] - b[1]);
  return strict && (s[0][0] === s[1][0] || s[0][0] === 0) ? null : s[0][1];
}
