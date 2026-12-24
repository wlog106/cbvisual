// Settles names across files: which file an import means, what it exports, which class has a method.
// The rule throughout: a missing arrow is better than a wrong one.
import path from 'node:path';
import { CLASS } from '../scan.js';
import { BUILTIN, COMMON } from './names.js';
import { FAMILY, common, found } from './walk.js';

const TEST = CLASS.test;
const GLOBAL = new Set(
  'Object Array Math JSON Number String Promise Reflect Symbol Date console process window document globalThis self module exports Buffer Error Intl'.split(
    ' ',
  ),
);
const IN_STD = /(^|::)(std|core|alloc)(::|$)/;
const STD_MACRO =
  /^(debug_)?(assert|assert_eq|assert_ne|panic|print|println|eprint|eprintln|format|write|writeln|vec|matches|todo|unreachable|unimplemented|dbg|cfg|concat|include_str|line|file|env|try)!$/;
/** Where else to look for what a type has: the one it is another name for, those it extends or implements. */
const above = (file, type) => {
  const same = file.sameAs?.get(type);
  const bases = file.bases?.get(type) || [];
  return same ? [same, ...bases] : bases;
};
/** What a class goes by in the tables of its file. */
const keyOf = (sym) => sym.key || sym.name;

/** What `mod tests { }` defines is not known to the rest of a file in Rust, unless that says `use tests::...`. */
const isInSight = (f, name, id) => {
  const inner = f.spaces.filter((s) => s.top.get(name) === id).map((s) => s.name);
  if (!inner.length) return true;
  const said = [f.bind.get(name), ...f.star].map((b) => b?.spec?.split('::').pop());
  return inner.some((s) => said.includes(s));
};
const isHeader = (f) => /\.(h|hh|hpp|hxx|inl)$/i.test(f.path);
const isType = (sym) => sym.kind === 'type' || sym.kind === 'class';

export class World {
  constructor(table, files) {
    this.table = table;
    this.files = files;
    this.stem = new Map();
    this.memo = new Map();
    this.memoC = new Map();
    this.memoOwn = new Map();
    this.memoNear = new Map();
    this.memoExported = new Map();
    this.namespaces = new Set();
  }

  link() {
    const { table } = this;
    for (const f of this.files) {
      const parts = f.path.replace(/\.[^./]+$/, '').split('/');
      const key = parts[parts.length - 1];
      if (!this.stem.has(key)) this.stem.set(key, []);
      this.stem.get(key).push(f);
    }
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
    this.names = new Map(); // family -> name -> [sym]
    this.memberNames = new Map();
    const add = (m, fam, name, id) => {
      const k = `${fam} ${name}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(id);
    };
    for (const f of this.files) {
      const fam = FAMILY[f.lang];
      for (const [name, id] of f.top) add(this.names, fam, name, id);
      for (const [name, id] of f.types) if (f.top.get(name) !== id) add(this.names, fam, name, id);
      for (const m of f.members.values()) for (const [name, id] of m) add(this.memberNames, fam, name, id);
    }
    this.announced = new Map(); // "Type.method" -> what declarations say about numbers of arguments
    for (const f of this.files) {
      for (const [key, list] of f.overloads) {
        const said = list.filter((o) => table.syms[o.id].kind === 'proto');
        if (said.length) this.announced.set(key, [...(this.announced.get(key) || []), ...said]);
      }
    }
    this.friends = new Map(); // name -> functions that classes define as their friends
    for (const f of this.files) for (const x of f.friends) this.friends.set(x.name, [...(this.friends.get(x.name) || []), x]);
    for (const f of this.files) this.imports(f);
    for (const f of this.files)
      table.guard(f, () => {
        for (const w of f.wants) table.ref(f, w.node, this.settle(f, w), w.from);
      });
    for (const f of this.files) this.family(f);
  }

  /** The symbol of a type written as Name, mod.Name or ns::Name. */
  typeNamed(f, written, isCalled = false) {
    const at = /^(.*?)(?:\.|::)(\w+)$/.exec(written);
    if (at) return this.resolve(f, { name: at[2], q: { ns: at[1] } });
    return FAMILY[f.lang] === 'c' ? this.bareC(f, written, !isCalled) : this.bare(f, FAMILY[f.lang], written);
  }

  isClass(id) {
    return found(id) && /^(class|interface|type)$/.test(this.table.syms[id].kind);
  }

  /** What `new T(...)`, or super(...) in Java, runs. */
  constructorOf(f, type) {
    const at = this.typeOf(f, type);
    const id = at && this.typeNamed(at.f, at.type);
    if (!this.isClass(id)) return null;
    const s = this.table.syms[id];
    return s.file.members.get(keyOf(s))?.get(`${s.name}()`) ?? null;
  }

  /** Classes and what they extend or implement, with the methods that override one another. */
  family(f) {
    const { table } = this;
    const isClass = (id) => this.isClass(id);
    const membersOf = (id) => table.syms[id].file.members.get(keyOf(table.syms[id])) || new Map();
    for (const [name, bases] of f.bases) {
      const sub = this.bare(f, FAMILY[f.lang], name);
      if (!isClass(sub)) continue;
      for (const b of new Set(bases)) {
        const base = b ? this.typeNamed(f, b) : null;
        if (!isClass(base) || base === sub) continue;
        table.kin.push([sub, base]);
        const theirs = membersOf(base);
        for (const [m, id] of membersOf(sub)) if (theirs.has(m)) table.kin.push([id, theirs.get(m)]);
      }
    }
  }

  // Import specifier -> file. Also records file-to-file links and external packages.
  imports(f) {
    const fam = FAMILY[f.lang];
    const seen = new Map();
    const locate = (im) => {
      if (seen.has(im.spec)) return seen.get(im.spec);
      const t = this.locate(f, fam, im.spec);
      seen.set(im.spec, t);
      if (t && t !== f && im.node) this.table.ref(f, im.node, ~t.id, -1);
      if (!t && !/^[./]/.test(im.spec)) {
        const e = externalName(fam, im.spec);
        if (e) this.table.external(f, e);
      }
      return t;
    };
    for (const im of f.bind.values()) {
      im.file = locate(im);
      // Python: `from pkg import mod` may name a module rather than something inside pkg.
      if (im.sub && !(im.file && (im.file.top.has(im.name) || im.file.bind.has(im.name)))) {
        const m = this.locate(f, fam, im.sub);
        if (m) {
          im.file = m;
          im.name = null;
        }
      }
    }
    for (const im of f.star) im.file = locate(im);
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

  locate(f, fam, spec) {
    const P = this.table.byPath,
      join = (...a) => path.posix.normalize(path.posix.join(...a)).replace(/^\.\/?/, '');
    if (fam === 'c') {
      const rel = P.get(join(f.dir, spec));
      if (rel) return rel;
      const base = spec.split('/').pop();
      const c = (this.stem.get(base.replace(/\.[^.]+$/, '')) || []).filter((x) =>
        `/${x.path}`.endsWith(`/${spec.replace(/^(\.\.?\/)+/, '')}`),
      );
      return nearest(f, c);
    }
    if (fam === 'js') {
      const tryAll = (b) => {
        for (const e of [
          '',
          '.ts',
          '.tsx',
          '.js',
          '.jsx',
          '.mjs',
          '.cjs',
          '.d.ts',
          '/index.ts',
          '/index.tsx',
          '/index.js',
          '/index.mjs',
        ]) {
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
      if (spec[0] === '#') return this.privateImport(spec, (dir, to) => tryAll(join(dir, to)));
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
        const w = alias[1].replace(/\.[jt]sx?$/, '');
        return this.bySuffix(f, w, fam) || this.bySuffix(f, `${w}/index`, fam);
      }
      return null;
    }
    if (fam === 'py') {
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
        ? this.bySuffix(f, rest, fam) || this.bySuffix(f, `${rest}/__init__`, fam)
        : at(`src/${rest}`) || null;
    }
    if (fam === 'java') {
      const parts = spec.split('.');
      // a.b.Outer.Inner and static a.b.Outer.Inner.name live in Outer.java
      for (let n = parts.length; n > 0; n--) {
        if (!/^[A-Z]/.test(parts[n - 1])) continue;
        const x = this.bySuffix(f, parts.slice(0, n).join('/'), fam);
        if (x) return x;
      }
      return null;
    }
    if (fam === 'sh') {
      const s = spec.replace(/^["']|["']$/g, '').replace(/^\$\{?\w+\}?\//, '');
      return P.get(join(f.dir, s)) || this.bySuffix(f, s.replace(/\.[^./]+$/, ''), fam);
    }
    if (fam === 'rs') {
      let seg = spec.split('::');
      const crate = crateRoot(f, P),
        stem = f.path.split('/').pop().replace(/\.rs$/, '');
      const own = /^(mod|lib|main)$/.test(stem) ? f.dir : `${f.dir}/${stem}`;
      let base;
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
        const lib = this.crates().get(seg[0]);
        if (lib === undefined) return null;
        base = lib;
        seg = seg.slice(1);
      }
      for (let n = seg.length; n >= 0; n--) {
        if (/^(std|core|alloc)$/.test(seg[n])) return null; // crate::lib::std, a common trick to go without it
        const b = join(base || '.', ...seg.slice(0, n));
        const x =
          (n && (P.get(`${b}.rs`) || P.get(`${b}/mod.rs`))) ||
          (!n && (P.get(join(b, 'lib.rs')) || P.get(join(b, 'main.rs')) || P.get(join(b, 'mod.rs')) || P.get(`${b}.rs`)));
        if (x) return x;
      }
      return null;
    }
    return null;
  }
  crates() {
    if (this._crates) return this._crates;
    this._crates = new Map();
    for (const f of this.table.manifests) {
      if (!f.path.endsWith('Cargo.toml')) continue;
      const m = /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/.exec(f.src);
      if (m) this._crates.set(m[1].replace(/-/g, '_'), f.dir ? `${f.dir}/src` : 'src');
    }
    return this._crates;
  }

  /** A name exported by a file, following re-exports. */
  exported(file, name) {
    const key = `${file?.id} ${name}`;
    if (this.memoExported.has(key)) return this.memoExported.get(key);
    const seen = new Set();
    const id = this.exported1(file, name, seen);
    if (id !== null) this.memoExported.set(key, id);
    else for (const k of seen) this.memoExported.set(k, null); // none of the files on the way has it
    return id;
  }
  exported1(file, name, seen) {
    const key = `${file?.id} ${name}`;
    if (!file?.top || seen.has(key)) return null; // files may well re-export each other in circles
    seen.add(key);
    const own = file.top.get(name);
    if (own !== undefined) return own;
    const b = file.bind.get(name);
    if (b?.file && b.file !== file) return b.name ? this.exported1(b.file, b.name, seen) : ~b.file.id;
    for (const s of file.star) {
      if (!s.file || s.file === file || s.reexport === false) continue;
      const r = this.exported1(s.file, name, seen);
      if (r !== null) return r;
    }
    // x.js with its types next to it in x.d.ts
    const typed = /\.[mc]?js$/.test(file.path) && this.table.byPath.get(file.path.replace(/\.([mc]?)js$/, '.d.$1ts'));
    return typed ? this.exported1(typed, name, seen) : null;
  }

  /** util::parse, where util is a name for crate::util. */
  wholePath(f, written) {
    const at = written.indexOf('::');
    const b = f.bind.get(written.slice(0, at));
    if (!b) return written;
    return (b.name && b.name !== b.spec ? `${b.spec}::${b.name}` : b.spec) + written.slice(at);
  }

  settle(f, want) {
    const id = this.resolve(f, want);
    if (!found(id)) return id;
    if (want.q?.isLabel && this.table.syms[id].file.objects.has(id)) return null;
    if (f.lang === 'rust') return this.inImpl(f, want, id);
    if (want.args === undefined) {
      // Java's R::of may mean any of several.
      const { file, recv, name } = this.table.syms[id];
      return want.name.endsWith('()') && file.overloads.get(`${recv}.${name}`)?.length > 1 ? null : id;
    }
    return this.fitting(want, id, new Set());
  }
  /** impl Slim<1> and impl Slim<2> may have a method of the same name each. Which one is meant? */
  inImpl(f, want, id) {
    const { file, recv, name } = this.table.syms[id];
    const all = recv ? file.impls.get(`${recv}.${name}`) : null;
    if (!all || all.every((i) => i.type === all[0].type)) return id;
    const here = file === f && all.find((i) => i.s <= want.node.s && want.node.s < i.e);
    return here ? here.id : null;
  }
  /** Of several overloads, the one that takes this many arguments; if that is not clear, none. */
  fitting(want, id, seen) {
    const { syms } = this.table;
    const s = syms[id];
    const key = `${s.recv || ''}.${s.name}`;
    const all = s.file.overloads.get(key);
    if (!all) return id;
    if (seen.has(id)) return null;
    seen.add(id);
    const live = all.filter((o) => syms[o.id].live !== 0);
    // Defaults stand in the declaration, which C++ keeps apart from the body.
    const said = this.announced.get(key) || [];
    const least = (o) => Math.min(o.least, ...said.filter((d) => d.most === o.most).map((d) => d.least));
    const fit = (live.length ? live : all).filter((o) => least(o) <= want.args && want.args <= o.most);
    if (fit.length === 1) return fit[0].id;
    if (!fit.length) {
      for (const b of s.file.bases.get(s.recv) || []) {
        const r = this.memberOf(s.file, b, want.name);
        if (found(r)) return this.fitting(want, r, seen);
      }
      return null;
    }
    if (FAMILY[s.file.lang] !== 'c') return null;
    const bodies = fit.filter((o) => syms[o.id].kind !== 'proto');
    if (bodies.length === 1 && fit.length === 2) return bodies[0].id; // declared in the class, written below it
    return s.recv === s.name ? this.bareC(s.file, s.name, true) : null; // some constructor of the class
  }
  /** What the files that f includes define in a namespace, when that is one thing. */
  inNamespace(f, space, name, tag) {
    if (!space) return null;
    if (!this.spaceNames) {
      this.spaceNames = new Map(); // 'a::b name' -> symbols
      for (const g of this.files)
        for (const s of g.spaces)
          for (const [n, id] of s.top)
            this.spaceNames.set(`${s.path} ${n}`, [...(this.spaceNames.get(`${s.path} ${n}`) || []), id]);
    }
    const { syms } = this.table;
    const all = this.spaceNames.get(`${space} ${name}`);
    const near = (all || []).filter((s) => syms[s].kind !== 'proto' && this.fitsC(s, tag) && this.closure(f).has(syms[s].file));
    const best = near.length ? this.liveOnes(near) : [];
    if (best.length !== 1 || syms[best[0]].special) return null;
    // Of overloads only the last is known by the name; which one is meant is not decided here.
    const isOverload = syms[best[0]].kind === 'func' && syms[best[0]].file.overloads.get(`.${name}`)?.length > 1;
    return isOverload ? null : best[0];
  }
  /** A function that a class defines as its friend, for a call that is given one of that class. */
  friendOf(f, { name, node, given }) {
    const { syms } = this.table;
    const hits = new Set();
    for (const { id, cls, s, e } of this.friends.get(name) || []) {
      const isInside = syms[id].file === f && s <= node.s && node.s < e;
      const isOne = (type) => {
        const at = type && this.typeOf(f, type);
        return at ? this.typeNamed(at.f, at.type) === cls : isInside && type === null;
      };
      if (given.some(isOne)) hits.add(id);
    }
    return hits.size === 1 ? [...hits][0] : null;
  }
  resolve(f, { name, q, node, space, given }) {
    const friend = given && this.friends.has(name) ? this.friendOf(f, { name, node, given }) : null;
    if (friend !== null) return friend;
    if (q?.isScope) {
      // The b of a::b::c. It may well be a namespace, and a function of that name is not meant.
      const id = this.resolve(f, { name, q: { ns: q.ns }, node, space });
      return found(id) && isType(this.table.syms[id]) ? id : null;
    }
    const fam = FAMILY[f.lang];
    if (q?.top) {
      // ::Foo, whatever namespace the use stands in
      const { syms } = this.table;
      const all = (this.names.get(`c ${name}`) || []).filter((s) => !syms[s].space && this.closure(f).has(syms[s].file));
      return nearestSym(this.table, f, all);
    }
    for (const cls of (q?.tag && q.within) || []) {
      const own = this.memberOf(f, cls, name); // a type that the class itself declares
      if (found(own) && isType(this.table.syms[own])) return own;
    }
    if (!q || q.tag || (fam === 'c' && q.types && this.memberOf(f, q.types[0], name) === null)) {
      for (let s = space; s; s = s.up) {
        const id = s.top.get(name);
        if (id !== undefined && (fam !== 'c' || (this.fitsC(id, Boolean(q?.tag)) && !this.table.syms[id].special))) return id;
        const shared = fam === 'c' ? this.inNamespace(f, s.path, name, Boolean(q?.tag)) : null;
        if (shared !== null) return this.fromLibrary(shared);
      }
    }
    if (!q || q.tag) {
      if (fam === 'c') return this.bareC(f, name, Boolean(q), node?.s);
      const id = this.bare(f, fam, name);
      // A macro of Rust counts from its definition on. Tests may well define an assert_eq! of their own.
      const isLater = fam === 'rs' && STD_MACRO.test(name) && found(id) && this.table.syms[id].file === f;
      return isLater && f.ix.at[this.table.syms[id].line] > node.s ? null : id;
    }
    if (fam === 'rs' && q.ns?.includes('::')) q = { ns: this.wholePath(f, q.ns) };
    if (q.ns !== undefined) {
      const b = f.bind.get(q.ns);
      if (b) {
        if (!b.file) return null;
        if (!b.name) return this.exported(b.file, name) ?? this.submodule(f, fam, b, name);
        // import u from './utils', where utils says: export default { name }
        const part = b.name === 'default' && b.file.parts?.get(name);
        if (part) return this.exported(b.file, part);
        const via = this.exported(b.file, b.name);
        if (via !== null && via < 0) return this.exported(this.table.files[~via], name);
        return this.memberOf(b.file, b.name, name) ?? this.memberOf(f, { var: q.ns }, name);
      }
      if (fam === 'rs') {
        if (/^(std|core|alloc)(::|$)/.test(q.ns)) return null;
        const inner = f.spaces.find((s) => s.name === q.ns)?.top.get(name);
        if (inner !== undefined) return inner;
        if (/::[A-Z]\w*$/.test(q.ns)) {
          const id = this.typeNamed(f, q.ns);
          if (found(id)) return this.memberOf(this.table.syms[id].file, this.table.syms[id].name, name);
        }
        const t = this.locate(f, fam, q.ns);
        const r = t && this.exported(t, name);
        if (r !== null && r !== undefined) return r;
      }
      if (fam === 'js' || fam === 'py') {
        // The class itself, else a variable: of a type that is known, or else of any.
        const own = f.top.get(q.ns);
        const r = this.memberOf(f, q.ns, name) ?? this.memberOf(f, { var: q.ns }, name);
        if (r !== null || (fam === 'js' && !q.called)) return r;
        const declared = own !== undefined && f.fieldTypes.has(`.${q.ns}`);
        const isClass = own !== undefined && /^(class|interface|type)$/.test(this.table.syms[own].kind);
        return declared || isClass || GLOBAL.has(q.ns) || q.ns.includes('.') ? null : this.onlyOwner(fam, name);
      }
      const last = q.ns.split(/::|\./).pop();
      if (fam === 'c' && /^(::)?std(::|$)/.test(q.ns)) return null;
      if (fam === 'c') {
        const parts = this.unaliased(f, q.ns).split('::').filter(Boolean);
        if (parts[0] === 'std') return null;
        const inside = this.alongPath(f, parts, name, space);
        if (inside !== null) return inside;
        const ahead = this.inSpaces(f, parts, name, space);
        if (ahead === UNCLEAR) return null;
        if (ahead !== null && this.table.syms[ahead].kind !== 'proto') return this.fromLibrary(ahead);
        if (ahead !== null) {
          // Only announced so far: the body may be further on.
          // void os::now() { } looks like a method of a class called os.
          const bodies = (this.memberNames.get(`c ${name}`) || []).filter((s) => {
            const { recv, kind } = this.table.syms[s];
            return recv === last && kind !== 'proto';
          });
          const { syms } = this.table;
          const isBody = (s) => syms[s].kind !== 'proto' && syms[s].space === syms[ahead].space && !syms[s].file.priv.has(name);
          const same = (this.names.get(`c ${name}`) || []).filter(isBody);
          return nearestSym(this.table, f, bodies) ?? nearestSym(this.table, f, same) ?? ahead;
        }
      }
      if (fam === 'rs' && q.ns.includes('::') && !q.ns.startsWith('Self')) {
        const id = this.typeNamed(f, q.ns);
        return !found(id) ? null : this.memberOf(this.table.syms[id].file, this.table.syms[id].name, name);
      }
      const r = this.memberOf(f, last, name);
      if (r !== null) return r;
      // A path into this crate that leads through something not understood: a name of its own is enough.
      if (fam === 'rs')
        return /^(crate|self|super)(::|$)/.test(q.ns) && !IN_STD.test(q.ns) ? this.bare(f, fam, name, true) : null;
      return fam === 'c' && this.namespaces.has(last) ? this.bare(f, fam, name, true) : null;
    }
    if (q.baseOf) {
      const own = this.resolve(f, { name: q.baseOf, q: { tag: true }, node, space });
      if (name === q.baseOf || !found(own)) return own;
      const s = this.table.syms[own];
      const base = s.file.bases.get(q.baseOf)?.find((b) => b.split('::').pop() === name);
      if (!base) return null;
      return base === name ? this.resolve(f, { name, q: { tag: true }, node, space }) : this.typeNamed(s.file, base);
    }
    if (q.made) return this.constructorOf(f, q.made);
    if (q.types) {
      for (const t of q.types) {
        const r = this.memberOf(f, t, name);
        if (r !== null && (!q.isClass || this.isClass(r))) return r;
      }
      if (fam === 'c') return this.declared(f, q.types[0], name, 'fieldTypes') ? null : this.bareC(f, name, false, node?.s);
      return q.isClass || f.bind.has(name.replace('()', '')) || /^[A-Z][^()]*$/.test(name) ? this.bare(f, fam, name) : null;
    }
    // A known type that has no such member: a plain field, or somebody else's class. No arrow.
    if (q.type) return this.memberOf(f, q.type, name);
    return this.onlyOwner(fam, name);
  }
  /** fs::path with `namespace fs = std::filesystem` in this file or one that it includes. */
  unaliased(f, written) {
    const at = /^(\w+)(.*)$/s.exec(written);
    if (!at || !this.files.some((g) => g.spaceAlias?.has(at[1]))) return written;
    for (const g of this.closure(f)) if (g.spaceAlias.has(at[1])) return g.spaceAlias.get(at[1]) + at[2];
    return written;
  }
  /**
   * What a::b::name means, where a and b are namespaces: `parts` are a and b. There may be several
   * that end in the same words: the one that shares most with where the use stands counts.
   */
  inSpaces(f, parts, name, space) {
    const isKnown = parts.every((p) => this.namespaces.has(p));
    const here = space?.path ? space.path.split('::') : [];
    const all = [];
    for (const g of this.closure(f)) {
      for (const s of g.spaces || []) {
        const id = s.name === parts.at(-1) ? s.top.get(name) : undefined;
        if (id === undefined) continue;
        const words = s.path.split('::');
        if (isKnown && !isAlong(parts, words)) continue;
        let same = 0;
        while (same < here.length && here[same] === words[same]) same++;
        all.push({ id, path: s.path, rank: same * 100 - words.length });
      }
    }
    if (!all.length) return null;
    const most = Math.max(...all.map((c) => c.rank));
    const best = all.filter((c) => c.rank === most);
    if (best.some((c) => c.path !== best[0].path)) return UNCLEAR;
    return (best.find((c) => this.table.syms[c.id].kind !== 'proto') || best[0]).id;
  }
  /** json::lexer::token_type in C++: a name in a class that is in a class, or null. */
  alongPath(f, parts, name, space) {
    if (parts.length < 2) return null;
    let first = 0;
    while (first < parts.length && this.namespaces.has(parts[first])) first++;
    let id = null;
    // A word may be a namespace here and a class there, so try the longest path of namespaces first.
    for (let n = Math.min(first, parts.length - 1); n > 0 && !this.isClass(id); n--)
      id = this.inSpaces(f, parts.slice(0, n), parts[n], space);
    if (id === UNCLEAR) return null;
    if (this.isClass(id)) first = parts.findIndex((p, i) => i > 0 && p === this.table.syms[id].name);
    else id = first ? null : this.bareC(f, parts[0], true);
    let at = this.classAt(id);
    for (const p of parts.slice(first + 1)) at &&= this.classAt(this.memberOf(at.f, at.type, p));
    return at && this.memberOf(at.f, at.type, name);
  }
  /**
   * The receiver's type is unknown. Where types are never written down, a member that a single
   * class of the repository declares is still a good guess, unless the name is an everyday one.
   */
  onlyOwner(fam, name) {
    if (!BUILTIN[fam] || name.length < 4 || COMMON.has(name) || BUILTIN[fam].has(name)) return null;
    if (this.files.some((g) => FAMILY[g.lang] === fam && g.fields.has(name))) return null;
    const c = this.memberNames.get(`${fam} ${name}`);
    return c?.length === 1 ? c[0] : null;
  }
  /** C++ declares a method in its class and may define it elsewhere: the definition is what one looks for. */
  bodyOf(f, id) {
    const { syms } = this.table;
    const { recv, name, file } = syms[id];
    const all = this.memberNames.get(`c ${name}`) || [];
    // The body reads the declaration. A class of the same name in another namespace has another header.
    const c = all.filter((s) => syms[s].recv === recv && syms[s].kind !== 'proto' && this.closure(syms[s].file).has(file));
    const isTold = c.every((s) => syms[s].file === syms[c[0]]?.file);
    return c.length ? nearestSym(this.table, f, c, !isTold) : null;
  }
  /**
   * What type an expression has. Types are written as the walkers find them:
   *   'Name' or 'mod.Name'   a type by name, as seen from file f
   *   { in: type, field }    a field of a type
   *   { call: 'fn' | type }  what a function, or the method { in, field }, returns
   *   { var: 'name' }        a variable or constant of the file, or an imported one
   *   { promise: type } and { await: type }
   *   { near: 'Name', of: classes }  a class as seen from inside others, which may inherit it
   * @returns {{ f: object, type: string } | null} a name and the file in which it means something
   */
  typeOf(f, type, depth = 0) {
    if (!type || depth > 8) return null;
    if (typeof type === 'string') return { f, type };
    const step = this.stepType(f, type, depth + 1);
    return step && this.typeOf(step.f, step.type, depth + 1);
  }
  /** A class by its symbol, in the form of typeOf. */
  classAt(id) {
    return this.isClass(id) ? { f: this.table.syms[id].file, type: keyOf(this.table.syms[id]) } : null;
  }
  stepType(f, type, depth) {
    if (type.in !== undefined) {
      const known = this.declared(f, type.in, type.field, 'fieldTypes', depth);
      return known || (FAMILY[f.lang] === 'java' ? this.classAt(this.memberOf(f, type.in, type.field, depth)) : null);
    }
    if (type.near !== undefined) {
      const key = `${f.id} ${type.of[0]} ${type.near}`;
      if (!this.memoNear.has(key)) {
        this.memoNear.set(key, null); // while looking: classes may well extend each other in circles
        const hit = type.of.map((c) => this.classAt(this.memberOf(f, c, type.near, depth))).find(Boolean);
        this.memoNear.set(key, hit || { f, type: type.near });
      }
      return this.memoNear.get(key);
    }
    if (type.var !== undefined) {
      const id = this.typeNamed(f, type.var);
      if (!found(id)) return null;
      const s = this.table.syms[id];
      if (s.kind === 'class') return { f: s.file, type: s.name }; // its static side goes by the same name
      const t = s.file.fieldTypes.get(`.${keyOf(s)}`);
      return t ? { f: s.file, type: t } : null;
    }
    if (type.call !== undefined) {
      if (typeof type.call !== 'string') {
        const { in: owner, field: name } = type.call;
        const made = this.declared(f, owner, name, 'returns', depth);
        if (made?.type.self) return { f, type: owner };
        if (made?.type.promise?.self) return { f, type: { promise: owner } };
        return made || (type.or ? { f, type: type.or } : null); // clone() and the like, unless it has its own
      }
      const id = this.typeNamed(f, type.call, true);
      if (!found(id)) return null;
      const s = this.table.syms[id];
      if (s.kind === 'class' || (s.kind === 'type' && FAMILY[f.lang] === 'c')) return { f: s.file, type: s.name };
      const t = s.file.returns.get(`.${s.name}`);
      if (t) return { f: s.file, type: t };
      const same = s.file.fieldTypes.get(`.${s.name}`); // const make = Maker.create
      return same?.in ? { f: s.file, type: { call: same } } : null;
    }
    if (type.await !== undefined) {
      let at = { f, type: type.await };
      for (let i = depth; i < 8 && at && typeof at.type !== 'string' && !at.type.promise; i++)
        at = this.stepType(at.f, at.type, i);
      return at?.type.promise ? { f: at.f, type: at.type.promise } : at;
    }
    return null;
  }
  /** What a class, or one it builds on, declares about a member: `table` is fieldTypes or returns. */
  declared(f, owner, name, table, depth = 0, seen = new Set()) {
    const at = depth < 8 ? this.typeOf(f, owner, depth) : null;
    const id = at && this.typeNamed(at.f, at.type);
    if (!found(id) || seen.has(id)) return null; // broken code may extend itself
    const s = this.table.syms[id];
    const own = s.file[table].get(`${keyOf(s)}.${name}`);
    if (own) return { f: s.file, type: own };
    seen.add(id);
    for (const b of above(s.file, keyOf(s))) {
      const r = this.declared(s.file, b, name, table, depth + 1, seen);
      if (r) return r;
    }
    return null;
  }
  submodule(f, fam, b, name) {
    if (fam !== 'py') return null;
    const t = this.locate(f, fam, `${b.spec}.${name}`);
    return t ? ~t.id : null;
  }
  /** Does the class of member `a` build on the class of member `b`, as far as the first that has it? */
  overrides(a, b, name) {
    const { file, recv } = this.table.syms[a];
    return Boolean(recv) && above(file, recv).some((c) => this.memberOf(file, c, name) === b);
  }
  memberOf(f, type, name, depth = 0, seen = new Set()) {
    if (depth > 6 || !type) return null;
    if (typeof type !== 'string') {
      const at = this.typeOf(f, type);
      return at && this.memberOf(at.f, at.type, name, depth + 1, seen);
    }
    const id = this.typeNamed(f, type);
    let file = f;
    if (id !== null && id < 0) return this.exported(this.table.files[~id], name);
    if (id !== null) {
      file = this.table.syms[id].file;
      type = keyOf(this.table.syms[id]);
    }
    const key = `${file.id} ${type}`;
    if (seen.has(key)) return null;
    seen.add(key);
    if (file.unclear?.has(`${type}.${name}`)) return null;
    const own = file.members?.get(type)?.get(name);
    if (own !== undefined && this.table.syms[own].kind === 'proto') return this.bodyOf(f, own) ?? own;
    if (own !== undefined) return own;
    if (FAMILY[file.lang] === 'c') {
      // struct Store::Writer { } stands outside the class, often in another file.
      const outside = (this.memberNames.get(`c ${name}`) || []).filter((s) => {
        const sym = this.table.syms[s];
        return sym.recv === type && isType(sym);
      });
      if (outside.length) return nearestSym(this.table, f, outside);
    }
    if (file.ownFields?.has(`${type}.${name}`)) return null; // a field here, whatever a base type has
    if (id === null && !file.members?.has(type)) return null;
    const hits = new Set();
    for (const b of above(file, type)) {
      const r = this.memberOf(file, b, name, depth + 1, seen);
      if (r === null) continue;
      hits.add(r);
      if (file.lang !== 'java') break; // elsewhere the first base that has it counts
    }
    // Java: of two interfaces that declare it, the one that builds on the other.
    const [first, ...others] = hits;
    if (first !== undefined) return others.find((r) => this.overrides(r, first, name)) ?? first;
    // C++ and Rust define members away from the type.
    if (FAMILY[f.lang] === 'c' || FAMILY[f.lang] === 'rs') {
      const c = (this.memberNames.get(`${FAMILY[f.lang]} ${name}`) || []).filter(
        (s) =>
          this.table.syms[s].recv === type &&
          (FAMILY[f.lang] !== 'rs' || id === null || this.typeNamed(this.table.syms[s].file, type) === id),
      );
      if (c.some((s) => this.table.syms[s].file.unclear.has(`${type}.${name}`))) return null;
      if (c.length) return nearestSym(this.table, f, c);
    }
    return null;
  }

  bare(f, fam, name, loose = false) {
    const key = `${f.id} ${name} ${loose}`;
    if (this.memo.has(key)) return this.memo.get(key);
    this.memo.set(key, null);
    const r = this.bare1(f, fam, name, loose);
    this.memo.set(key, r);
    return r;
  }
  bare1(f, fam, name, loose) {
    const { table } = this;
    const called = fam === 'java' && name.endsWith('()');
    if (called) name = name.slice(0, -2);
    const own = f.top.get(name);
    if (own !== undefined && table.syms[own].kind !== 'proto' && (fam !== 'rs' || isInSight(f, name, own))) return own;
    const b = f.bind.get(name);
    if (b?.file && b.name && fam === 'java') {
      // import a.B, or import static a.B.name
      const owner = b.spec.split('.').at(-2);
      return this.memberOf(b.file, owner, called ? `${b.name}()` : b.name) ?? this.exported(b.file, b.name);
    }
    if (b) return !b.file ? null : b.name ? this.exported(b.file, b.name) : ~b.file.id;
    if (fam === 'c') return this.bareC(f, name, false);
    if (fam === 'sh') {
      // Only what a script sources, directly or not, can be called from it.
      const near = (this.names.get(`sh ${name}`) || []).filter((s) => this.closure(f).has(table.syms[s].file));
      return nearestSym(table, f, near);
    }
    for (const s of f.star) {
      if (s.reexport === false) continue; // import './x.js' gives no names
      const r = s.file ? this.exported(s.file, name) : null;
      if (r !== null) return r;
    }
    if (fam === 'java') {
      // The same package first, then the packages imported whole. Nested classes need their outer one.
      const all = (this.names.get(`java ${name}`) || []).filter((s) => table.syms[s].parent < 0);
      const dirs = f.star.filter((s) => s.all).map((s) => `/${s.spec.replaceAll('.', '/')}`);
      for (const fits of [(g) => g.dir === f.dir, (g) => dirs.some((d) => `/${g.dir}`.endsWith(d))]) {
        const c = all.filter((s) => fits(table.syms[s].file));
        if (c.length) return c.length === 1 ? c[0] : null;
      }
      return null;
    }
    if (fam === 'rs' && (loose || (/!$/.test(name) && !STD_MACRO.test(name)))) {
      const c = this.names.get(`rs ${name}`) || [];
      return c.length === 1 ? c[0] : nearestSym(table, f, c, true);
    }
    return null;
  }
  /** A bare name in C or C++; `tag` when the grammar says that it names a type. */
  bareC(f, name, tag, at = Infinity) {
    const from = f.used.get(name); // using a::Foo;
    if (from) {
      f.used.delete(name); // while looking: that may ask for the bare name again
      const id = this.resolve(f, { name, q: { ns: from } });
      f.used.set(name, from);
      if (found(id) && this.fitsC(id, tag)) return id;
    }
    const own = this.earlier(f, name, tag, at);
    if (own !== null) return this.fromLibrary(own);
    const key = `${f.id} ${name} ${tag}`;
    if (!this.memoC.has(key)) this.memoC.set(key, this.bareC1(f, name, tag));
    return this.fromLibrary(this.memoC.get(key));
  }
  /** `using std::enable_if_t` where the library has it, and else a definition of one's own: that is not compiled. */
  fromLibrary(id) {
    const s = found(id) ? this.table.syms[id] : null;
    return s?.live < 2 && s.file.library.has(s.name) ? null : id;
  }
  outer(c) {
    const { syms } = this.table;
    return c.some((s) => !syms[s].nested) ? c.filter((s) => !syms[s].nested) : c;
  }
  fitsC(s, tag) {
    const { kind } = this.table.syms[s];
    return !tag || /^(type|class|macro|proto)$/.test(kind);
  }
  /** Of several definitions, those that the build shown here compiles and that parsed well. */
  liveOnes(list) {
    const { syms } = this.table;
    const level = (s) => syms[s].live ?? 2;
    const best = Math.max(...list.map(level));
    list = list.filter((s) => level(s) === best);
    const prefer = (isGood) => {
      if (list.some(isGood)) list = list.filter(isGood);
    };
    prefer((s) => !syms[s].lost);
    prefer((s) => !syms[s].special); // the template itself, not `template <> struct hash<Foo>`
    prefer((s) => !syms[s].ahead);
    // `struct git_oid;` or its typedef in one header, the struct itself in another
    if (list.every((s) => isType(syms[s]))) prefer((s) => syms[s].l1 > syms[s].l0);
    return list;
  }
  /** A definition in the same file. The preprocessor reads downwards: the last one above the use counts. */
  earlier(f, name, tag, at) {
    const { syms } = this.table;
    const key = `${f.id} ${name} ${tag}`;
    let list = this.memoOwn.get(key);
    if (!list) {
      list = (f.defs.get(name) || []).filter((s) => this.fitsC(s, tag));
      if (!tag && list.some((s) => !isType(syms[s]))) list = list.filter((s) => !isType(syms[s]));
      list = this.liveOnes(list).sort((a, b) => syms[a].line - syms[b].line || syms[a].col - syms[b].col);
      this.memoOwn.set(key, list);
    }
    if (!list.length) return null;
    if (list.every((s) => syms[s].special)) {
      const general = this.bareC1(f, name, tag, f);
      if (general !== null) return general;
    }
    let count = 0; // how many of them stand above the use
    for (let end = list.length; count < end;) {
      const middle = (count + end) >> 1;
      const s = syms[list[middle]];
      if (f.ix.at[s.line] + s.col <= at) count = middle + 1;
      else end = middle;
    }
    if (count) return list[count - 1];
    // Functions may be called above their body. A macro or a type cannot: a header has it too.
    const id = list[0];
    const isWord = syms[id].kind === 'macro' || isType(syms[id]) || syms[id].live === 0;
    const other = isWord ? this.bareC1(f, name, tag, f) : null;
    return other !== null && syms[other].kind === syms[id].kind ? other : id;
  }
  bareC1(f, name, tag, except = null) {
    const { syms } = this.table;
    const reach = this.closure(f);

    const visible = (s) => {
      const g = syms[s].file;
      if (f.included.has(g)) return isHeader(g) || !g.priv.has(name); // static in a header: a copy for everyone
      if (reach.has(g)) return !g.priv.has(name) && /^(func|method|var|proto)$/.test(syms[s].kind);
      if (isHeader(g) && f.lang === 'cpp') return false; // what an unknown header defines cannot be linked with
      return !g.priv.has(name) && /^(func|var)$/.test(syms[s].kind) && (g.cls !== TEST || f.cls === TEST);
    };
    const all = (this.names.get(`c ${name}`) || []).filter((s) => syms[s].file !== except && this.fitsC(s, tag) && visible(s));
    // Nothing that this file includes declares it: strlen, errno and the like. But some headers
    // count on being included after others.
    if (!all.some((s) => reach.has(syms[s].file))) return this.throughIncluder(f, name, tag);
    let c = all.filter((s) => syms[s].kind !== 'proto');
    if (c.some((s) => syms[s].live !== 0)) c = c.filter((s) => syms[s].live !== 0);
    // What this file reads itself comes before what it may be linked with.
    if (c.some((s) => f.included.has(syms[s].file))) c = c.filter((s) => f.included.has(syms[s].file));
    // Words are replaced before anything is called: a macro comes before a function of its name.
    const macros = c.filter((s) => syms[s].kind === 'macro' && reach.has(syms[s].file) && isHeader(syms[s].file));
    if (macros.length) c = macros;
    else if (!tag && c.some((s) => !isType(syms[s]))) c = c.filter((s) => !isType(syms[s]));
    c = this.outer(this.liveOnes(c));
    if (!c.length) return nearestSym(this.table, f, this.liveOnes(all));
    if (c.length === 1) return c[0];
    const near = c.filter((s) => reach.has(syms[s].file));
    // Overloads in several files: which one depends on types.
    if (f.lang === 'cpp' && near.length > 1 && near.every((s) => syms[s].kind === 'func')) return null;
    // Of several namespaces: guess only when one of them is nearer.
    const isTie = f.lang === 'cpp' && near.some((s) => syms[s].space !== syms[near[0]].space);
    return near.length ? nearestSym(this.table, f, near, isTie) : nearestSym(this.table, f, c, true);
  }
  throughIncluder(f, name, tag) {
    if (!this.includers) {
      this.includers = new Map();
      for (const g of this.files)
        for (const s of g.star) if (s.file) this.includers.set(s.file, [...(this.includers.get(s.file) || []), g]);
    }
    const hits = new Set();

    for (const g of this.includers.get(f) || []) {
      for (const s of this.names.get(`c ${name}`) || []) {
        const sym = this.table.syms[s];
        if (
          sym.kind !== 'proto' &&
          (f.lang === 'c' || isHeader(sym.file)) &&
          this.fitsC(s, tag) &&
          this.closure(g).has(sym.file) &&
          sym.live !== 0
        )
          hits.add(s);
      }
    }
    return hits.size === 1 ? [...hits][0] : null;
  }
  closure(f) {
    if (f.closure) return f.closure;
    const seen = (f.closure = new Set([f])),
      stack = [f];
    while (stack.length)
      for (const s of stack.pop().star || [])
        if (s.file && s.live !== 0 && !seen.has(s.file)) {
          seen.add(s.file);
          stack.push(s.file);
        }
    f.included = new Set(seen);
    // foo.h is implemented by foo.c next to it
    for (const h of [...seen])
      for (const x of this.stem.get(
        h.path
          .split('/')
          .pop()
          .replace(/\.[^.]+$/, ''),
      ) || [])
        if (x.dir === h.dir) seen.add(x);
    return seen;
  }
}

const UNCLEAR = undefined;
/** Do the words of a::c stand in a::b::c, in this order, up to the last? b may be inline. */
function isAlong(parts, words) {
  let from = words.length;
  for (const p of parts.toReversed()) {
    from = from ? words.lastIndexOf(p, from - 1) : -1;
    if (from === -1) return false;
  }
  return true;
}
/** Where nothing else decides, the name does: the order in which files are read must not. */
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
function nearest(f, c) {
  if (c.length < 2) return c[0] || null;
  return c
    .map((x) => [common(f.dir, x.dir) * 100 - x.path.split('/').length, x])
    .sort((a, b) => b[0] - a[0] || byPath(a[1], b[1]))[0][1];
}
/** strict: give up on a tie rather than guess. */
function nearestSym(table, f, c, strict = false) {
  if (c.length < 2) return c[0] ?? null;
  const s = c
    .map((id) => [common(f.path, table.syms[id].file.path), id])
    .sort((a, b) => b[0] - a[0] || byPath(table.syms[a[1]].file, table.syms[b[1]].file) || a[1] - b[1]);
  return strict && (s[0][0] === s[1][0] || s[0][0] === 0) ? null : s[0][1];
}
function crateRoot(f, P) {
  let d = f.dir;
  for (;;) {
    if (P.get(d ? `${d}/lib.rs` : 'lib.rs') || P.get(d ? `${d}/main.rs` : 'main.rs')) return d;
    if (!d) return f.dir;
    d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
  }
}
function externalName(fam, spec) {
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
