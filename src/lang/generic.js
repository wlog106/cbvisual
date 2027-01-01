// Every language except Go. Each file is walked once with a scope chain; names that cannot be
// settled inside the file are queued as "wants" and resolved once all files have been read.
// The rule throughout: a missing arrow is better than a wrong one.
import { countErrors, parse } from '../parse.js';
import { Branches, hideMacroWords, joinStatements, macrosDefinedIn, plainDefines, plainTemplates } from './preprocessor.js';
import { codeOf, isComponent } from './component.js';
import { World } from './resolve.js';
import { FAMILY } from './walk.js';
import { walkC } from './c.js';
import { walkPython } from './python.js';
import { walkJavascript } from './javascript.js';
import { walkRust } from './rust.js';
import { walkJava } from './java.js';
import { parseShell, walkBash } from './bash.js';

const WALK = {
  __proto__: null,
  c: walkC,
  py: walkPython,
  js: walkJavascript,
  rs: walkRust,
  java: walkJava,
  sh: walkBash,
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

/** C and C++ need some help: without a preprocessor the parser meets much that is not in the language. */
function parseC(f, world, ctx) {
  const isCpp = f.lang === 'cpp';
  const note = (name, s) => ctx.want({ s, e: s + name.length }, undefined, name);
  const always = []; // names that the tree will not have, though they are used
  const joined = plainDefines(joinStatements(f, world.branches, world.defined, note));
  const src = hideMacroWords(joined, world.defined, note, { isCpp, hidden: always });
  // Where the parser fails, it may do better on a text that hides more, or less. What it makes of a
  // long file that it cannot read as a whole is a matter of luck.
  let best = parse(f.lang, src);
  let least = isCpp ? countErrors(best) : 0;
  let seen = []; // the names in what is hidden for the tree that is taken
  const tries = [
    (hidden) => plainTemplates(src, hidden),
    () => (best.t === 'ERROR' ? hideMacroWords(joined, world.defined, () => {}, { isCpp, withOperators: true }) : src),
  ];
  for (const make of tries) {
    const hidden = [];
    const text = least ? make(hidden) : src;
    if (text === src) continue;
    const tree = parse(f.lang, text);
    const errors = countErrors(tree);
    if (errors < least) [best, least, seen] = [tree, errors, hidden];
  }
  f.hidden = [...always, ...seen];
  return best;
}

export function analyseGeneric(table) {
  const files = table.files.filter((f) => WALK[FAMILY[f.lang]]);
  const world = new World(table, files);
  const inC = files.filter((f) => FAMILY[f.lang] === 'c');
  world.branches = new Branches(inC);
  world.defined = macrosDefinedIn(inC, world.branches);
  for (const f of files) {
    const ctx = new Ctx(table, world, f);
    const family = FAMILY[f.lang];
    table.guard(f, () => {
      if (family === 'c') WALK[family](parseC(f, world, ctx), ctx);
      else if (family === 'sh') WALK[family](parseShell(f), ctx);
      else {
        if (isComponent(f)) ctx.code = codeOf(f);
        WALK[family](parse(f.dialect || f.lang, ctx.code), ctx);
      }
      for (const [s, written, name] of f.aliases || []) ctx.want({ s, e: s + written.length }, undefined, name);
    });
  }
  world.link();
}

/** Does #[cfg(miri)] or the like stand before a definition? */
function isForTools(node, x) {
  const all = node.p?.k || [];
  for (const n of all.slice(0, Math.max(0, all.indexOf(node))).reverse()) {
    if (!/attribute|comment/.test(n.t)) return false;
    if (/^#\[cfg\((miri|loom|kani|test|doc|docsrs|fuzzing)\)\]/.test(x.text(n))) return true;
  }
  return false;
}

class Ctx {
  constructor(table, world, f) {
    Object.assign(this, { table, world, f, code: f.src, from: -1, cls: null, scope: new Scope(null), space: null });
    f.top = new Map(); // name -> symbol id at file level
    f.types = new Map(); // the same for types only: in C, `struct ring` and a function `ring` may both exist
    f.defs = new Map(); // in C: name -> all its definitions, in the order of the file
    f.overloads = new Map(); // "Type.method", or ".function" -> [{ id, least, most }] numbers of arguments
    f.sameAs = new Map(); // type -> the type that it is another name for
    f.used = new Map(); // C++: using a::Foo makes Foo the one of a
    f.library = new Set(); // names taken from the standard library: using std::swap
    f.unclear = new Set(); // 'Type.method' written several times, for several traits
    f.rare = new Set(); // Rust: definitions that only a tool sees, #[cfg(miri)]
    f.impls = new Map(); // Rust: 'Type.method' -> [{ id, type, s, e }] the impl blocks that have one
    f.gives = new Map(); // Java: id of a method -> what it returns
    f.privates = new Set(); // Java: 'Type.field' that no class inherits
    f.forPackage = new Set(); // Java: classes that only their package sees
    f.forms = new Map(); // Java: enum or record -> what each of them is by itself
    f.baseIn = new Map(); // Java: name of a base -> the classes around those that extend it
    f.objects = new Set(); // Java: constants that no `case` can name, for they are neither numbers nor text
    f.ownFields = new Set(); // 'Type.field'
    f.fields = new Set(); // names of fields that classes of this file declare
    f.byThisOnly = new Set(); // types whose members nothing reaches but `this`, a template, or what imports them
    f.parts = new Map(); // export default { go: run }: go -> run
    f.members = new Map(); // type name -> Map(member -> symbol id)
    f.ofClasses = new Set(); // ids of static methods
    f.statics = new Map(); // Type.member -> symbol id, where the type has a member of its objects by that name too
    f.fieldTypes = new Map(); // "Type.field", or ".variable" -> its type, in the form of World.typeOf
    f.assigned = new Set(); // those of them that are known from `this.field = value` alone
    f.returns = new Map(); // "Type.method", or ".function" -> what it returns
    f.spaces = []; // modules and namespaces written inside the file: { name, top, up }
    f.bind = new Map(); // imported name -> { spec, name }  (name null = the module itself)
    f.star = []; // wildcard imports / includes
    f.priv = new Set(); // names not visible outside the file
    f.bases = new Map(); // type -> base type names
    f.wants = [];
    f.spaceAlias = new Map(); // C++: namespace fs = std::filesystem
    f.friends = []; // C++: functions that a class defines as its friends: { id, name, cls }
  }
  text(n) {
    return n ? this.code.slice(n.s, n.e) : '';
  }
  def(name, kind, node, nameNode, owner = null) {
    const { top } = this.f;
    const id = this.table.def(this.f, name, kind, node, nameNode, owner ? (top.get(owner) ?? -1) : -1);
    this.table.syms[id].space = this.space?.path || '';
    // Of several definitions the last one counts, but in Rust they are for different #[cfg]:
    // there the first, unless it is for a tool such as miri.
    if (this.f.lang === 'rust' && isForTools(node, this)) this.f.rare.add(id);
    const isRare = (other) => this.f.rare.has(other) && !this.f.rare.has(id);
    const replaces = kind !== 'proto' && this.f.lang !== 'rust';
    if (owner) {
      this.member(owner, this.f.lang === 'java' && kind === 'method' ? `${name}()` : name, id);
      this.table.syms[id].recv = owner;
    } else if (this.space) {
      if (replaces || !this.space.top.has(name) || isRare(this.space.top.get(name))) this.space.top.set(name, id);
      if (!top.has(name)) top.set(name, id); // never in place of what the file itself defines
    } else if (replaces || !top.has(name) || this.isInner(top.get(name)) || isRare(top.get(name))) top.set(name, id);
    return id;
  }
  /** Is this symbol known from inside a module of the file only? */
  isInner(id) {
    const { name } = this.table.syms[id];
    return this.f.spaces.some((s) => s.top.get(name) === id);
  }
  /** Read a module or namespace that is written inside the file. */
  inSpace(name, fn) {
    const path = [this.space?.path, name].filter(Boolean).join('::');
    this.space = { name, path, top: new Map(), up: this.space };
    this.f.spaces.push(this.space);
    fn();
    this.space = this.space.up;
  }
  /** `id` belongs to the class itself, and its objects have another member of that name. */
  apart(owner, name, id) {
    this.f.statics.set(`${owner}.${name}`, id);
    const m = this.f.members.get(owner);
    if (m.get(name) === id) m.delete(name);
  }
  member(owner, name, id) {
    if (!this.f.members.has(owner)) this.f.members.set(owner, new Map());
    const m = this.f.members.get(owner);
    if (!m.has(name) || (this.f.rare.has(m.get(name)) && !this.f.rare.has(id))) m.set(name, id);
  }
  /** q: undefined for a bare name, {type}, {ns}, {any: true} for a member access,
   * {types} for a name that one of several classes may own, {tag: true} for a type. */
  want(node, q, name = this.text(node), args = undefined, given = undefined) {
    this.f.wants.push({ node, name, q, from: this.from, args, space: this.space, types: given });
  }
  /** Remember how many arguments a method or function takes, to tell overloads apart. */
  overload(owner, name, id, least, most) {
    const key = `${owner || ''}.${name}`;
    if (!this.f.overloads.has(key)) this.f.overloads.set(key, []);
    const one = { id, least, most };
    this.f.overloads.get(key).push(one);
    return one;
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
  /** A use of a bare identifier: skip it when it is a local, unless that was { use: { q, name } }. */
  use(node) {
    const known = this.scope.get(this.text(node));
    if (known === undefined) this.want(node);
    else if (known?.use) this.want(node, known.use.q, known.use.name); // local, but it stands for something else
  }
  typeOf(name) {
    const t = this.scope.get(name);
    return t === undefined ? undefined : t;
  }
}
