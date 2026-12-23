// Every language except Go. Each file is walked once with a scope chain; names that cannot be
// settled inside the file are queued as "wants" and resolved once all files have been read.
// The rule throughout: a missing arrow is better than a wrong one.
import path from 'node:path';
import { parse, field, fields, child } from '../parse.js';

const FAMILY = {
  c: 'c',
  cpp: 'c',
  python: 'py',
  javascript: 'js',
  typescript: 'js',
  tsx: 'js',
  rust: 'rs',
  java: 'java',
  bash: 'sh',
};

class Scope {
  constructor(up) {
    this.up = up;
    this.v = new Map();
  }
  get(n) {
    for (let e = this; e; e = e.up) if (e.v.has(n)) return e.v.get(n);
    return undefined;
  }
  set(n, type = null) {
    if (n) this.v.set(n, type);
  }
}

export function analyseGeneric(table) {
  const files = table.files.filter((f) => f.lang && f.lang !== 'go');
  const world = new World(table, files);
  for (const f of files) {
    const ctx = new Ctx(table, world, f);
    LANG[FAMILY[f.lang]](parse(f.lang, f.src), ctx);
  }
  world.link();
}

class Ctx {
  constructor(table, world, f) {
    Object.assign(this, { table, world, f, from: -1, cls: null, scope: new Scope(null) });
    f.top = new Map(); // name -> symbol id at file level
    f.members = new Map(); // type name -> Map(member -> symbol id)
    f.fieldTypes = new Map(); // "Type.field" -> type name
    f.bind = new Map(); // imported name -> { spec, name }  (name null = the module itself)
    f.star = []; // wildcard imports / includes
    f.priv = new Set(); // names not visible outside the file
    f.bases = new Map(); // type -> base type names
    f.wants = [];
  }
  text(n) {
    return n ? this.f.src.slice(n.s, n.e) : '';
  }
  def(name, kind, node, nameNode, owner = null) {
    const parent = owner ? (this.f.top.get(owner) ?? -1) : -1;
    const id = this.table.def(this.f, name, kind, node, nameNode, parent);
    if (owner) this.member(owner, name, id);
    else if (!this.f.top.has(name) || kind !== 'proto') this.f.top.set(name, id);
    if (owner) this.table.syms[id].recv = owner;
    return id;
  }
  member(owner, name, id) {
    if (!this.f.members.has(owner)) this.f.members.set(owner, new Map());
    const m = this.f.members.get(owner);
    if (!m.has(name)) m.set(name, id);
  }
  /** q: undefined for a bare name, {type}, {ns} or {any:true} for a member access. */
  want(node, q, name = this.text(node)) {
    this.f.wants.push({ node, name, q, from: this.from });
  }
  within(sym, fn) {
    const o = this.from;
    this.from = sym;
    fn();
    this.from = o;
  }
  scoped(fn) {
    const o = this.scope;
    this.scope = new Scope(o);
    fn();
    this.scope = o;
  }
  /** A use of a bare identifier: skip it when it is a local. */
  use(node) {
    if (this.scope.get(this.text(node)) === undefined) this.want(node);
  }
  typeOf(name) {
    const t = this.scope.get(name);
    return t === undefined ? undefined : t;
  }
}

// ---- resolution across files -----------------------------------------------------------------
class World {
  constructor(table, files) {
    this.table = table;
    this.files = files;
    this.stem = new Map();
    this.memo = new Map();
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
    for (const f of table.files) {
      if (!f.path.endsWith('package.json')) continue;
      try {
        const n = JSON.parse(f.src).name;
        if (n) this.pkgJson.set(n, f.dir);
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
      for (const m of f.members.values()) for (const [name, id] of m) add(this.memberNames, fam, name, id);
    }
    for (const f of this.files) this.imports(f);
    for (const f of this.files) for (const w of f.wants) table.ref(f, w.node, this.resolve(f, w), w.from);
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
    const isType = (id) => id !== null && id >= 0 && /^(class|interface|type)$/.test(table.syms[id].kind);
    const membersOf = (id) => table.syms[id].file.members.get(table.syms[id].name) || new Map();
    for (const [name, bases] of f.bases) {
      const sub = this.bare(f, FAMILY[f.lang], name);
      if (!isType(sub)) continue;
      for (const b of new Set(bases)) {
        const base = b ? this.typeNamed(f, b) : null;
        if (!isType(base) || base === sub) continue;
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
          const x = P.get(b + e);
          if (x?.lang) return x;
        }
        const m = /^(.*)\.[mc]?js$/.exec(b); // TypeScript sources import "./x.js"
        return m ? P.get(`${m[1]}.ts`) || P.get(`${m[1]}.tsx`) || null : null;
      };
      if (spec.startsWith('.')) return tryAll(join(f.dir, spec));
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
      let d = f.dir;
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
    if (fam === 'java') return this.bySuffix(f, spec.replace(/\./g, '/'), fam);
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
  exported(file, name, depth = 0) {
    if (!file?.top || depth > 6) return null;
    const own = file.top.get(name);
    if (own !== undefined) return own;
    const b = file.bind.get(name);
    if (b?.file && b.file !== file) return b.name ? this.exported(b.file, b.name, depth + 1) : ~b.file.id;
    for (const s of file.star)
      if (s.file && s.file !== file && s.reexport !== false) {
        const r = this.exported(s.file, name, depth + 1);
        if (r !== null) return r;
      }
    return null;
  }

  resolve(f, { name, q }) {
    const fam = FAMILY[f.lang];
    if (!q) return this.bare(f, fam, name);
    if (q.ns !== undefined) {
      const b = f.bind.get(q.ns);
      if (b) {
        if (!b.file) return null;
        if (!b.name) return this.exported(b.file, name) ?? this.submodule(f, fam, b, name);
        return this.memberOf(b.file, b.name, name);
      }
      if (fam === 'rs') {
        const t = this.locate(f, fam, q.ns);
        const r = t && this.exported(t, name);
        if (r !== null && r !== undefined) return r;
      }
      const last = q.ns.split(/::|\./).pop();
      const r = this.memberOf(f, last, name);
      if (r !== null) return r;
      return fam === 'rs' || (fam === 'c' && this.namespaces.has(last)) ? this.bare(f, fam, name, true) : null;
    }
    if (q.type) {
      const r = this.memberOf(f, q.type, name);
      // The type is ours and has no such member: then it is a plain field, not somebody else's method.
      if (r !== null || this.typeNamed(f, q.type) !== null) return r;
    }
    // Unknown receiver: accept only a name that has a single owner in the repo.
    if (name.length < 4 || COMMON.has(name)) return null;
    const c = this.memberNames.get(`${fam} ${name}`);
    return c?.length === 1 ? c[0] : null;
  }
  submodule(f, fam, b, name) {
    if (fam !== 'py') return null;
    const t = this.locate(f, fam, `${b.spec}.${name}`);
    return t ? ~t.id : null;
  }
  memberOf(f, type, name, depth = 0) {
    if (depth > 6 || !type) return null;
    const id = this.typeNamed(f, type);
    let file = f;
    if (id !== null && id < 0) return this.exported(this.table.files[~id], name);
    if (id !== null) {
      file = this.table.syms[id].file;
      type = this.table.syms[id].name;
    }
    const own = file.members?.get(type)?.get(name);
    if (own !== undefined) return own;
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
    if (b) return !b.file ? null : b.name ? this.exported(b.file, b.name) : ~b.file.id;
    if (fam === 'c' || fam === 'sh') {
      const all = (this.names.get(`${fam} ${name}`) || []).filter((s) => !table.syms[s].file.priv.has(name));
      const c = all.filter((s) => table.syms[s].kind !== 'proto');
      if (!c.length) return all.length ? nearestSym(table, f, all) : null;
      if (c.length === 1) return fam === 'c' || name.length > 3 ? c[0] : null;
      const inc = this.closure(f);
      const near = c.filter((s) => inc.has(table.syms[s].file));
      if (near.length) return nearestSym(table, f, near);
      return nearestSym(table, f, c, true);
    }
    for (const s of f.star) {
      const r = s.file ? this.exported(s.file, name) : null;
      if (r !== null) return r;
    }
    if (fam === 'java') {
      const c = (this.names.get(`java ${name}`) || []).filter((s) => table.syms[s].file.dir === f.dir);
      if (c.length) return c[0];
    }
    if (fam === 'rs' && (loose || /^[A-Z]|!$/.test(name))) {
      const c = this.names.get(`rs ${name}`) || [];
      return c.length === 1 ? c[0] : nearestSym(table, f, c, true);
    }
    return null;
  }
  closure(f) {
    if (f.closure) return f.closure;
    const seen = (f.closure = new Set([f])),
      stack = [f];
    while (stack.length)
      for (const s of stack.pop().star || [])
        if (s.file && !seen.has(s.file)) {
          seen.add(s.file);
          stack.push(s.file);
        }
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

const COMMON = new Set(
  'get set add put push read write open close init start stop send recv next iter find size length clear reset update delete remove insert append create load save parse print format encode decode string value keys items values copy clone from into build test name type data then map filter reduce join split trim replace match exec call apply bind toString equals hashCode main'.split(
    ' ',
  ),
);

function common(a, b) {
  const x = a.split('/'),
    y = b.split('/');
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return i;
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

// ---- languages ---------------------------------------------------------------------------------
const SKIP = new Set([
  'comment',
  'line_comment',
  'block_comment',
  'string_literal',
  'char_literal',
  'raw_string_literal',
  'number_literal',
  'integer',
  'float',
  'system_lib_string',
]);
const each = (n, fn) => {
  for (const c of n.k) fn(c);
};

const LANG = {
  // C and C++ share one grammar and one walker.
  c(root, x) {
    const declName = (n) => {
      while (
        n &&
        ![
          'identifier',
          'field_identifier',
          'type_identifier',
          'qualified_identifier',
          'destructor_name',
          'operator_name',
        ].includes(n.t)
      ) {
        const d = field(n, 'declarator') || n.k.find((c) => /declarator$|identifier$/.test(c.t));
        if (!d) return null;
        n = d;
      }
      return n;
    };
    const isFunc = (n) => {
      while (n) {
        if (n.t === 'function_declarator') return n;
        n = field(n, 'declarator') || (/declarator$/.test(n.t) ? n.k.find((c) => /declarator$/.test(c.t)) : null);
      }
      return null;
    };
    const isStatic = (n) => n.k.some((c) => c.t === 'storage_class_specifier' && x.text(c) === 'static');
    const typeName = (n) => {
      const t = field(n, 'type');
      if (!t) return null;
      if (/_specifier$/.test(t.t)) return x.text(field(t, 'name')) || null;
      return t.t === 'type_identifier' ? x.text(t) : t.t === 'qualified_identifier' ? x.text(t.k[t.k.length - 1]) : null;
    };
    const locals = (n) => {
      for (const d of fields(n, 'declarator')) {
        const id = declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
        if (id) x.scope.set(x.text(id), typeName(n));
      }
    };

    const func = (n, owner) => {
      const fd = isFunc(field(n, 'declarator')),
        id = fd && declName(fd);
      if (!id) return each(n, body);
      let name = x.text(id),
        own = owner,
        at = id;
      if (id.t === 'qualified_identifier') {
        let q = id;
        const scope = [];
        while (q.t === 'qualified_identifier') {
          const s = field(q, 'scope');
          if (s) scope.push(x.text(s));
          q = field(q, 'name');
        }
        own = scope.pop() || owner;
        name = x.text(q);
        at = q;
      }
      const ext = n.p.t === 'template_declaration' ? n.p : n;
      const sym = x.def(name, own ? 'method' : 'func', ext, at, own);
      if (isStatic(n) && !own) x.f.priv.add(name);
      x.within(sym, () =>
        x.scoped(() => {
          x.scope.cls = own;
          for (const c of n.k)
            if (c.f !== 'body') {
              if (c.t !== 'storage_class_specifier') body(c);
            }
          const ps = field(fd, 'parameters');
          for (const p of ps?.k || []) {
            const d = declName(field(p, 'declarator'));
            if (d) x.scope.set(x.text(d), typeName(p));
          }
          const b = field(n, 'body');
          if (b) body(b);
          for (const c of n.k) if (c.t === 'field_initializer_list') body(c);
        }),
      );
    };
    const typeBody = (n, extent, alias) => {
      const nm = field(n, 'name') || alias,
        b = field(n, 'body');
      if (!b || !nm) return -1;
      const name = x.text(nm.t === 'template_type' ? nm.k[0] : nm);
      const id = x.def(name, n.t === 'class_specifier' ? 'class' : 'type', extent, nm);
      if (alias) x.f.top.set(x.text(alias), id);
      const base = child(n, 'base_class_clause');
      if (base)
        x.f.bases.set(
          name,
          base.k.filter((c) => /identifier|template_type/.test(c.t)).map((c) => x.text(c).replace(/<[\s\S]*$/, '')),
        );
      x.within(id, () => {
        if (base) each(base, body);
        for (const m of b.k) {
          if (m.t === 'enumerator') {
            const e = field(m, 'name');
            x.f.top.set(x.text(e), x.table.def(x.f, x.text(e), 'const', m, e, id));
            if (field(m, 'value')) body(field(m, 'value'));
          } else if (m.t === 'function_definition') func(m, name);
          else if (m.t === 'template_declaration') {
            const fd = child(m, 'function_definition');
            if (fd) func(fd, name);
          } else if (m.t === 'field_declaration') {
            const ty = typeName(m);
            for (const d of fields(m, 'declarator')) {
              const i = declName(d);
              if (!i) continue;
              if (
                isFunc(d) && d.t !== 'function_declarator'
                  ? false
                  : isFunc(d) && field(isFunc(d), 'declarator')?.t !== 'parenthesized_declarator'
              )
                x.def(x.text(i), 'method', m, i, name);
              else x.f.fieldTypes.set(`${name}.${x.text(i)}`, ty);
            }
            const t = field(m, 'type');
            if (t) {
              if (/_specifier$/.test(t.t) && field(t, 'body')) typeBody(t, t);
              else body(t);
            }
            for (const d of fields(m, 'declarator')) body(d);
          } else body(m);
        }
      });
      return id;
    };
    const top = (n) => {
      switch (n.t) {
        case 'preproc_include': {
          const p = field(n, 'path');
          if (!p) return;
          const spec = x.text(p).replace(/^["<]|[">]$/g, '');
          return void x.f.star.push({ spec, node: p });
        }
        case 'preproc_def':
        case 'preproc_function_def': {
          const id = field(n, 'name'),
            v = field(n, 'value');
          if (v || n.t === 'preproc_function_def') x.def(x.text(id), 'macro', n, id);
          return;
        }
        case 'function_definition':
          return func(n, null);
        case 'namespace_definition': {
          const i = field(n, 'name');
          if (i) for (const s of x.text(i).split('::')) x.world.namespaces.add(s);
          return each(n, top);
        }
        case 'template_declaration':
        case 'linkage_specification':
        case 'declaration_list':
        case 'preproc_ifdef':
        case 'preproc_if':
        case 'preproc_else':
        case 'preproc_elif':
        case 'translation_unit':
        case 'ERROR':
          return each(n, top);
        case 'type_definition': {
          const t = field(n, 'type'),
            names = fields(n, 'declarator');
          if (t && /_specifier$/.test(t.t) && field(t, 'body')) {
            const a = names.find((d) => d.t === 'type_identifier');
            typeBody(t, n, a);
            return;
          }
          // `typedef struct x x;` only announces a type whose body is elsewhere.
          const ahead = t && /_specifier$/.test(t.t) && names.length === 1 && x.text(field(t, 'name')) === x.text(names[0]);
          for (const d of names) {
            const i = declName(d);
            if (i) {
              const s = x.def(x.text(i), ahead ? 'proto' : 'type', n, i);
              x.within(s, () => {
                if (t) body(t);
                body(d);
              });
            }
          }
          return;
        }
        case 'struct_specifier':
        case 'union_specifier':
        case 'enum_specifier':
        case 'class_specifier':
          return void typeBody(n, n.p.t === 'declaration' || n.p.t === 'template_declaration' ? n.p : n);
        case 'alias_declaration': {
          const i = field(n, 'name');
          const s = x.def(x.text(i), 'type', n, i);
          x.within(s, () => body(field(n, 'type')));
          return;
        }
        case 'declaration': {
          const t = field(n, 'type');
          if (t && /_specifier$/.test(t.t) && field(t, 'body')) typeBody(t, t);
          else if (t) body(t);
          const ext = n.k.some((c) => c.t === 'storage_class_specifier' && x.text(c) === 'extern');
          for (const d of fields(n, 'declarator')) {
            const i = declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
            if (!i) continue;
            const fd = d.t !== 'init_declarator' && isFunc(d);
            if (fd && field(fd, 'declarator')?.t !== 'parenthesized_declarator') {
              const s = x.def(x.text(i.t === 'qualified_identifier' ? i.k[i.k.length - 1] : i), 'proto', n, i);
              x.within(s, () => body(field(fd, 'parameters')));
              continue;
            }
            if (ext) continue;
            const s = x.def(x.text(i), 'var', n, i);
            if (isStatic(n)) x.f.priv.add(x.text(i));
            const v = d.t === 'init_declarator' && field(d, 'value');
            if (v) x.within(s, () => body(v));
          }
          return;
        }
        default:
          if (!SKIP.has(n.t)) body(n);
      }
    };
    const body = (n) => {
      if (!n || SKIP.has(n.t)) return;
      switch (n.t) {
        case 'identifier':
          return x.use(n);
        case 'type_identifier':
          return x.want(n);
        case 'namespace_identifier':
          return;
        case 'compound_statement':
        case 'for_statement':
        case 'for_range_loop':
        case 'lambda_expression':
          return x.scoped(() => {
            if (n.t === 'for_range_loop') locals(n);
            each(n, body);
          });
        case 'declaration': {
          const t = field(n, 'type');
          if (t) body(t);
          for (const d of fields(n, 'declarator')) {
            if (d.t === 'init_declarator') {
              const v = field(d, 'value');
              if (v) body(v);
            } else declSizes(d);
          }
          return locals(n);
        }
        case 'parameter_declaration':
        case 'optional_parameter_declaration': {
          const t = field(n, 'type');
          if (t) body(t);
          return;
        }
        case 'qualified_identifier': {
          const s = field(n, 'scope'),
            m = field(n, 'name');
          if (m.t === 'qualified_identifier') return body(m);
          if (s) {
            x.want(m.t === 'template_function' ? m.k[0] : m, { ns: x.text(s) });
            if (/^[A-Z]/.test(x.text(s))) x.want(s);
          }
          return;
        }
        case 'field_expression': {
          const o = field(n, 'argument'),
            m = field(n, 'field');
          body(o);
          if (n.p.t !== 'call_expression' || n.p.k[0] !== n || !m) return;
          const t = o.t === 'this' ? (x.scope.get('this') ?? clsOf(x.scope)) : o.t === 'identifier' ? x.typeOf(x.text(o)) : null;
          if (x.f.lang === 'cpp') x.want(m, t ? { type: t } : { any: true });
          return;
        }
        case 'field_identifier':
        case 'field_designator':
        case 'statement_identifier':
          return;
        case 'struct_specifier':
        case 'union_specifier':
        case 'enum_specifier':
        case 'class_specifier': {
          const i = field(n, 'name');
          if (i) x.want(i.t === 'template_type' ? i.k[0] : i);
          return;
        }
        default:
          each(n, body);
      }
    };
    const declSizes = (d) => {
      for (const c of d.k)
        if (c.f === 'size') body(c);
        else if (/declarator$/.test(c.t)) declSizes(c);
    };
    const clsOf = (s) => {
      for (; s; s = s.up) if (s.cls) return s.cls;
      return null;
    };
    top(root);
  },

  py(root, x) {
    const params = (n) => {
      for (const p of n?.k || []) {
        const id =
          p.t === 'identifier'
            ? p
            : field(p, 'name') || (p.t === 'typed_parameter' || /splat/.test(p.t) ? find(p, 'identifier') : null);
        const ty = field(p, 'type');
        if (ty) body(ty);
        const v = field(p, 'value');
        if (v) body(v);
        if (id) x.scope.set(x.text(id), ty ? lastName(ty) : null);
      }
    };
    const find = (n, t) => {
      for (const c of n.k) {
        if (c.t === t) return c;
        const r = find(c, t);
        if (r) return r;
      }
      return null;
    };
    const lastName = (n) => {
      const m = /([A-Za-z_]\w*)\W*$/.exec(x.text(n));
      return m ? m[1] : null;
    };
    const targets = (n, ty) => {
      if (n.t === 'identifier') x.scope.set(x.text(n), ty);
      else if (/pattern|list|tuple/.test(n.t)) each(n, (c) => targets(c, null));
      else body(n);
    };
    const valueType = (v) => {
      if (v?.t !== 'call') return null;
      const fn = field(v, 'function');
      const nm = fn.t === 'identifier' ? x.text(fn) : fn.t === 'attribute' ? x.text(field(fn, 'attribute')) : '';
      return /^_?[A-Z]/.test(nm) ? nm : null;
    };
    let cls = null;
    const func = (n, ext, owner) => {
      const id = field(n, 'name'),
        s = x.def(x.text(id), owner ? 'method' : 'func', ext, id, owner);
      x.within(s, () => inner(n, owner));
    };
    const inner = (n, owner) =>
      x.scoped(() => {
        params(field(n, 'parameters'));
        if (owner) {
          const p = field(n, 'parameters')?.k[0];
          if (p?.t === 'identifier') x.scope.set(x.text(p), owner);
        }
        const r = field(n, 'return_type');
        if (r) body(r);
        body(field(n, 'body'));
      });
    const klass = (n, ext) => {
      const id = field(n, 'name'),
        name = x.text(id),
        s = x.def(name, 'class', ext, id);
      const sup = field(n, 'superclasses');
      x.within(s, () => {
        if (sup) {
          x.f.bases.set(
            name,
            sup.k.filter((c) => c.t === 'identifier' || c.t === 'attribute').map((c) => x.text(c)),
          );
          body(sup);
        }
        const old = cls;
        cls = name;
        for (const c of field(n, 'body').k) {
          const d = c.t === 'decorated_definition' ? field(c, 'definition') : c;
          if (d !== c)
            each(c, (q) => {
              if (q.t === 'decorator') body(q);
            });
          if (d.t === 'function_definition') func(d, c, name);
          else x.scoped(() => body(c));
        }
        cls = old;
      });
    };
    const imp = (n) => {
      if (n.t === 'import_statement') {
        for (const c of fields(n, 'name')) {
          const p = c.t === 'aliased_import' ? field(c, 'name') : c,
            a = c.t === 'aliased_import' ? x.text(field(c, 'alias')) : x.text(p);
          x.f.bind.set(a, { spec: x.text(p), name: null, node: p });
        }
      } else {
        const m = field(n, 'module_name'),
          spec = x.text(m);
        if (child(n, 'wildcard_import')) return void x.f.star.push({ spec, node: m });
        for (const c of fields(n, 'name')) {
          const p = c.t === 'aliased_import' ? field(c, 'name') : c,
            a = c.t === 'aliased_import' ? x.text(field(c, 'alias')) : x.text(p);
          x.f.bind.set(a, { spec, name: x.text(p), node: m, sub: `${spec}${/\.$/.test(spec) ? '' : '.'}${x.text(p)}` });
          if (x.from === -1) x.want(p, undefined, a);
        }
      }
    };
    const top = (n) => {
      const d = n.t === 'decorated_definition' ? field(n, 'definition') : n;
      if (d !== n)
        each(n, (q) => {
          if (q.t === 'decorator') body(q);
        });
      if (d.t === 'function_definition') return func(d, n, null);
      if (d.t === 'class_definition') return klass(d, n);
      if (n.t === 'import_statement' || n.t === 'import_from_statement') return imp(n);
      if (
        n.t === 'if_statement' ||
        n.t === 'try_statement' ||
        n.t === 'block' ||
        n.t === 'else_clause' ||
        n.t === 'except_clause' ||
        n.t === 'elif_clause'
      )
        return each(n, top);
      if (n.t === 'expression_statement' && n.k[0]?.t === 'assignment') {
        const a = n.k[0],
          l = field(a, 'left');
        if (l.t === 'identifier') {
          const s = x.f.top.get(x.text(l)) ?? x.def(x.text(l), 'var', n, l);
          const ty = field(a, 'type'),
            v = field(a, 'right');
          x.within(s, () => {
            if (ty) body(ty);
            if (v) body(v);
          });
          const t = valueType(v);
          if (t) x.f.fieldTypes.set(`.${x.text(l)}`, t);
          return;
        }
      }
      body(n);
    };
    const body = (n) => {
      if (!n || SKIP.has(n.t) || n.t === 'string_content') return;
      switch (n.t) {
        case 'identifier':
          return x.use(n);
        case 'attribute': {
          const o = field(n, 'object'),
            a = field(n, 'attribute');
          body(o);
          if (o.t === 'identifier') {
            const nm = x.text(o),
              t = x.typeOf(nm);
            if (t === undefined) {
              const mt = x.f.fieldTypes.get(`.${nm}`);
              return x.want(a, mt ? { type: mt } : { ns: nm });
            }
            return x.want(a, t ? { type: t } : { any: true });
          }
          if (
            o.t === 'attribute' &&
            cls &&
            field(o, 'object').t === 'identifier' &&
            x.typeOf(x.text(field(o, 'object'))) === cls
          ) {
            const t = x.f.fieldTypes.get(`${cls}.${x.text(field(o, 'attribute'))}`);
            return x.want(a, t ? { type: t } : { any: true });
          }
          if (o.t === 'attribute') {
            const full = x.text(o);
            if (x.f.bind.has(full)) return x.want(a, { ns: full });
          }
          if (o.t === 'call' && field(o, 'function').t === 'identifier' && x.text(field(o, 'function')) === 'super' && cls)
            return x.want(a, { type: (x.f.bases.get(cls) || [])[0] });
          return x.want(a, { any: true });
        }
        case 'function_definition':
          x.scope.set(x.text(field(n, 'name')));
          return inner(n, null);
        case 'class_definition':
          x.scope.set(x.text(field(n, 'name')));
          return each(n, (c) => {
            if (c.f !== 'name') body(c);
          });
        case 'lambda':
          return x.scoped(() => {
            params(field(n, 'parameters'));
            body(field(n, 'body'));
          });
        case 'list_comprehension':
        case 'set_comprehension':
        case 'dictionary_comprehension':
        case 'generator_expression':
          return x.scoped(() => {
            for (const c of n.k)
              if (c.t === 'for_in_clause') {
                body(field(c, 'right'));
                targets(field(c, 'left'));
              }
            for (const c of n.k) if (c.t !== 'for_in_clause') body(c);
          });
        case 'assignment': {
          const l = field(n, 'left'),
            r = field(n, 'right'),
            ty = field(n, 'type');
          if (ty) body(ty);
          if (r) body(r);
          const t = ty ? lastName(ty) : valueType(r) || (r?.t === 'identifier' ? x.typeOf(x.text(r)) : null);
          if (l.t === 'attribute' && cls && x.typeOf(x.text(field(l, 'object'))) === cls && t)
            x.f.fieldTypes.set(`${cls}.${x.text(field(l, 'attribute'))}`, t);
          return targets(l, t || null);
        }
        case 'named_expression':
          body(field(n, 'value'));
          return x.scope.set(x.text(field(n, 'name')));
        case 'for_statement':
          body(field(n, 'right'));
          targets(field(n, 'left'));
          return n.k.forEach((c) => {
            if (c.f !== 'left' && c.f !== 'right') body(c);
          });
        case 'as_pattern':
          body(n.k[0]);
          if (n.k[1]) {
            const id = n.k[1].t === 'identifier' ? n.k[1] : n.k[1].k[0];
            if (id) x.scope.set(x.text(id), valueType(n.k[0]));
          }
          return;
        case 'keyword_argument':
          return body(field(n, 'value'));
        case 'import_statement':
        case 'import_from_statement':
          return imp(n);
        case 'global_statement':
        case 'nonlocal_statement':
          return;
        default:
          each(n, body);
      }
    };
    each(root, top);
  },

  js(root, x) {
    const tyName = (n) => {
      const t = n && find(n, (c) => c.t === 'type_identifier');
      return t ? x.text(t) : null;
    };
    const find = (n, f) => {
      for (const c of n.k) {
        if (f(c)) return c;
        const r = find(c, f);
        if (r) return r;
      }
      return null;
    };
    /** Names after `extends` and `implements`, without their type arguments. */
    const baseNames = (n) =>
      n.k.flatMap((c) => {
        if (/^(extends_clause|implements_clause|extends_type_clause)$/.test(c.t)) return baseNames(c);
        if (c.t === 'generic_type') return [x.text(field(c, 'name'))];
        return /^(identifier|type_identifier|member_expression|nested_type_identifier)$/.test(c.t) ? [x.text(c)] : [];
      });
    const pattern = (p, type) => {
      if (!p) return;
      if (p.t === 'identifier' || p.t === 'shorthand_property_identifier_pattern') return x.scope.set(x.text(p), type ?? null);
      if (p.t === 'required_parameter' || p.t === 'optional_parameter') {
        const ty = field(p, 'type');
        if (ty) body(ty);
        const v = field(p, 'value');
        if (v) body(v);
        return pattern(field(p, 'pattern'), tyName(p));
      }
      if (p.t === 'assignment_pattern' || p.t === 'object_assignment_pattern') {
        body(field(p, 'right'));
        return pattern(field(p, 'left'));
      }
      if (p.t === 'pair_pattern') return pattern(field(p, 'value'));
      if (/pattern$/.test(p.t)) each(p, (c) => pattern(c));
    };
    const fnInner = (n) =>
      x.scoped(() => {
        const ps = field(n, 'parameters'),
          one = field(n, 'parameter');
        if (one) pattern(one);
        if (ps) each(ps, (p) => pattern(p));
        const r = field(n, 'return_type');
        if (r) body(r);
        const b = field(n, 'body');
        if (b) {
          hoist(b);
          body(b);
        }
      });
    const hoist = (b) => {
      for (const c of b.k)
        if (c.t === 'function_declaration' || c.t === 'class_declaration') x.scope.set(x.text(field(c, 'name')));
    };
    const isFn = (v) => v && /^(arrow_function|function_expression|generator_function)$/.test(v.t);
    const valueType = (v) =>
      v?.t === 'new_expression' && field(v, 'constructor')?.t === 'identifier'
        ? x.text(field(v, 'constructor'))
        : v?.t === 'await_expression'
          ? valueType(v.k[0])
          : null;
    const req = (v) => {
      if (v?.t !== 'call_expression' || x.text(field(v, 'function')) !== 'require') return null;
      const a = field(v, 'arguments')?.k[0];
      return a?.t === 'string' ? a : null;
    };
    const str = (n) => x.text(n).slice(1, -1);
    let cls = null;
    const klass = (n, ext, nameNode) => {
      const id = nameNode || field(n, 'name');
      if (!id) return each(n, body);
      const name = x.text(id),
        s = x.def(name, 'class', ext, id);
      x.within(s, () => {
        const h = child(n, 'class_heritage');
        if (h) {
          x.f.bases.set(name, baseNames(h));
          body(h);
        }
        const old = cls;
        cls = name;
        for (const m of field(n, 'body').k) {
          const mid = field(m, 'name') || field(m, 'property'),
            v = field(m, 'value'),
            ty = field(m, 'type');
          if (m.t === 'method_definition') {
            const ms = x.def(x.text(mid), 'method', m, mid, name);
            x.within(ms, () => fnInner(m));
          } else if (/field_definition$/.test(m.t) && mid) {
            if (ty) body(ty);
            const t = tyName(m) || valueType(v);
            if (t && !isFn(v)) x.f.fieldTypes.set(`${name}.${x.text(mid)}`, t);
            if (isFn(v)) {
              const ms = x.def(x.text(mid), 'method', m, mid, name);
              x.within(ms, () => fnInner(v));
            } else if (v) body(v);
          } else body(m);
        }
        cls = old;
      });
    };
    const imp = (n) => {
      const src = field(n, 'source');
      if (!src) return;
      const spec = str(src),
        c = child(n, 'import_clause');
      if (!c) return void x.f.star.push({ spec, node: src, reexport: false });
      for (const p of c.k) {
        if (p.t === 'identifier') x.f.bind.set(x.text(p), { spec, name: 'default', node: src });
        else if (p.t === 'namespace_import') x.f.bind.set(x.text(p.k[0]), { spec, name: null, node: src });
        else if (p.t === 'named_imports')
          for (const i of p.k) {
            const nm = field(i, 'name');
            if (!nm) continue;
            const a = field(i, 'alias') || nm;
            x.f.bind.set(x.text(a), { spec, name: x.text(nm), node: src });
            x.want(nm, undefined, x.text(a));
          }
      }
    };
    const top = (n, ext = n) => {
      switch (n.t) {
        case 'import_statement':
          return imp(n);
        case 'export_statement': {
          const src = field(n, 'source'),
            d = field(n, 'declaration'),
            v = field(n, 'value');
          if (src) {
            const spec = str(src),
              c = child(n, 'export_clause');
            if (!c) x.f.star.push({ spec, node: src });
            else
              for (const i of c.k) {
                const nm = field(i, 'name'),
                  a = field(i, 'alias') || nm;
                if (nm) x.f.bind.set(x.text(a), { spec, name: x.text(nm), node: src });
              }
            return;
          }
          const before = x.f.syms.length;
          if (d) top(d, n);
          else if (v) {
            if (v.t === 'identifier') {
              x.use(v);
              x.f.dflt = x.text(v);
            } else if (/class/.test(v.t)) klass(v, n, field(v, 'name'));
            else body(v);
          } else {
            const c = child(n, 'export_clause');
            if (c)
              for (const i of c.k) {
                const nm = field(i, 'name'),
                  a = field(i, 'alias');
                if (nm) x.use(nm);
                if (a) x.f.alias = [...(x.f.alias || []), [x.text(a), x.text(nm)]];
              }
          }
          if (/^export\s+default\b/.test(x.f.src.slice(n.s, n.s + 30)) && x.f.syms[before])
            x.f.top.set('default', x.f.syms[before].id);
          return;
        }
        case 'function_declaration':
        case 'generator_function_declaration': {
          const id = field(n, 'name'),
            s = x.def(x.text(id), 'func', ext, id);
          return x.within(s, () => fnInner(n));
        }
        case 'class_declaration':
        case 'abstract_class_declaration':
          return klass(n, ext);
        case 'interface_declaration':
        case 'type_alias_declaration':
        case 'enum_declaration': {
          const id = field(n, 'name'),
            s = x.def(x.text(id), n.t === 'interface_declaration' ? 'interface' : 'type', ext, id);
          const bases = child(n, 'extends_type_clause');
          if (bases) x.f.bases.set(x.text(id), baseNames(bases));
          return x.within(s, () =>
            each(n, (c) => {
              if (c !== id) body(c);
            }),
          );
        }
        case 'ambient_declaration':
        case 'module':
        case 'internal_module':
        case 'statement_block':
          return each(n, (c) => top(c));
        case 'lexical_declaration':
        case 'variable_declaration':
          for (const d of n.k) {
            if (d.t !== 'variable_declarator') continue;
            const id = field(d, 'name'),
              v = field(d, 'value'),
              r = req(v),
              ty = field(d, 'type');
            if (r) {
              const spec = str(r);
              if (id.t === 'identifier') x.f.bind.set(x.text(id), { spec, name: null, node: r });
              else
                for (const p of id.k) {
                  const a = p.t === 'pair_pattern' ? field(p, 'value') : p,
                    k = p.t === 'pair_pattern' ? field(p, 'key') : p;
                  x.f.bind.set(x.text(a), { spec, name: x.text(k), node: r });
                }
              continue;
            }
            if (ty) body(ty);
            if (id.t !== 'identifier') {
              if (v) body(v);
              for (const p of id.k) {
                const q = p.t === 'pair_pattern' ? field(p, 'value') : p;
                if (/identifier/.test(q.t)) x.def(x.text(q), 'var', d, q);
              }
              continue;
            }
            const one = n.k.filter((c) => c.t === 'variable_declarator').length === 1;
            const s = x.def(x.text(id), isFn(v) ? 'func' : /^const/.test(x.text(n)) ? 'const' : 'var', one ? ext : d, id);
            const t = tyName(d) || valueType(v);
            if (t) x.f.fieldTypes.set(`.${x.text(id)}`, t);
            x.within(s, () => (isFn(v) ? fnInner(v) : v && body(v)));
          }
          return;
        default:
          body(n);
      }
    };
    const recvType = (o) => {
      if (o.t === 'this') return cls;
      if (o.t === 'identifier') {
        const t = x.typeOf(x.text(o));
        return t === undefined ? x.f.fieldTypes.get(`.${x.text(o)}`) : t;
      }
      if (o.t === 'member_expression' && field(o, 'object').t === 'this' && cls)
        return x.f.fieldTypes.get(`${cls}.${x.text(field(o, 'property'))}`) || null;
      return valueType(o);
    };
    const body = (n) => {
      if (!n || SKIP.has(n.t) || n.t === 'string') return;
      switch (n.t) {
        case 'identifier':
        case 'shorthand_property_identifier':
        case 'type_identifier':
          return x.use(n);
        case 'member_expression': {
          const o = field(n, 'object'),
            p = field(n, 'property');
          body(o);
          const t = recvType(o);
          if (t) return x.want(p, { type: t });
          if (o.t === 'identifier' && x.typeOf(x.text(o)) === undefined && x.f.bind.has(x.text(o)))
            return x.want(p, { ns: x.text(o) });
          if (o.t === 'identifier' && x.f.top.has(x.text(o))) return x.want(p, { type: x.text(o) });
          return n.p.t === 'call_expression' && n.p.k[0] === n ? x.want(p, { any: true }) : undefined;
        }
        case 'nested_type_identifier':
          return x.want(field(n, 'name'), { ns: x.text(field(n, 'module')) });
        case 'function_declaration':
        case 'generator_function_declaration':
          x.scope.set(x.text(field(n, 'name')));
          return fnInner(n);
        case 'arrow_function':
        case 'function_expression':
        case 'generator_function':
        case 'method_definition':
          return fnInner(n);
        case 'statement_block':
        case 'for_statement':
        case 'for_in_statement':
        case 'switch_body':
          return x.scoped(() => {
            hoist(n);
            if (n.t === 'for_in_statement') {
              body(field(n, 'right'));
              pattern(field(n, 'left'));
              return body(field(n, 'body'));
            }
            each(n, body);
          });
        case 'catch_clause':
          return x.scoped(() => {
            pattern(field(n, 'parameter'));
            body(field(n, 'body'));
          });
        case 'variable_declarator': {
          const v = field(n, 'value'),
            ty = field(n, 'type');
          if (ty) body(ty);
          const id = field(n, 'name');
          if (isFn(v) && id.t === 'identifier') x.scope.set(x.text(id));
          if (v) body(v);
          return pattern(id, tyName(n) || valueType(v));
        }
        case 'class_declaration':
        case 'class':
          x.scope.set(x.text(field(n, 'name')));
          return each(n, (c) => {
            if (c.f !== 'name') body(c);
          });
        case 'import_statement':
          return imp(n);
        case 'property_identifier':
        case 'private_property_identifier':
        case 'statement_identifier':
          return;
        case 'jsx_opening_element':
        case 'jsx_self_closing_element':
        case 'jsx_closing_element':
          return each(n, (c) => {
            if (c.f === 'name' && !/^[A-Z]/.test(x.text(c))) return;
            body(c);
          });
        case 'jsx_attribute':
          return n.k.slice(1).forEach(body);
        case 'jsx_text':
          return;
        default:
          each(n, body);
      }
    };
    each(root, (n) => top(n));
    if (x.f.dflt && x.f.top.has(x.f.dflt)) x.f.top.set('default', x.f.top.get(x.f.dflt));
    for (const [a, n] of x.f.alias || []) if (x.f.top.has(n)) x.f.top.set(a, x.f.top.get(n));
  },

  rs(root, x) {
    let owner = null;
    const last = (n) => {
      if (!n) return null;
      if (n.t === 'type_identifier' || n.t === 'identifier') return x.text(n);
      const t = field(n, 'type') || field(n, 'name');
      if (t) return last(t);
      for (const c of n.k) {
        const r = last(c);
        if (r) return r;
      }
      return null;
    };
    const uses = (n, pre, node) => {
      const add = (p, alias) => {
        const seg = [...pre, ...p.split('::')].filter(Boolean);
        const nm = seg.pop();
        x.f.bind.set(alias || nm, { spec: seg.join('::') || nm, name: nm, node, full: [...seg, nm].join('::') });
      };
      if (n.t === 'use_as_clause') return add(x.text(field(n, 'path')), x.text(field(n, 'alias')));
      if (n.t === 'use_list') return each(n, (c) => uses(c, pre, node));
      if (n.t === 'scoped_use_list') {
        const p = field(n, 'path');
        return uses(field(n, 'list'), [...pre, ...(p ? x.text(p).split('::') : [])], node);
      }
      if (n.t === 'use_wildcard')
        return void x.f.star.push({ spec: [...pre, ...x.text(n).replace(/::\*$/, '').split('::')].join('::'), node });
      if (n.t === 'self')
        return void (pre.length && x.f.bind.set(pre[pre.length - 1], { spec: pre.join('::'), name: null, node }));
      if (/identifier$|crate|super/.test(n.t)) add(x.text(n));
    };
    const func = (n) => {
      const id = field(n, 'name'),
        s = x.def(x.text(id), owner ? 'method' : 'func', n, id, owner);
      x.within(s, () =>
        x.scoped(() => {
          for (const p of field(n, 'parameters')?.k || []) {
            if (p.t === 'self_parameter') {
              x.scope.set('self', owner);
              continue;
            }
            const ty = field(p, 'type');
            if (ty) body(ty);
            pat(field(p, 'pattern'), last(ty));
          }
          const r = field(n, 'return_type');
          if (r) body(r);
          const b = field(n, 'body');
          if (b) body(b);
        }),
      );
    };
    const pat = (p, ty) => {
      if (!p) return;
      if (p.t === 'identifier') return x.scope.set(x.text(p), ty ?? null);
      if (p.t === 'tuple_struct_pattern' || p.t === 'struct_pattern') {
        const t = field(p, 'type');
        if (t) body(t);
        return p.k.forEach((c) => c !== t && pat(c));
      }
      if (p.t === 'field_pattern') return pat(field(p, 'pattern') || field(p, 'name'));
      if (p.t === 'shorthand_field_identifier') return x.scope.set(x.text(p));
      if (p.t === 'scoped_identifier') return body(p);
      if (/pattern$/.test(p.t)) each(p, (c) => pat(c));
    };
    const ctor = (v) => {
      if (v?.t === 'call_expression') {
        const fn = field(v, 'function');
        if (fn.t === 'scoped_identifier') {
          const t = x.text(field(fn, 'path')).split('::').pop();
          if (/^[A-Z]/.test(t)) return t === 'Self' ? owner : t;
        }
      }
      if (v?.t === 'struct_expression') return last(field(v, 'name'));
      if (v?.t === 'try_expression' || v?.t === 'reference_expression') return ctor(v.k[v.k.length - 1]);
      return null;
    };
    const top = (n) => {
      switch (n.t) {
        case 'function_item':
          return func(n);
        case 'function_signature_item': {
          const id = field(n, 'name');
          return void x.def(x.text(id), 'method', n, id, owner);
        }
        case 'struct_item':
        case 'enum_item':
        case 'union_item':
        case 'type_item':
        case 'trait_item': {
          const id = field(n, 'name'),
            name = x.text(id),
            s = x.def(name, n.t === 'trait_item' ? 'interface' : 'type', n, id);
          return x.within(s, () => {
            if (n.t === 'trait_item') {
              const o = owner;
              owner = name;
              each(field(n, 'body'), top);
              owner = o;
              return;
            }
            const b = field(n, 'body');
            if (n.t === 'enum_item')
              for (const v of b?.k || [])
                if (v.t === 'enum_variant')
                  x.member(
                    name,
                    x.text(field(v, 'name')),
                    x.table.def(x.f, x.text(field(v, 'name')), 'const', v, field(v, 'name'), s),
                  );
            for (const f of b?.k || [])
              if (f.t === 'field_declaration') x.f.fieldTypes.set(`${name}.${x.text(field(f, 'name'))}`, last(field(f, 'type')));
            each(n, (c) => {
              if (c !== id) body(c);
            });
          });
        }
        case 'impl_item': {
          const o = owner;
          owner = last(field(n, 'type'));
          const tr = field(n, 'trait');
          if (tr) {
            body(tr);
            const l = x.f.bases.get(owner) || [];
            l.push(last(tr));
            x.f.bases.set(owner, l);
          }
          body(field(n, 'type'));
          each(field(n, 'body') || { k: [] }, top);
          owner = o;
          return;
        }
        case 'const_item':
        case 'static_item': {
          const id = field(n, 'name'),
            s = x.def(x.text(id), 'const', n, id, owner);
          return x.within(s, () =>
            each(n, (c) => {
              if (c !== id) body(c);
            }),
          );
        }
        case 'macro_definition': {
          const id = field(n, 'name');
          const s = x.def(x.text(id), 'macro', n, id);
          x.f.top.set(`${x.text(id)}!`, s);
          return;
        }
        case 'mod_item': {
          const b = field(n, 'body'),
            id = field(n, 'name');
          if (b) return each(b, top);
          return void x.f.bind.set(x.text(id), { spec: `self::${x.text(id)}`, name: null, node: id });
        }
        case 'use_declaration':
          return uses(field(n, 'argument'), [], field(n, 'argument'));
        case 'attribute_item':
        case 'inner_attribute_item':
          return;
        default:
          body(n);
      }
    };
    const body = (n) => {
      if (!n || SKIP.has(n.t) || n.t === 'attribute_item') return;
      switch (n.t) {
        case 'identifier':
          return x.use(n);
        case 'type_identifier':
          return x.text(n) === 'Self' ? undefined : x.want(n);
        case 'field_identifier':
        case 'shorthand_field_identifier':
        case 'lifetime':
          return;
        case 'scoped_identifier':
        case 'scoped_type_identifier': {
          const p = field(n, 'path'),
            m = field(n, 'name');
          if (!p) return x.want(m);
          const pt = x.text(p);
          if (pt === 'Self') return x.want(m, { type: owner });
          x.want(m, { ns: pt });
          if (p.t === 'identifier' && /^[A-Z]/.test(pt)) x.want(p);
          else if (p.t.startsWith('scoped')) body(p);
          return;
        }
        case 'field_expression': {
          const v = field(n, 'value'),
            m = field(n, 'field');
          body(v);
          if (n.p.t !== 'call_expression' || n.p.k[0] !== n) return;
          let t = v.t === 'self' ? owner : v.t === 'identifier' ? x.typeOf(x.text(v)) : null;
          if (v.t === 'field_expression' && field(v, 'value').t === 'self')
            t = x.f.fieldTypes.get(`${owner}.${x.text(field(v, 'field'))}`);
          return x.want(m, t ? { type: t } : { any: true });
        }
        case 'macro_invocation': {
          const m = field(n, 'macro');
          if (m?.t === 'identifier') x.want(m, undefined, `${x.text(m)}!`);
          return each(n, (c) => {
            if (c !== m) body(c);
          });
        }
        case 'token_tree':
          for (let i = 0; i < n.k.length; i++) {
            const c = n.k[i],
              prev = x.f.src[c.s - 1];
            if (c.t === 'identifier' && prev !== '.' && prev !== ':') x.use(c);
            else if (c.t === 'token_tree') body(c);
          }
          return;
        case 'block':
        case 'match_arm':
        case 'for_expression':
          return x.scoped(() => {
            if (n.t === 'match_arm') {
              const p = field(n, 'pattern');
              if (p) each(p, (c) => pat(c));
              return n.k.forEach((c) => c !== p && body(c));
            }
            if (n.t === 'for_expression') {
              body(field(n, 'value'));
              pat(field(n, 'pattern'));
              return body(field(n, 'body'));
            }
            each(n, (c) => (/_item$|use_declaration/.test(c.t) && c.t !== 'function_item' ? top(c) : body(c)));
          });
        case 'let_declaration': {
          const ty = field(n, 'type'),
            v = field(n, 'value');
          if (ty) body(ty);
          if (v) body(v);
          const e = field(n, 'alternative');
          if (e) body(e);
          return pat(field(n, 'pattern'), ty ? last(ty) : ctor(v));
        }
        case 'let_condition':
          body(field(n, 'value'));
          return pat(field(n, 'pattern'));
        case 'closure_expression':
          return x.scoped(() => {
            for (const p of field(n, 'parameters')?.k || [])
              pat(p.t === 'parameter' ? field(p, 'pattern') : p, last(field(p, 'type')));
            body(field(n, 'body'));
          });
        case 'function_item':
          x.scope.set(x.text(field(n, 'name')));
          return body(field(n, 'body'));
        default:
          each(n, body);
      }
    };
    each(root, top);
  },

  java(root, x) {
    let cls = null;
    const ty = (n) => {
      if (!n) return null;
      if (n.t === 'type_identifier') return x.text(n);
      if (n.t === 'generic_type' || n.t === 'array_type') return ty(n.k[0]);
      if (n.t === 'scoped_type_identifier') return ty(n.k[n.k.length - 1]);
      return null;
    };
    const decl = (n) => {
      const t = field(n, 'type');
      body(t);
      for (const d of fields(n, 'declarator')) {
        const v = field(d, 'value');
        if (v) body(v);
        const vt = x.text(t) === 'var' && v?.t === 'object_creation_expression' ? ty(field(v, 'type')) : ty(t);
        x.scope.set(x.text(field(d, 'name')), vt);
      }
    };
    const klass = (n) => {
      const id = field(n, 'name'),
        name = x.text(id),
        outer = cls;
      const s = x.def(name, n.t === 'interface_declaration' ? 'interface' : 'class', n, id);
      const bases = [];
      for (const c of n.k)
        if (/^(superclass|super_interfaces|extends_interfaces)$/.test(c.t))
          (function go(q) {
            for (const k of q.k)
              if (k.t === 'type_identifier') bases.push(x.text(k));
              else go(k);
          })(c);
      x.f.bases.set(name, bases);
      x.within(s, () => {
        cls = name;
        for (const c of n.k) if (c.f !== 'body' && c !== id) body(c);
        const members = (field(n, 'body')?.k || []).flatMap((m) => (m.t === 'enum_body_declarations' ? m.k : [m]));
        for (const m of members)
          if (m.t === 'field_declaration')
            for (const d of fields(m, 'declarator'))
              x.f.fieldTypes.set(`${name}.${x.text(field(d, 'name'))}`, ty(field(m, 'type')));
        for (const m of members) {
          if (/^(class|interface|enum|record)_declaration$/.test(m.t)) {
            klass(m);
            cls = name;
          } else if (m.t === 'method_declaration' || m.t === 'constructor_declaration') {
            const mi = field(m, 'name'),
              ms = x.def(x.text(mi), 'method', m, mi, name);
            x.within(ms, () =>
              x.scoped(() => {
                const r = field(m, 'type');
                if (r) body(r);
                for (const p of field(m, 'parameters')?.k || []) {
                  body(field(p, 'type'));
                  const pn = field(p, 'name');
                  if (pn) x.scope.set(x.text(pn), ty(field(p, 'type')));
                }
                body(field(m, 'body'));
              }),
            );
          } else if (m.t === 'enum_constant') {
            const mi = field(m, 'name');
            x.member(name, x.text(mi), x.table.def(x.f, x.text(mi), 'const', m, mi, s));
            each(m, (c) => {
              if (c !== mi) body(c);
            });
          } else if (m.t === 'field_declaration') {
            body(field(m, 'type'));
            for (const d of fields(m, 'declarator')) {
              const v = field(d, 'value');
              if (v) body(v);
            }
          } else body(m);
        }
        cls = outer;
      });
    };
    const body = (n) => {
      if (!n || SKIP.has(n.t)) return;
      switch (n.t) {
        case 'type_identifier':
          return x.want(n);
        case 'identifier':
          return x.use(n);
        case 'method_invocation': {
          const o = field(n, 'object'),
            m = field(n, 'name');
          if (!o) x.want(m, { type: cls });
          else {
            const nm = o.t === 'identifier' ? x.text(o) : null;
            if (o.t !== 'this') body(o);
            let t = o.t === 'this' ? cls : nm ? x.typeOf(nm) : o.t === 'object_creation_expression' ? ty(field(o, 'type')) : null;
            if (nm && t === undefined) t = x.f.fieldTypes.get(`${cls}.${nm}`) ?? (/^[A-Z]/.test(nm) ? nm : null);
            if (o.t === 'field_access' && field(o, 'object').t === 'this')
              t = x.f.fieldTypes.get(`${cls}.${x.text(field(o, 'field'))}`);
            x.want(m, t ? { type: t } : { any: true });
          }
          return body(field(n, 'arguments'));
        }
        case 'field_access': {
          const o = field(n, 'object');
          body(o);
          if (o.t === 'identifier' && /^[A-Z]/.test(x.text(o))) x.want(field(n, 'field'), { type: x.text(o) });
          return;
        }
        case 'local_variable_declaration':
          return decl(n);
        case 'block':
        case 'for_statement':
        case 'switch_block':
          return x.scoped(() => each(n, body));
        case 'enhanced_for_statement':
          return x.scoped(() => {
            body(field(n, 'type'));
            body(field(n, 'value'));
            x.scope.set(x.text(field(n, 'name')), ty(field(n, 'type')));
            body(field(n, 'body'));
          });
        case 'lambda_expression':
          return x.scoped(() => {
            const p = field(n, 'parameters');
            if (p?.t === 'identifier') x.scope.set(x.text(p));
            else for (const q of p?.k || []) x.scope.set(x.text(q.t === 'identifier' ? q : field(q, 'name')));
            body(field(n, 'body'));
          });
        case 'catch_clause':
          return x.scoped(() => {
            const p = child(n, 'catch_formal_parameter');
            if (p) x.scope.set(x.text(field(p, 'name')));
            each(n, body);
          });
        case 'method_reference':
        case 'annotation':
        case 'marker_annotation':
          return each(n, (c) => c.t !== 'identifier' && body(c));
        default:
          each(n, body);
      }
    };
    for (const n of root.k) {
      if (n.t === 'import_declaration') {
        const p = child(n, 'scoped_identifier');
        if (!p) continue;
        const spec = x.text(p),
          nm = spec.split('.').pop();
        if (!child(n, 'asterisk')) x.f.bind.set(nm, { spec, name: nm, node: p });
        continue;
      }
      if (/^(class|interface|enum|record|annotation_type)_declaration$/.test(n.t)) klass(n);
      else if (n.t !== 'package_declaration') body(n);
    }
  },

  sh(root, x) {
    const go = (n) => {
      if (n.t === 'function_definition') {
        const id = field(n, 'name');
        const s = x.def(x.text(id), 'func', n, id);
        return x.within(s, () => go(field(n, 'body')));
      }
      if (n.t === 'command') {
        const nm = field(n, 'name'),
          w = nm?.k[0],
          t = x.text(nm);
        if ((t === 'source' || t === '.' || t === 'load') && n.k[1])
          x.f.star.push({ spec: x.text(n.k[1]).replace(/^["']|["']$/g, ''), node: n.k[1] });
        else if (w?.t === 'word') x.want(w);
      }
      each(n, go);
    };
    go(root);
  },
};
