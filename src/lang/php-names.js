// What the PHP files of a repository declare, and what a name means at one place in them. Classes and functions go by
// namespace and not by file, and for both of them it does not matter how the letters are written.
import { child, field, parse } from '../parse.js';
import { common, each, found } from './walk.js';
import { HOLDS, builtin } from './php-library.js';
import { NONE, NULL, array, both, called, either, nameOf, object, one, partsOf, put } from './php-types.js';
import { docBefore, paramsIn, returnIn, tagsOf, templatesIn, typeAt } from './php-doc.js';

const WORDS = new Map(
  Object.entries({
    int: 'int integer positive-int negative-int non-positive-int non-negative-int non-zero-int int-mask int-mask-of',
    string:
      'string non-empty-string numeric-string literal-string non-falsy-string truthy-string lowercase-string callable-string uppercase-string',
    float: 'float double',
    number: 'number numeric scalar array-key',
    bool: 'bool boolean',
    true: 'true',
    false: 'false',
    null: 'null',
    void: 'void',
    never: 'never no-return never-return never-returns noreturn',
    object: 'object',
    resource: 'resource open-resource closed-resource',
  }).flatMap(([x, all]) => all.split(' ').map((w) => [w, x])),
);
const ARRAYS = new Set(['array', 'list', 'non-empty-array', 'non-empty-list', 'iterable', 'associative-array', 'callable-array']);
const CLASS_NAMES = new Set(['class-string', 'interface-string', 'trait-string', 'enum-string']);
/** Words that stand for a type only as long as nobody calls a class so. */
const MAY_BE_CLASS = /^(integer|boolean|double|number|numeric|scalar|resource|never|list|mixed)$/;

/** Everything that the files declare. */
export class Program {
  constructor(table, files) {
    this.table = table;
    this.files = files;
    this.classes = new Map(); // app\shop -> [class]
    this.functions = new Map();
    this.constants = new Map();
    this.types = [];
  }
  read(f) {
    // The grammar knows `public readonly` only.
    return parse('php', f.src.replace(/\b(readonly)(\s+)(public|protected|private)(?=\s)/g, '$3$2$1'));
  }
  /** Is there anything in a namespace of that name? */
  get spaces() {
    if (this.known) return this.known;
    this.known = new Set();
    for (const map of [this.classes, this.functions, this.constants])
      for (const key of map.keys())
        for (let at = key.lastIndexOf('\\'); at > 0; at = key.lastIndexOf('\\', at - 1)) this.known.add(key.slice(0, at));
    return this.known;
  }
  /** Who extends, implements or uses what, for classes and for their methods. */
  family() {
    const { kin } = this.table;
    for (const d of this.types) {
      for (const t of d.above()) if (t.d && t.d !== d) kin.push([d.sym, t.d.sym]);
      for (const m of d.methods.values()) {
        const over = m.above()?.m;
        if (found(m.sym) && found(over?.sym)) kin.push([m.sym, over.sym]);
      }
    }
  }
  add(map, key, d) {
    if (map.has(key)) map.get(key).push(d);
    else map.set(key, [d]);
  }
  /**
   * Of several with one name, the one in the same file, or else in the nearest folder that is no test. What is there only
   * if something is not, or in a file with another name, comes after the others. Of two alike neither is the one.
   */
  nearest(all, f, isConstant = false) {
    if (!all || all.length === 1) return all?.[0] || null;
    const isReal = all.some((d) => !d.isSpare);
    const here = all.filter((d) => d.file === f && !(isReal && d.isSpare));
    if (here.length) return here[0];
    const score = (d) =>
      common(d.file.path, f.path) * 2 - (d.isSpare ? 300 : 0) - (d.file.cls && !f.cls ? 100 : 0) + (isNamesake(d) ? 1 : 0);
    const most = Math.max(...all.map(score));
    const best = all.filter((d) => score(d) === most);
    if (isConstant) best.sort((a, b) => (a.file.path < b.file.path ? -1 : 1)); // either will do: they are there to say the same
    return isConstant || best.every((d) => d.file === best[0].file) ? best[0] : null;
  }
  classOf(key, f) {
    return isPhps(key) ? null : this.nearest(this.classes.get(key), f);
  }
  /** What a repository brings for versions of PHP that do not have it. The name leads there, but what it has is PHP's. */
  standIn(key, f) {
    return isPhps(key) ? this.nearest(this.classes.get(key), f) : null;
  }
}

const isPhps = (key) => !key.includes('\\') && builtin(key) !== undefined;
const isNamesake = (d) => d.file.path.split('/').pop().toLowerCase() === `${d.name}.php`.toLowerCase();

/** The part of a file that has one namespace, with what it imports. */
export class Section {
  constructor(f, space) {
    this.f = f;
    this.space = space;
    this.classes = new Map(); // shop -> App\Shop
    this.functions = new Map();
    this.constants = new Map();
  }
  /** Shop, Models\Shop, \App\Shop or namespace\Shop in full, without the first backslash. */
  fullName(written) {
    if (written[0] === '\\') return written.slice(1);
    if (/^namespace\\/i.test(written)) return this.inSpace(written.slice(10));
    const at = written.indexOf('\\');
    const first = (at < 0 ? written : written.slice(0, at)).toLowerCase();
    const known = this.classes.get(first);
    if (known) return at < 0 ? known : known + written.slice(at);
    return this.inSpace(written);
  }
  inSpace(name) {
    return this.space ? `${this.space}\\${name}` : name;
  }
}

const TEMPLATES = ['extends', 'implements', 'use', 'template-extends', 'template-implements', 'template-use'];

/** A class, an interface, a trait or an enum of the repository. */
export class ClassDef {
  constructor(program, { name, key, kind, file, section, sym, doc, outer }) {
    Object.assign(this, { program, name, key, kind, file, section, sym, doc, outer });
    this.parent = null; // key of the class that it extends
    this.interfaces = [];
    this.traits = [];
    this.methods = new Map(); // in small letters -> method
    this.constants = new Map();
    this.properties = new Map();
    this.renamed = new Map(); // go as protected walk: walk -> { trait, name }
    this.without = new Set(); // Walks::go insteadof Talks: talks::go
    this.hits = new Map();
  }
  get tags() {
    return (this.read ||= tagsOf(this.doc));
  }
  get params() {
    if (!this.generic) {
      this.generic = [];
      for (const { x, limit } of templatesIn(this.tags)) {
        const p = { k: 'par', id: `${this.key}:${x}`, x, limit: null };
        this.generic.push(p);
        if (limit) p.limit = typeOfDoc(limit, this.ctx);
      }
    }
    return this.generic;
  }
  /** What names mean inside of it. */
  get ctx() {
    return (this.inside ||= { program: this.program, section: this.section, f: this.file, cls: this, generic: () => this.params }); // prettier-ignore
  }
  /** An object of this class, as $this sees it. */
  get self() {
    return (this.me ||= { ...object(this.key, this, this.params), isThis: true });
  }
  /** Everything that it is as well: key -> the arguments for that class, in terms of its own parameters. */
  kin() {
    if (this.all) return this.all;
    this.all = new Map();
    this.open = false;
    const above = this.above();
    for (const { x, d, args } of above) {
      if (!this.all.has(x)) this.all.set(x, args);
      if (d) {
        if (d === this) continue;
        const known = bindings(d, args);
        for (const [key, theirs] of d.kin()) if (!this.all.has(key)) this.all.set(key, theirs.map((a) => put(a, known))); // prettier-ignore
        if (d.isOpen()) this.open = true;
      } else if (!this.addBuiltin(x)) this.open = true;
    }
    if (this.kind === 'enum') for (const x of ['unitenum', 'backedenum']) this.all.set(x, []);
    if (this.methods.has('__tostring')) this.all.set('stringable', []);
    return this.all;
  }
  addBuiltin(x) {
    const known = builtin(x);
    if (!known) return false;
    for (const a of known.above) if (!this.all.has(a)) this.all.set(a, this.all.get(x) || []);
    return true;
  }
  /** Is there something above it that nobody here knows? Then it may have methods that nobody here knows. */
  isOpen() {
    this.kin();
    return this.open;
  }
  /** What it extends, implements and uses, as objects: nearest first. */
  above() {
    if (this.up) return this.up;
    const said = new Map();
    for (const tag of TEMPLATES)
      for (const text of this.tags.get(tag) || []) {
        const type = typeOfDoc(typeAt(text).type, this.ctx);
        if (type?.k === 'obj') said.set(type.x, type);
      }
    const keys = [...this.traits, ...(this.parent ? [this.parent] : []), ...this.interfaces];
    this.up = keys.map((key) => said.get(key) || object(key, this.program.classOf(key, this.file)));
    return this.up;
  }
  /**
   * { m, args } for the method (or constant, or property) that a name means. 'outside' if one of PHP's own classes has it,
   * 'maybe' if there is a class above that nobody here knows, or null.
   */
  find(what, key, depth = 0) {
    const id = `${what} ${key}`;
    if (this.hits.has(id)) return this.hits.get(id);
    this.hits.set(id, null); // class A extends A
    const hit = depth > 60 ? null : this.search(what, key, depth);
    this.hits.set(id, hit);
    return hit;
  }
  search(what, key, depth) {
    const own = this[what].get(key);
    if (own) return { m: own, args: this.params };
    const other = what === 'methods' ? this.renamed.get(key) : null;
    let last = this.kind === 'enum' && /^(cases|from|tryfrom)$/.test(key) ? 'outside' : null;
    for (const t of this.above()) {
      if (t.d === this) continue;
      const isTrait = this.traits.includes(t.x);
      if (isTrait && this.without.has(`${t.x}::${key}`)) continue;
      let hit = t.d ? t.d.find(what, key, depth + 1) : hasBuiltin(t.x, what, key);
      if (!hit && other && isTrait && (!other.trait || other.trait === t.x)) hit = t.d?.find(what, other.name, depth + 1);
      if (hit === 'outside') return hit;
      if (hit === 'maybe') last ||= hit;
      else if (hit) {
        const theirs = { m: hit.m, args: hit.args.map((a) => put(a, bindings(t.d, t.args))) };
        if (!isTrait || !hit.m.isAbstract) return theirs.m.isAbstract && isFound(last) ? last : theirs;
        // What a trait only asks for is there already if a class above has it.
        if (!isFound(last)) last = theirs;
      }
    }
    return last;
  }
}
const isFound = (hit) => Boolean(hit?.m);
/** Is there such a thing in a class that is not in the repository? Of PHP's own classes that is known. */
function hasBuiltin(x, what, key) {
  const known = builtin(x);
  if (!known) return 'maybe';
  if (what !== 'methods') return known.kind === 'interface' ? null : 'maybe';
  return [x, ...known.above].some((a) => builtin(a)?.methods.has(key)) ? 'outside' : null;
}

/** The parameters of a class, with what they stand for in an object of it. */
export function bindings(d, args) {
  const known = new Map();
  d.params.forEach((p, i) => args?.[i] && known.set(p.id, args[i]));
  return known;
}
/** The arguments that an object has as another class that it is as well. */
export function argsAs(t, key) {
  if (t.x === key || !t.d) return t.args;
  const args = t.d.kin().get(key);
  return args ? args.map((a) => put(a, bindings(t.d, t.args))) : [];
}

/** A function or a method: what it takes and what it gives, from the code and from the comment above it. */
export class Callable {
  constructor(program, { name, key, file, section, sym, node, of = null, how = {} }) {
    Object.assign(this, { program, name, key, file, section, sym, node, of }, how);
  }
  get tags() {
    return (this.read ||= tagsOf(docBefore(this.file.src, this.node.s)));
  }
  get id() {
    return `${this.of ? `${this.of.key}::` : ''}${this.key}()`;
  }
  get params() {
    if (!this.generic) {
      this.generic = [];
      for (const { x, limit } of templatesIn(this.tags)) {
        const p = { k: 'par', id: `${this.id}:${x}`, x, limit: null };
        this.generic.push(p);
        if (limit) p.limit = typeOfDoc(limit, this.ctx);
      }
    }
    return this.generic;
  }
  get ctx() {
    return (this.inside ||= {
      program: this.program,
      section: this.section,
      f: this.file,
      cls: this.of,
      generic: () => [...this.params, ...(this.of?.params || [])],
    });
  }
  /** The method above that this one takes the place of: what is not said here is said there. */
  above() {
    if (this.over !== undefined) return this.over;
    this.over = null;
    if (!this.of || this.key === '__construct') return null;
    for (const t of this.of.above()) {
      const hit = t.d && t.d !== this.of ? t.d.find('methods', this.key) : null;
      if (!hit?.m || hit.m === this || (this.of.traits.includes(t.x) && !hit.m.isAbstract)) continue;
      const args = hit.args.map((a) => put(a, bindings(t.d, t.args)));
      this.over = { m: hit.m, known: bindings(hit.m.of, args) };
      break;
    }
    return this.over;
  }
  /** [{ name: '$shop', type, node, isOpen, isPromoted }] */
  get takes() {
    if (this.list) return this.list;
    this.list = [];
    const said = paramsIn(this.tags);
    const above = this.above();
    for (const p of field(this.node, 'parameters')?.k || []) {
      const id = field(p, 'name');
      if (!id) continue;
      const name = this.file.src.slice(id.s, id.e).replace(/^&?(\.\.\.)?/, '');
      const isOpen = p.t === 'variadic_parameter';
      const isChanged = child(p, 'reference_modifier') !== undefined; // &$shop
      const written = typeOfNode(field(p, 'type'), this.ctx);
      let doc = said.has(name) ? typeOfDoc(said.get(name), this.ctx) : null;
      if (!doc && p.t === 'property_promotion_parameter') doc = varAbove(this.file.src, p.s, this.ctx, name);
      if (!doc && !said.has(name) && above && said.size === 0) {
        const theirs = above.m.takes[this.list.length];
        doc = theirs && put(theirs.said, above.known);
      }
      const type = decided(written, doc);
      this.list.push({ name, type: isOpen ? array(type) : type, one: type, said: doc || written, node: p, isOpen, isChanged });
    }
    return this.list;
  }
  /** What it gives, in terms of its parameters. */
  get gives() {
    if (this.given !== undefined) return this.given;
    this.given = null; // it may be asked for while it is worked out
    const written = typeOfNode(field(this.node, 'return_type'), this.ctx);
    const own = returnIn(this.tags);
    let doc = own ? typeOfDoc(own, this.ctx) : null;
    const above = own ? null : this.above();
    if (above) doc = put(above.m.gives, above.known);
    this.given = decided(written, doc);
    return this.given;
  }
}

/** The type in the code or the one in the comment, whichever says more. */
export function decided(written, doc) {
  if (!written || !doc) return written || doc;
  const plain = partsOf(written).filter((t) => t !== NULL);
  const vague = (t) => t.k === 'arr' || t.k === 'cls' || t.k === 'par' || (t.k === 'one' && /^(object|string)$/.test(t.x)) || (t.k === 'fn' && !t.gives); // prettier-ignore
  if (plain.length && plain.every(vague)) return partsOf(written).includes(NULL) ? either([doc, NULL]) : doc;
  // The comment names a class below the one that is written, or says of what kind its parts are.
  const fits = (d) => plain.some((w) => (d.k === 'obj' && w.k === 'obj' ? d.x === w.x || d.d?.kin().has(w.x) || (w.isThis && d.isThis) : d.k === w.k || d.k === 'and' || d.k === 'par')); // prettier-ignore
  const said = partsOf(doc).filter((t) => t !== NULL);
  if (!said.length || !said.every(fits)) return written;
  return partsOf(written).includes(NULL) ? either([doc, NULL]) : doc.k === 'or' ? either(said) : doc;
}

/** The type of a "@var Shop" right above a place. */
export function varAbove(src, at, ctx, name = '') {
  const doc = docBefore(src, at);
  if (!doc.includes('@')) return null;
  const said = paramsIn(tagsOf(doc), 'var');
  const type = said.get(name) || said.get('');
  return type ? typeOfDoc(type, ctx) : null;
}

/** An object of a class that is named as in code. */
export function classNamed(written, ctx) {
  const word = written.toLowerCase();
  const { cls } = ctx;
  if (word === 'self') return cls ? object(cls.key, cls, cls.params) : null;
  if (word === 'static' || word === '$this') return cls ? cls.self : null;
  if (word === 'parent') {
    const up = cls?.parent && cls.above().find((t) => t.x === cls.parent);
    return up || null;
  }
  const key = ctx.section.fullName(written).toLowerCase();
  const { program, f } = ctx;
  const standIn = program.standIn(key, f);
  return standIn ? { ...object(key), standIn } : object(key, program.classOf(key, f));
}

/** A type as code has it: ?Shop, int|Shop, Shop&Named. `note` hears of every name of a class. */
export function typeOfNode(n, ctx, note = null) {
  if (!n) return null;
  const inner = (k) => typeOfNode(k, ctx, note);
  switch (n.t) {
    case 'named_type':
      return n.k[0] ? inner(n.k[0]) : null;
    case 'name':
    case 'qualified_name':
    case 'relative_name':
    case 'relative_scope': {
      const written = ctx.f.src.slice(n.s, n.e);
      if (/^(mixed|resource)$/i.test(written)) return null;
      const type = classNamed(written, ctx);
      note?.(n, type);
      return type;
    }
    case 'primitive_type':
    case 'bottom_type': {
      const word = ctx.f.src.slice(n.s, n.e).toLowerCase();
      if (word === 'array' || word === 'iterable') return array();
      if (word === 'callable') return called([], null);
      return WORDS.has(word) ? one(WORDS.get(word)) : word === 'mixed' ? null : one(word);
    }
    case 'optional_type':
      return either([inner(n.k[0]), NULL]);
    case 'union_type':
    case 'type_list':
    case 'disjunctive_normal_form_type':
      return either(n.k.map(inner));
    case 'intersection_type':
      return n.k.map(inner).reduce(both);
    default:
      each(n, inner);
      return null;
  }
}

/** A type as a comment has it: see php-doc.js. */
export function typeOfDoc(a, ctx, depth = 0) {
  if (!a || depth > 20) return null;
  const inner = (b) => typeOfDoc(b, ctx, depth + 1);
  switch (a.t) {
    case 'or': {
      const all = a.all.map(inner);
      const list = all.find((t) => t?.k === 'arr' && t.of);
      if (!list || !all.some(isHolder)) return either(all);
      // Collection|Shop[] is one collection, of shops.
      return either(all.filter((t) => t !== list).map((t) => (isHolder(t) ? { ...t, of: list.of } : t)));
    }
    case 'and':
      return a.all.map(inner).reduce(both);
    case 'list':
      return array(inner(a.of));
    case 'fn':
      return called(a.takes.map(inner), inner(a.gives));
    case 'shape': {
      if (/^object$/i.test(a.x)) return one('object');
      const parts = new Map([...a.parts].map(([k, v]) => [k, inner(v)]));
      return array(parts.size ? either([...parts.values()]) : null, null, parts);
    }
    case 'value':
      return a.x ? one(a.x) : null;
    case 'const': {
      const on = classNamed(a.on, ctx);
      return on?.d?.kind === 'enum' ? object(on.x, on.d) : null;
    }
    case 'if':
      return ifType(a, ctx, inner);
    case 'name':
      return namedInDoc(a, ctx, inner);
    default:
      return null;
  }
}
const isHolder = (t) => t?.k === 'obj' && !t.args.length && (!t.d || HOLDS.has(t.x) || t.d.kin().has('traversable'));
/** ($id is class-string<T> ? T : object): which of the two is known when it is called. */
function ifType(a, ctx, inner) {
  const [yes, no, is] = [inner(a.yes), inner(a.no), inner(a.is)];
  const about = a.about.t === 'var' ? a.about.x : a.about.t === 'name' ? a.about.x : null;
  const pick = (known, self) => {
    const given = known.get(`${about}`) ?? (ctx.generic().find((p) => p.x === about) && known.get(ctx.generic().find((p) => p.x === about).id)); // prettier-ignore
    const [y, n] = [put(yes, known, self), put(no, known, self)];
    if (!given || !is) return either([y, n]);
    const fits = partsOf(given).map((g) => fitsKind(g, is));
    return fits.every(Boolean) ? y : fits.some(Boolean) ? either([y, n]) : n;
  };
  return { k: 'if', pick };
}
function fitsKind(t, is) {
  return partsOf(is).some((i) => (t.k === 'one' && i.k === 'one' ? t.x === i.x || (i.x === 'bool' && /^(true|false)$/.test(t.x)) : t.k === i.k && (t.k !== 'obj' || t.x === i.x || Boolean(t.d?.kin().has(i.x))))); // prettier-ignore
}

function namedInDoc({ x, args }, ctx, inner) {
  const word = x.toLowerCase();
  const generic = ctx.generic().find((p) => p.x === x);
  if (generic) return generic;
  const alias = ctx.cls && aliasOf(ctx.cls, x);
  if (alias) return alias;
  if (word === 'mixed') return isClass(x, ctx) ? classNamed(x, ctx) : null;
  if (ARRAYS.has(word) && !(word === 'list' && !args.length && isClass(x, ctx))) {
    const all = args.map(inner);
    return array(all.at(-1) ?? null, all.length > 1 ? all[0] : null);
  }
  if (WORDS.has(word) && !(MAY_BE_CLASS.test(word) && isClass(x, ctx))) return one(WORDS.get(word));
  if (CLASS_NAMES.has(word)) return nameOf(args.length ? inner(args[0]) : null);
  if (word === 'callable' || word === 'pure-callable') return called([], null);
  if (word === 'value-of' || word === 'key-of') return null;
  if (word === 'new' || word === 'template-type') return null;
  const type = classNamed(x, ctx);
  if (!type || !args.length) return type;
  const all = args.map(inner);
  // Collection<Shop> is short for Collection<int, Shop> where a class takes a key and a value.
  const most = type.d ? type.d.params.length : HOLDS.get(type.x) === 1 ? 2 : 1;
  return { ...type, args: most === 2 && all.length === 1 ? [null, all[0]] : all };
}
const isClass = (x, ctx) => ctx.program.classes.has(ctx.section.fullName(x).toLowerCase());

/** @phpstan-type Order array{shop: Shop}, and the same from another class */
function aliasOf(cls, x, depth = 0) {
  cls.aliases ||= new Map();
  if (cls.aliases.has(x)) return cls.aliases.get(x);
  cls.aliases.set(x, null);
  let type = null;
  for (const said of cls.tags.get('type') || []) {
    const m = /^([\w\x80-\uffff]+)\s*=?\s*/.exec(said);
    if (m?.[1] === x) type = typeOfDoc(typeAt(said.slice(m[0].length)).type, cls.ctx);
  }
  for (const said of cls.tags.get('import-type') || []) {
    const [, theirs, from, ours] = /^([\w\x80-\uffff]+)\s+from\s+([\\\w\x80-\uffff]+)(?:\s+as\s+([\w\x80-\uffff]+))?/.exec(said) || []; // prettier-ignore
    if (!theirs || (ours || theirs) !== x || depth > 10) continue;
    const other = classNamed(from, cls.ctx)?.d;
    if (other) type = aliasOf(other, theirs, depth + 1);
  }
  cls.aliases.set(x, type);
  return type;
}

/** What one gets when going through a value with foreach. */
export function elementOf(t, depth = 0) {
  if (!t || depth > 5) return null;
  if (t.k === 'arr') return t.of;
  if (t.k === 'or') {
    const all = t.all.filter((u) => u !== NULL && u.k !== 'none' && !(u.k === 'one' && u.x === 'false'));
    return all.length ? either(all.map((u) => elementOf(u, depth + 1))) : null;
  }
  if (t.k === 'and') return t.all.map((u) => elementOf(u, depth + 1)).find(Boolean) || null;
  if (t.k === 'par') return elementOf(t.limit, depth + 1);
  if (t.k !== 'obj') return t.k === 'none' ? NONE : null;
  if (t.of) return t.of;
  if (!t.d) return HOLDS.has(t.x) ? (t.args[HOLDS.get(t.x)] ?? t.args[0] ?? null) : (t.args.at(-1) ?? null);
  // @implements IteratorAggregate<int, Shop>, or a getIterator() or current() that says it
  for (const [key, args] of t.d.kin())
    if (HOLDS.has(key) && args.length) {
      const type = argsAs(t, key)[HOLDS.get(key)] ?? argsAs(t, key)[0];
      if (type) return type;
    }
  for (const name of ['getiterator', 'current']) {
    const hit = t.d.find('methods', name);
    if (!hit?.m) continue;
    const type = put(hit.m.gives, bindings(hit.m.of, hit.args.map((a) => put(a, bindings(t.d, t.args)))), t); // prettier-ignore
    const of = name === 'current' ? type : elementOf(type, depth + 1);
    if (of) return of;
  }
  return null;
}
