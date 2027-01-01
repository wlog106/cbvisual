// Settles names across files: which file an import means, what it exports, which class has a method.
// The rule throughout: a missing arrow is better than a wrong one.
import { isComponent } from './component.js';
import { BUILTIN, COMMON } from './names.js';
import { externalName, nearestSym } from './locate.js';
import { NamesInC, isType } from './resolve-c.js';
import { byTypes, overloadsOf } from './resolve-java.js';
import { FAMILY, found, keyOf } from './walk.js';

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

/** What `mod tests { }` defines is not known to the rest of a file in Rust, unless that says `use tests::...`. */
const isInSight = (f, name, id) => {
  const inner = f.spaces.filter((s) => s.top.get(name) === id).map((s) => s.name);
  if (!inner.length) return true;
  const said = [f.bind.get(name), ...f.star].map((b) => b?.spec?.split('::').pop());
  return inner.some((s) => said.includes(s));
};
export class World extends NamesInC {
  constructor(table, files) {
    super(table, files);
    this.memo = new Map();
    this.memoNear = new WeakMap();
    this.memoExported = new Map();
  }

  link() {
    const { table } = this;
    this.survey(this.files);
    this.names = new Map(); // family -> name -> [sym]
    this.memberNames = new Map();
    this.hidden = new Set(); // members that a name alone never leads to, though there may be no other of it
    const add = (m, fam, name, id) => {
      const k = `${fam} ${name}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(id);
    };
    for (const f of this.files) {
      const fam = FAMILY[f.lang];
      for (const [name, id] of f.top) add(this.names, fam, name, id);
      for (const [name, id] of f.types) if (f.top.get(name) !== id) add(this.names, fam, name, id);
      for (const [type, m] of f.members)
        for (const [name, id] of m) {
          add(this.memberNames, fam, name, id);
          if (f.byThisOnly.has(type)) this.hidden.add(id);
        }
    }
    this.announced = new Map(); // "Type.method" -> what declarations say about numbers of arguments
    for (const f of this.files) {
      for (const [key, list] of f.overloads) {
        const said = list.filter((o) => table.syms[o.id].kind === 'proto');
        if (said.length) this.announced.set(key, [...(this.announced.get(key) || []), ...said]);
      }
    }
    this.memoBack = new WeakMap();
    this.memoInherited = new Map();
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
    if (FAMILY[f.lang] === 'c') return this.bareC(f, written, !isCalled);
    return this.bare(f, FAMILY[f.lang], written) ?? (f.lang === 'java' ? this.inherited(f, written) : null);
  }
  /** Java: `class Mine extends Values`, where what stands around it has a class Values from what it extends. */
  inherited(f, name) {
    const key = `${f.id} ${name}`;
    if (this.memoInherited.has(key)) return this.memoInherited.get(key);
    this.memoInherited.set(key, null); // while looking
    for (const cls of (!f.bind.has(name) && f.baseIn.get(name)) || []) {
      const id = this.memberOf(f, cls, name);
      if (!found(id) || !isType(this.table.syms[id])) continue;
      this.memoInherited.set(key, id);
      return id;
    }
    return null;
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

  /** `isStar`: through `export *`, which gives on what the file exports, and not what it imports or keeps. */
  exported1(file, name, seen, isStar = false) {
    name = file?.outAs?.get(name) ?? name; // const inner = store; export { inner as store }
    const key = `${file?.id} ${isStar ? '* ' : ''}${name}`;
    if (!file?.top || seen.has(key)) return null; // files may well re-export each other in circles
    seen.add(key);
    // Card.vue is what `import Card` means, and api.js for its `export default { ... }`.
    if (name === 'default' && (isComponent(file) || file.isObject)) return ~file.id;
    const isOut = !isStar || !file.out || file.out.has(name);
    const own = isOut ? file.top.get(name) : undefined;
    if (own !== undefined) return own;
    const b = isOut ? file.bind.get(name) : undefined;
    if (b?.file && b.file !== file) return b.name ? this.exported1(b.file, b.name, seen) : ~b.file.id;
    for (const s of file.star) {
      if (!s.file || s.file === file || s.reexport === false) continue;
      const r = this.exported1(s.file, name, seen, true);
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
    return this.fitting(want, id, new Set(), f);
  }

  /** impl Slim<1> and impl Slim<2> may have a method of the same name each. Which one is meant? */
  inImpl(f, want, id) {
    const { file, recv, name } = this.table.syms[id];
    const all = recv ? file.impls.get(`${recv}.${name}`) : null;
    if (!all || all.every((i) => i.type === all[0].type)) return id;
    const here = file === f && all.find((i) => i.s <= want.node.s && want.node.s < i.e);
    return here ? here.id : null;
  }

  /** Java: the class whose method is called, be the method from it or from what is above it. */
  askedOf(f, { q, name }, s) {
    const type = q?.type ?? q?.types?.find((t) => found(this.memberOf(f, t, name)));
    const at = type && this.typeOf(f, type);
    const id = at ? this.typeNamed(at.f, at.type) : null;
    return this.table.syms[this.isClass(id) ? id : s.file.top.get(s.recv)];
  }

  /** Of several overloads, the one that takes this many arguments; if that is not clear, none. */
  fitting(want, id, seen, f) {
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
    if (want.types) {
      // The one that the name alone leads to counts before others like it: of two interfaces, the one that builds on the other.
      const nearest = all.filter((o) => o.id === id && o.least <= want.args && want.args <= o.most);
      return byTypes(this, f, overloadsOf(this, this.askedOf(f, want, s), s.name, want.args, nearest), want.types) ?? null;
    }
    if (fit.length === 1) return fit[0].id;
    if (!fit.length) {
      for (const b of s.file.bases.get(s.recv) || []) {
        const r = this.memberOf(s.file, b, want.name);
        if (found(r)) return this.fitting(want, r, seen, f);
      }
      return null;
    }
    if (FAMILY[s.file.lang] !== 'c') return null;
    const bodies = fit.filter((o) => syms[o.id].kind !== 'proto');
    if (bodies.length === 1 && fit.length === 2) return bodies[0].id; // declared in the class, written below it
    return s.recv === s.name ? this.bareC(s.file, s.name, true) : null; // some constructor of the class
  }

  /**
   * What a use means: a symbol, a file (~id) or null. `q` says how the name was written.
   *   none                   the name alone
   *   { tag, within }        where the grammar says that it is a type; inside which classes
   *   { isScope, ns }        the b of a::b::c
   *   { top }                ::name
   *   { ns }                 mod.name, a::name, or Class.name
   *   { baseOf }             the constructor of what a class extends
   *   { made }               what `new T()` runs
   *   { types } and { type } a member of these classes, or of what has this type (see typeOf)
   */
  resolve(f, want) {
    const { name, q, node, space, given } = want;
    const friend = given && this.friends.has(name) ? this.friendOf(f, want) : null;
    if (friend !== null) return friend;
    if (q?.isScope) {
      // It may well be a namespace, and a function of that name is not meant.
      const id = this.resolve(f, { name, q: { ns: q.ns }, node, space });
      return found(id) && isType(this.table.syms[id]) ? id : null;
    }
    const fam = FAMILY[f.lang];
    if (q?.top) return this.atTop(f, name);
    const near = this.around(f, fam, want);
    if (near !== undefined) return near;
    if (!q || q.tag) return this.alone(f, fam, want);
    if (q.ns !== undefined) return this.inNamed(f, fam, want);
    if (q.baseOf) return this.baseNamed(f, want);
    if (q.made) return this.constructorOf(f, q.made);
    if (q.types) return this.ofTypes(f, fam, want);
    // A known type that has no such member: a plain field, or somebody else's class. No arrow.
    if (q.type) {
      const id = this.memberOf(f, q.type, name);
      return q.isStatic ? this.ofClass(id) : id;
    }
    return this.onlyOwner(fam, name);
  }
  /** What the classes and namespaces have that the use stands in. */
  around(f, fam, { name, q, space }) {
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
    return undefined;
  }
  /** A name with nothing before it. */
  alone(f, fam, { name, q, node }) {
    if (fam === 'c') return this.bareC(f, name, Boolean(q), node?.s);
    const id = this.bare(f, fam, name);
    // A macro of Rust counts from its definition on. Tests may well define an assert_eq! of their own.
    const isLater = fam === 'rs' && STD_MACRO.test(name) && found(id) && this.table.syms[id].file === f;
    return isLater && f.ix.at[this.table.syms[id].line] > node.s ? null : id;
  }
  /** mod.name, a::name, Class.name */
  inNamed(f, fam, want) {
    const { name } = want;
    // Only the path counts from here on.
    const q = fam === 'rs' && want.q.ns?.includes('::') ? { ns: this.wholePath(f, want.q.ns) } : want.q;
    const b = f.bind.get(q.ns);
    if (b) return this.inImported(f, fam, b, { name, q });
    if (fam === 'js' || fam === 'py') return this.inValue(f, fam, { name, q });
    const inside = fam === 'rs' ? this.inPathOfRust(f, { name, q }) : fam === 'c' ? this.inPathOfC(f, { ...want, q }) : undefined;
    if (inside !== undefined) return inside;
    const last = q.ns.split(/::|\./).pop();
    if (fam === 'rs' && q.ns.includes('::') && !q.ns.startsWith('Self')) {
      const id = this.typeNamed(f, q.ns);
      return !found(id) ? null : this.memberOf(this.table.syms[id].file, this.table.syms[id].name, name);
    }
    const r = this.memberOf(f, last, name);
    if (r !== null) return r;
    // A path into this crate that leads through something not understood: a name of its own is enough.
    if (fam === 'rs') return /^(crate|self|super)(::|$)/.test(q.ns) && !IN_STD.test(q.ns) ? this.bare(f, fam, name, true) : null;
    return fam === 'c' && this.namespaces.has(last) ? this.bare(f, fam, name, true) : null;
  }
  /** b.name, where b is what an import is called here. */
  inImported(f, fam, b, { name, q }) {
    if (!b.file) return null;
    if (!b.name) return this.exported(b.file, name) ?? this.ofObject(b.file, name) ?? this.submodule(f, fam, b, name);
    const via = this.exported(b.file, b.name);
    if (via !== null && via < 0) return this.ofFile(this.table.files[~via], name);
    // By the name that it has where it is written: const inner = {}; export { inner as store }
    const s = this.table.syms[via];
    const own = s?.file.members.has(keyOf(s)) ? this.memberOf(s.file, keyOf(s), name) : this.memberOf(b.file, b.name, name);
    return this.ofClass(own) ?? this.memberOf(f, { var: q.ns }, name);
  }
  /** What `export default { name() {}, go: run }` has, or a component of Vue that is written so. */
  ofObject(file, name, seen) {
    if (!file.isObject) return null;
    return this.memberOf(file, 'default', name, 1, seen);
  }
  /** A filter that a component of Vue 2 has from a mixin. */
  filterOf(file, name, seen) {
    for (const b of above(file, 'default')) {
      const id = this.typeNamed(file, b);
      const r = Number.isInteger(id) && id < 0 ? this.memberOf(this.table.files[~id], 'filters', name, 1, seen) : null;
      if (r !== null) return r;
    }
    return null;
  }
  ofFile(file, name, seen) {
    return this.ofObject(file, name, seen) ?? this.exported(file, name);
  }
  /** Logger.log and not the log of a logger, if there are both. */
  ofClass(id, seen = new Set()) {
    if (!found(id) || seen.has(id)) return id; // class Reader extends io.Reader, and io is not known
    seen.add(id);
    const { file, recv, name } = this.table.syms[id];
    const twin = file.statics?.get(`${recv}.${name}`);
    if (twin !== undefined || file.ofClasses?.has(id) || !recv) return twin ?? id;
    for (const b of above(file, recv)) {
      const up = this.ofClass(this.memberOf(file, b, name), seen);
      if (found(up) && this.table.syms[up].file.ofClasses?.has(up)) return up; // static in a base, and not here
    }
    return id;
  }
  inPathOfRust(f, { name, q }) {
    if (/^(std|core|alloc)(::|$)/.test(q.ns)) return null;
    const inner = f.spaces.find((s) => s.name === q.ns)?.top.get(name);
    if (inner !== undefined) return inner;
    if (/::[A-Z]\w*$/.test(q.ns)) {
      const id = this.typeNamed(f, q.ns);
      if (found(id)) return this.memberOf(this.table.syms[id].file, this.table.syms[id].name, name);
    }
    const t = this.locate(f, 'rs', q.ns);
    const r = t && this.exported(t, name);
    if (r !== null && r !== undefined) return r;
    return undefined;
  }
  /** a.name in JavaScript and Python. */
  inValue(f, fam, { name, q }) {
    // The class itself, else a variable: of a type that is known, or else of any.
    const own = f.top.get(q.ns);
    const r = this.ofClass(this.memberOf(f, q.ns, name)) ?? this.memberOf(f, { var: q.ns }, name);
    if (r !== null || (fam === 'js' && !q.called)) return r;
    const declared = own !== undefined && f.fieldTypes.has(`.${q.ns}`);
    const isClass = own !== undefined && /^(class|interface|type)$/.test(this.table.syms[own].kind);
    return declared || isClass || GLOBAL.has(q.ns) || q.ns.includes('.') ? null : this.onlyOwner(fam, name);
  }
  baseNamed(f, { name, q, node, space }) {
    const own = this.resolve(f, { name: q.baseOf, q: { tag: true }, node, space });
    if (name === q.baseOf || !found(own)) return own;
    const s = this.table.syms[own];
    const base = s.file.bases.get(q.baseOf)?.find((b) => b.split('::').pop() === name);
    if (!base) return null;
    return base === name ? this.resolve(f, { name, q: { tag: true }, node, space }) : this.typeNamed(s.file, base);
  }
  ofTypes(f, fam, { name, q, node }) {
    for (const t of q.types) {
      const r = this.memberOf(f, t, name);
      if (r !== null && (!q.isClass || (this.isClass(r) && (fam !== 'java' || this.isHandedOn(f, r, !q.unnamed?.includes(t))))))
        return r;
    }
    if (fam === 'c') return this.declared(f, q.types[0], name, 'fieldTypes') ? null : this.bareC(f, name, false, node?.s);
    return q.isClass || f.bind.has(name.replace('()', '')) || /^[A-Z$][^()]*$/.test(name) ? this.bare(f, fam, name) : null;
  }

  /**
   * The receiver's type is unknown. Where types are never written down, a member that a single
   * class of the repository declares is still a good guess, unless the name is an everyday one.
   */
  onlyOwner(fam, name) {
    if (!BUILTIN[fam] || name.length < 4 || COMMON.has(name) || BUILTIN[fam].has(name)) return null;
    if (this.files.some((g) => FAMILY[g.lang] === fam && g.fields.has(name))) return null;
    const c = this.memberNames.get(`${fam} ${name}`);
    return c?.length === 1 && !this.hidden.has(c[0]) ? c[0] : null;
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

  /** Java: may what extends a class from file f know this one that stands in it? */
  isHandedOn(f, id, isOwn) {
    const s = found(id) && this.table.syms[id];
    if (s && isOwn && s.file === f) return true;
    return Boolean(s) && !s.file.privates.has(keyOf(s)) && (s.file.dir === f.dir || !s.file.forPackage.has(keyOf(s)));
  }

  stepType(f, type, depth) {
    if (type.in === 'default' && f.isObject) {
      const own = f.fieldTypes.get(`default.${type.field}`);
      const part = f.parts.get(type.field);
      return own || part ? { f, type: own || { var: part } } : null;
    }
    if (type.in !== undefined) {
      const known = this.declared(f, type.in, type.field, 'fieldTypes', depth, new Set(type.isAbove ? [-1] : []));
      if (known || FAMILY[f.lang] !== 'java') return known;
      return this.classAt(this.memberOf(f, type.in, type.field, depth)) || (type.or ? { f, type: type.or } : null);
    }
    if (type.near !== undefined) {
      if (!this.memoNear.has(type.of)) this.memoNear.set(type.of, new Map());
      const memo = this.memoNear.get(type.of);
      const key = type.near;
      if (!memo.has(key)) {
        memo.set(key, null); // while looking: classes may well extend each other in circles
        const hit = type.of
          .map((c) => this.memberOf(f, c, type.near, depth))
          .filter((id) => this.isHandedOn(f, id, !type.or))
          .map((id) => this.classAt(id))
          .find(Boolean);
        memo.set(key, hit || null);
      }
      return memo.get(key) || { f, type: type.or || type.near };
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
        const { in: owner, field: name, given } = type.call;
        if (given) return this.givenBack(f, type.call, depth);
        if (owner === 'default' && f.isObject) {
          const own = f.returns.get(`default.${name}`);
          const part = f.parts.get(name);
          return own || part ? { f, type: own || { call: part } } : null;
        }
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

  /** Java: what the one of several methods of a name returns that takes what is given. */
  givenBack(f, call, depth) {
    if (this.memoBack.has(call)) return this.memoBack.get(call);
    const at = depth < 8 ? this.typeOf(f, call.in, depth) : null;
    if (!at) return null;
    const name = `${call.field}()`;
    const id = this.memberOf(at.f, at.type, name);
    const one =
      found(id) && this.fitting({ q: { type: call.in }, name, args: call.given.length, types: call.given }, id, new Set(), f);
    const { file } = found(one) ? this.table.syms[one] : {};
    const type = file?.gives.get(one);
    const back = file?.gives.has(one) ? type && { f: file, type } : this.declared(at.f, at.type, call.field, 'returns', depth);
    this.memoBack.set(call, back);
    return back;
  }

  /** What a class, or one it builds on, declares about a member: `table` is fieldTypes or returns. */
  declared(f, owner, name, table, depth = 0, seen = new Set(), isStatic = undefined) {
    const at = depth < 8 ? this.typeOf(f, owner, depth) : null;
    const id = at && this.typeNamed(at.f, at.type);
    if (!found(id) || seen.has(id)) return null; // broken code may extend itself
    const s = this.table.syms[id];
    const ofClass = `${keyOf(s)}.static ${name}`;
    let key = `${keyOf(s)}.${name}`;
    if (s.file[table].has(ofClass)) {
      // Asked only here: what a variable holds may depend on what is being looked for.
      isStatic ??= this.isClass(owner.var && this.typeNamed(f, owner.var));
      if (isStatic) key = ofClass;
    }
    const isOut = table === 'fieldTypes' && seen.size > 0 && s.file.privates?.has(key); // private, and asked for from a class below
    const own = s.file[table].get(key) && !isOut ? { f: s.file, type: s.file[table].get(key) } : null;
    // What a base declares says more than what is assigned here.
    if (own && !(table === 'fieldTypes' && s.file.assigned?.has(key))) return own;
    let guess = own && { ...own, isGuess: true };
    seen.add(id);
    for (const b of above(s.file, keyOf(s))) {
      const r = this.declared(s.file, b, name, table, depth + 1, seen, isStatic);
      if (r && !r.isGuess) return r;
      guess ||= r;
    }
    return guess;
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
    if (id !== null && id < 0) return this.ofFile(this.table.files[~id], name, seen);
    if (id === null && f.lang === 'java' && f.bind.has(type)) return null; // of a library, whatever is called so in here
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
    const part = type === 'default' ? file.parts?.get(name) : type === 'filters' ? file.filters?.get(name) : null; // { go: run }
    if (part) return this.exported(file, part);
    if (type === 'filters' && file.byThisOnly?.size) return this.filterOf(file, name, seen);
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
    // Java: what is imported goes before a class that stands inside another one, unless one asks from in there.
    const isInside = fam === 'java' && f.bind.has(name) && table.syms[f.top.get(name)]?.parent > -1;
    const own = isInside ? undefined : f.top.get(name);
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
}
