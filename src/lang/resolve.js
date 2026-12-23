// Settles names across files: which file an import means, what it exports, which class has a method.
// The rule throughout: a missing arrow is better than a wrong one.
import path from 'node:path';
import { CLASS } from '../scan.js';
import { BUILTIN, COMMON } from './names.js';
import { FAMILY, common } from './walk.js';

const TEST = CLASS.test;
const GLOBAL = new Set(
  'Object Array Math JSON Number String Promise Reflect Symbol Date console process window document globalThis self module exports Buffer Error Intl'.split(
    ' ',
  ),
);
const isType = (sym) => sym.kind === 'type' || sym.kind === 'class';

export class World {
  constructor(table, files) {
    this.table = table;
    this.files = files;
    this.stem = new Map();
    this.memo = new Map();
    this.memoC = new Map();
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
    for (const f of table.files) {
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
    for (const f of this.files) this.imports(f);
    for (const f of this.files) for (const w of f.wants) table.ref(f, w.node, this.settle(f, w), w.from);
    for (const f of this.files) this.family(f);
  }

  /** The symbol of a type written as Name, mod.Name or ns::Name. */
  typeNamed(f, written) {
    const at = /^(.*?)(?:\.|::)(\w+)$/.exec(written);
    return at ? this.resolve(f, { name: at[2], q: { ns: at[1] } }) : this.bare(f, FAMILY[f.lang], written);
  }

  /** Classes and what they extend or implement, with the methods that override one another. */
  family(f) {
    const { table } = this;
    const isClass = (id) => id !== null && id >= 0 && /^(class|interface|type)$/.test(table.syms[id].kind);
    const membersOf = (id) => table.syms[id].file.members.get(table.syms[id].name) || new Map();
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
      // a.b.Outer.Inner and static a.b.Outer.name live in Outer.java
      for (const n of [parts.length, parts.length - 1]) {
        if (n < 1 || !/^[A-Z]/.test(parts[n - 1])) continue;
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
    for (const f of this.table.files) {
      if (!f.path.endsWith('Cargo.toml')) continue;
      const m = /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/.exec(f.src);
      if (m) this._crates.set(m[1].replace(/-/g, '_'), f.dir ? `${f.dir}/src` : 'src');
    }
    return this._crates;
  }

  /** A name exported by a file, following re-exports. */
  exported(file, name, seen = new Set()) {
    const key = file && file.id + name;
    if (!file?.top || seen.has(key)) return null; // files may well re-export each other in circles
    seen.add(key);
    const own = file.top.get(name);
    if (own !== undefined) return own;
    const b = file.bind.get(name);
    if (b?.file && b.file !== file) return b.name ? this.exported(b.file, b.name, seen) : ~b.file.id;
    for (const s of file.star) {
      if (!s.file || s.file === file || s.reexport === false) continue;
      const r = this.exported(s.file, name, seen);
      if (r !== null) return r;
    }
    // x.js with its types next to it in x.d.ts
    const typed = /\.[mc]?js$/.test(file.path) && this.table.byPath.get(file.path.replace(/\.([mc]?)js$/, '.d.$1ts'));
    return typed ? this.exported(typed, name, seen) : null;
  }

  settle(f, want) {
    const id = this.resolve(f, want);
    if (id === null || id < 0 || want.args === undefined) return id;
    // Of several overloads, the one that takes this many arguments; if that is not clear, none.
    const s = this.table.syms[id];
    const all = s.file.overloads.get(`${s.recv || ''}.${s.name}`);
    if (!all || all.length < 2) return id;
    // Defaults stand in the declaration, which C++ keeps apart from the body.
    const said = this.announced.get(`${s.recv || ''}.${s.name}`) || [];
    const least = (o) => Math.min(o.least, ...said.filter((d) => d.most === o.most).map((d) => d.least));
    const fit = all.filter((o) => least(o) <= want.args && want.args <= o.most);
    return fit.length === 1 ? fit[0].id : null;
  }
  resolve(f, { name, q, node, space }) {
    const fam = FAMILY[f.lang];
    if (q?.tag && q.cls) {
      const own = this.memberOf(f, q.cls, name); // a type that the class itself declares
      if (own !== null && own >= 0 && isType(this.table.syms[own])) return own;
    }
    if (!q || q.tag || (fam === 'c' && q.types && this.memberOf(f, q.types[0], name) === null)) {
      for (let s = space; s; s = s.up) {
        const id = s.top.get(name);
        if (id !== undefined && (fam !== 'c' || this.fitsC(id, Boolean(q?.tag)))) return id;
      }
    }
    if (!q || q.tag) return fam === 'c' ? this.bareC(f, name, Boolean(q), node?.s) : this.bare(f, fam, name);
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
      if (fam === 'c') {
        for (const g of this.closure(f)) {
          for (const s of g.spaces || []) if (s.name === last && s.top.has(name)) return s.top.get(name);
        }
      }
      const r = this.memberOf(f, last, name);
      if (r !== null) return r;
      // A path into this crate that leads through something not understood: a name of its own is enough.
      if (fam === 'rs') return /^(crate|self|super)(::|$)/.test(q.ns) ? this.bare(f, fam, name, true) : null;
      return fam === 'c' && this.namespaces.has(last) ? this.bare(f, fam, name, true) : null;
    }
    if (q.types) {
      for (const t of q.types) {
        const r = this.memberOf(f, t, name);
        if (r !== null) return r;
      }
      if (fam === 'c') return this.declared(f, q.types[0], name, 'fieldTypes') ? null : this.bareC(f, name, false, node?.s);
      return f.bind.has(name) || /^[A-Z]/.test(name) ? this.bare(f, fam, name) : null;
    }
    // A known type that has no such member: a plain field, or somebody else's class. No arrow.
    if (q.type) return this.memberOf(f, q.type, name);
    return this.onlyOwner(fam, name);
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
    const { recv, name } = syms[id];
    const all = this.memberNames.get(`c ${name}`) || [];
    const c = all.filter((s) => syms[s].recv === recv && syms[s].kind !== 'proto');
    return c.length ? nearestSym(this.table, f, c) : null;
  }
  /**
   * What type an expression has. Types are written as the walkers find them:
   *   'Name' or 'mod.Name'   a type by name, as seen from file f
   *   { in: type, field }    a field of a type
   *   { call: 'fn' | type }  what a function, or the method { in, field }, returns
   *   { var: 'name' }        a variable or constant of the file, or an imported one
   *   { promise: type } and { await: type }
   * @returns {{ f: object, type: string } | null} a name and the file in which it means something
   */
  typeOf(f, type, depth = 0) {
    if (!type || depth > 8) return null;
    if (typeof type === 'string') return { f, type };
    const step = this.stepType(f, type, depth + 1);
    return step && this.typeOf(step.f, step.type, depth + 1);
  }
  stepType(f, type, depth) {
    if (type.in !== undefined) return this.declared(f, type.in, type.field, 'fieldTypes', depth);
    if (type.var !== undefined) {
      const id = this.typeNamed(f, type.var);
      if (id === null || id < 0) return null;
      const s = this.table.syms[id];
      if (s.kind === 'class') return { f: s.file, type: s.name }; // its static side goes by the same name
      const t = s.file.fieldTypes.get(`.${s.name}`);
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
      const id = this.typeNamed(f, type.call);
      if (id === null || id < 0) return null;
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
  declared(f, owner, name, table, depth = 0) {
    const at = depth < 8 ? this.typeOf(f, owner, depth) : null;
    const id = at && this.typeNamed(at.f, at.type);
    if (id === null || id < 0) return null;
    const s = this.table.syms[id];
    const own = s.file[table].get(`${s.name}.${name}`);
    if (own) return { f: s.file, type: own };
    for (const b of s.file.bases.get(s.name) || []) {
      const r = b === s.name ? null : this.declared(s.file, b, name, table, depth + 1);
      if (r) return r;
    }
    return null;
  }
  submodule(f, fam, b, name) {
    if (fam !== 'py') return null;
    const t = this.locate(f, fam, `${b.spec}.${name}`);
    return t ? ~t.id : null;
  }
  memberOf(f, type, name, depth = 0) {
    if (depth > 6 || !type) return null;
    if (typeof type !== 'string') {
      const at = this.typeOf(f, type);
      return at && this.memberOf(at.f, at.type, name, depth + 1);
    }
    const id = this.typeNamed(f, type);
    let file = f;
    if (id !== null && id < 0) return this.exported(this.table.files[~id], name);
    if (id !== null) {
      file = this.table.syms[id].file;
      type = this.table.syms[id].name;
    }
    const own = file.members?.get(type)?.get(name);
    if (own !== undefined && this.table.syms[own].kind === 'proto') return this.bodyOf(f, own) ?? own;
    if (own !== undefined) return own;
    if (file.ownFields?.has(`${type}.${name}`)) return null; // a field here, whatever a base type has
    if (id === null && !file.members?.has(type)) return null;
    for (const b of file.bases?.get(type) || []) {
      const r = b === type ? null : this.memberOf(file, b, name, depth + 1);
      if (r !== null) return r;
    }
    // C++ and Rust define members away from the type.
    if (FAMILY[f.lang] === 'c' || FAMILY[f.lang] === 'rs') {
      const c = (this.memberNames.get(`${FAMILY[f.lang]} ${name}`) || []).filter((s) => this.table.syms[s].recv === type);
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
    const own = f.top.get(name);
    if (own !== undefined && table.syms[own].kind !== 'proto') return own;
    const b = f.bind.get(name);
    if (b?.file && b.name && fam === 'java') {
      // import a.B, or import static a.B.name
      const outer = b.file.path.split('/').pop().replace('.java', '');
      return this.exported(b.file, b.name) ?? this.memberOf(b.file, outer, b.name);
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
    if (fam === 'rs' && (loose || /^[A-Z]|!$/.test(name))) {
      const c = this.names.get(`rs ${name}`) || [];
      return c.length === 1 ? c[0] : nearestSym(table, f, c, true);
    }
    return null;
  }
  /** A bare name in C or C++; `tag` when the grammar says that it names a type. */
  bareC(f, name, tag, at = Infinity) {
    const own = this.earlier(f, name, tag, at);
    if (own !== null) return own;
    const key = `${f.id} ${name} ${tag}`;
    if (!this.memoC.has(key)) this.memoC.set(key, this.bareC1(f, name, tag));
    return this.memoC.get(key);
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
    // `struct git_oid;` or its typedef in one header, the struct itself in another
    const whole = (s) => syms[s].l1 > syms[s].l0;
    list = list.filter((s) => level(s) === best);
    if (list.every((s) => isType(syms[s])) && list.some(whole)) list = list.filter(whole);
    if (list.some((s) => !syms[s].lost)) list = list.filter((s) => !syms[s].lost);
    return list;
  }
  /** A definition in the same file. The preprocessor reads downwards: the last one above the use counts. */
  earlier(f, name, tag, at) {
    let list = (f.defs.get(name) || []).filter((s) => this.fitsC(s, tag));
    if (!list.length) return null;
    const { syms } = this.table;
    if (!tag && list.some((s) => !isType(syms[s]))) list = list.filter((s) => !isType(syms[s]));
    list = this.liveOnes(list);
    const last = list.findLast((s) => f.ix.at[syms[s].line] + syms[s].col <= at);
    if (last !== undefined) return last;
    // Functions may be called above their body. A macro or a type cannot: a header has it too.
    const id = list[0];
    const isWord = syms[id].kind === 'macro' || isType(syms[id]) || syms[id].live === 0;
    const other = isWord ? this.bareC1(f, name, tag, f) : null;
    return other !== null && syms[other].kind === syms[id].kind ? other : id;
  }
  bareC1(f, name, tag, except = null) {
    const { syms } = this.table;
    const reach = this.closure(f);
    const isHeader = (g) => /\.(h|hh|hpp|hxx|inl)$/.test(g.path);
    const visible = (s) => {
      const g = syms[s].file;
      if (f.included.has(g)) return isHeader(g) || !g.priv.has(name); // static in a header: a copy for everyone
      if (reach.has(g)) return !g.priv.has(name) && /^(func|method|var|proto)$/.test(syms[s].kind);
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
    c = this.liveOnes(c);
    if (!c.length) return nearestSym(this.table, f, all);
    if (c.length === 1) return c[0];
    const near = c.filter((s) => reach.has(syms[s].file));
    return near.length ? nearestSym(this.table, f, near) : nearestSym(this.table, f, c, true);
  }
  throughIncluder(f, name, tag) {
    if (!this.includers) {
      this.includers = new Map();
      for (const g of this.files)
        for (const s of g.star) if (s.file) this.includers.set(s.file, [...(this.includers.get(s.file) || []), g]);
    }
    const found = new Set();
    for (const g of this.includers.get(f) || []) {
      for (const s of this.names.get(`c ${name}`) || []) {
        const sym = this.table.syms[s];
        if (sym.kind !== 'proto' && this.fitsC(s, tag) && this.closure(g).has(sym.file) && sym.live !== 0) found.add(s);
      }
    }
    return found.size === 1 ? [...found][0] : null;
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

function nearest(f, c) {
  if (c.length < 2) return c[0] || null;
  return c.map((x) => [common(f.dir, x.dir) * 100 - x.path.split('/').length, x]).sort((a, b) => b[0] - a[0])[0][1];
}
/** strict: give up on a tie rather than guess. */
function nearestSym(table, f, c, strict = false) {
  if (c.length < 2) return c[0] ?? null;
  const s = c.map((id) => [common(f.path, table.syms[id].file.path), id]).sort((a, b) => b[0] - a[0]);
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
