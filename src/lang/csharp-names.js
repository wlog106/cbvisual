// What the C# files of a repository declare, and what a name means at one place in them: types by namespace,
// by nesting and by `using`, and the members that a type has from those above it.
import { field, parse } from '../parse.js';
import { assemblyOf, choose, friendsOf, projectFiles, reachOf, sharedIn, symbolsFor, usingsIn } from './csharp-if.js';
import { mend, regroup } from './csharp-mend.js';
import { isKnownMember, libraryOf, spacesWith } from './csharp-library.js';
import { SKIP, common, each, found } from './walk.js';
import { defOf, isInterface, maybe, same, simple, surely } from './csharp-types.js';

const GENERATED = 2; // as in scan.js
const MOST_ABOVE = 200; // types that one type builds on

/** Everything that the files declare, and how names lead to it. */
export class Program {
  constructor(table, files) {
    this.table = table;
    this.values = new Map(); // name -> [what `extension(Shop shop) { }` adds that is no method]
    this.spaces = new Map(); // namespace -> Map(name -> [type])
    this.extensions = new Map(); // name -> [method with a `this` parameter]
    this.global = new Map(); // folder of a project -> what its `global using` lines say
    this.types = [];
    this.projects = table.manifests
      .filter((f) => /\.(cs|vb|fs)proj$/.test(f.path))
      .map((f) => f.dir)
      .sort((a, b) => b.length - a.length);
    this.files = projectFiles(table.manifests);
    this.symbols = symbolsFor(this.files);
    this.unused = new Set();
    this.homes = new Map(); // file -> the folders of all projects that it is a part of
    for (const f of files) {
      f.project = this.projects.find((d) => !d || f.path.startsWith(`${d}/`)) ?? '';
      this.homes.set(f, [f.project]);
    }
    this.all = files;
    this.share(files);
    this.spare = new Set(files.filter((f) => this.isSpare(f)));
    this.reached = new Map(); // two files' homes -> may the one use what is in the other?
  }
  /** <Compile Include="..\Shared\*.cs" />: a file may be a part of several projects. */
  share(files) {
    const byPath = new Map(files.map((f) => [f.path, f]));
    for (const dir of new Set(this.files.filter((f) => f.isProject).map((f) => f.dir))) {
      const { added, left } = sharedIn(this.files, dir, [...byPath.keys()]);
      for (const at of added) {
        const f = byPath.get(at);
        if (!this.homes.get(f).includes(dir)) this.homes.get(f).push(dir);
      }
      // Left out of the only project that could have it: nobody builds it.
      for (const at of left) {
        const f = byPath.get(at);
        if (f.project === dir && this.homes.get(f).length === 1 && !added.has(at)) this.unused.add(f);
      }
    }
    // What belongs to nobody by its place belongs to the first that takes it.
    for (const f of files) if (this.isSpare(f) && this.homes.get(f).length > 1) (f.project = this.homes.get(f)[1]), (f.isTaken = true); // prettier-ignore
  }
  read(f) {
    const src = mend(choose(f.src, this.symbols(f)));
    return regroup(parse('csharp', src), src);
  }
  space(name) {
    if (!this.spaces.has(name)) {
      this.spaces.set(name, new Map());
      if (name.includes('.')) this.space(name.slice(0, name.lastIndexOf('.')));
    }
    return this.spaces.get(name);
  }
  globalOf(f) {
    if (!this.global.has(f.project)) {
      const { usings, statics } = usingsIn(this.files, f.project);
      this.global.set(f.project, { usings, aliases: new Map(), statics: statics.map((full) => ({ full })) });
    }
    return this.global.get(f.project);
  }

  /** Parts of .NET that are written out for older versions of it, and belong to no project by their place. */
  isSpare(f) {
    if (this.spare) return this.spare.has(f);
    return this.projects.length > 0 && !f.isTaken && !this.projects.some((d) => !d || f.path.startsWith(`${d}/`));
  }
  /** Is it built by no project? */
  isLoose(f) {
    return this.unused.has(f) || this.isSpare(f);
  }
  /** May code in one file use what is in another, going by the projects that they are in? */
  reaches(f, other) {
    if (f.project === other.project || this.isSpare(other)) return true;
    this.reach ||= reachOf(this.files);
    const [from, to] = [this.homes.get(f), this.homes.get(other)];
    const key = `${from.join('\n')}\0${to.join('\n')}`;
    if (!this.reached.has(key)) this.reached.set(key, from.some((p) => to.some((q) => p === q || this.reach(p).has(q)))); // prettier-ignore
    return this.reached.get(key);
  }
  /** May it use what is `internal` there? */
  isFriend(f, other) {
    if (f.project === other.project || this.isSpare(other)) return true;
    const [from, to] = [this.homes.get(f), this.homes.get(other)];
    return from.some((p) =>
      to.some((q) => p === q || this.friends(q).has(assemblyOf(this.files, p)) || this.friends(q).isAnyone),
    );
  }
  friends(dir) {
    this.friendsAt ||= new Map();
    if (!this.friendsAt.has(dir)) {
      const sources = this.all.filter((f) => f.project === dir && f.src.includes('InternalsVisibleTo')).map((f) => f.src);
      const all = friendsOf(this.files, dir, sources);
      all.isAnyone = [...all].some((name) => name.includes('$(')); // it is worked out by the build
      this.friendsAt.set(dir, all);
    }
    return this.friendsAt.get(dir);
  }
  /** May code at a place use what a type has under this access? */
  isOpenTo(ctx, { access, of, file }) {
    if (!access || access === 'public') return true;
    if (access === 'file') return file === ctx.f;
    if (/internal/.test(access) && file.path && this.isFriend(ctx.f, file)) return true;
    if (access === 'internal' || (access === 'private protected' && !this.isFriend(ctx.f, file))) return false;
    for (let c = ctx; c; c = c.up) {
      if (!c.type) continue;
      if (c.type === of) return true;
      if (access !== 'private' && this.above(selfOf(c.type)).some((x) => defOf(x) === of)) return true;
    }
    return false;
  }

  /** Which of several types with one name: those with as many type parameters, and the nearest. */
  nearest(list, arity, ctx) {
    const { f } = ctx;
    let all = (list || []).filter((t) => t.arity === arity && !t.isSpare);
    if (all.length)
      all = all.filter((t) => this.reaches(f, t.file) && this.isOpenTo(ctx, { access: t.access, of: t.outer, file: t.file }));
    // What no project has may be there for anybody, but what one has goes first.
    if (all.length > 1 && all.some((t) => !this.isLoose(t.file))) all = all.filter((t) => !this.isLoose(t.file));
    if (all.length > 1 && all.some((t) => t.access === 'file')) all = all.filter((t) => t.access === 'file');
    if (all.length > 1) {
      const own = all.filter((t) => t.project === f.project);
      // A file may be a part of two projects that have a copy each: what its own project sees goes first.
      const seen = own.length ? own : all.filter((t) => this.reach?.(f.project).has(t.file.project));
      if (seen.length) all = seen;
      if (all.length > 1 && !own.length) {
        const best = Math.max(...all.map((t) => common(t.file.path, f.path)));
        all = all.filter((t) => common(t.file.path, f.path) === best);
      }
    }
    return all.length === 1 ? all[0] : null;
  }

  link() {
    const { table } = this;
    for (const t of this.types) table.guard(t.file, () => this.linkType(t));
    this.linkSpaces();
    for (const t of this.types) table.guard(t.file, () => this.inheritLimits(t));
  }
  linkType(t) {
    const { table } = this;
    {
      // A type in several parts is known by the one in the file of its name.
      t.parts.sort(
        (a, b) => farFrom(a, t) - farFrom(b, t) || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.at - b.at),
      );
      t.sym = t.parts[0].sym;
      t.file = t.parts[0].file;
      if (t.parts.length > 1) table.parts.push(t.parts.map((p) => p.sym));
      t.isSpare = this.isSpare(t.file) && /^System\b/.test(spaceOf(t));
      for (const part of t.parts) for (const s of part.inner) table.syms[s].parent = part.sym;
      for (const [name, list] of t.members)
        // partial void Done(int a); and partial void Done(int a) { } are one.
        if (list.some((m) => m.isPromise)) t.members.set(name, list.filter((m) => !m.isPromise || !list.some((o) => !o.isPromise && isAlike(o, m)))); // prettier-ignore
      for (const list of t.members.values())
        for (const m of list) {
          if (!m.isExtension) continue;
          if (!this.extensions.has(m.name)) this.extensions.set(m.name, []);
          this.extensions.get(m.name).push(m);
        }
    }
  }
  linkSpaces() {
    for (const list of this.extensions.values()) list.sort(byPlace);
    this.spaceHomes = new Map(); // namespace -> the files that have a type in it or in one inside it
    for (const t of this.types) {
      if (t.outer) continue;
      for (let at = spaceOf(t); at; at = at.includes('.') ? at.slice(0, at.lastIndexOf('.')) : '') {
        if (!this.spaceHomes.has(at)) this.spaceHomes.set(at, new Map());
        this.spaceHomes.get(at).set(t.file.project, t.file);
      }
    }
  }
  /** What takes the place of a method, or of one of an interface, has its limits without saying so. */
  inheritLimits(t) {
    for (const [name, list] of t.members)
      for (const m of list) {
        const isExplicit = name.includes('.') && name !== '.ctor';
        if (!m.generic?.length || !(m.isOverride || isExplicit) || m.limits.size) continue;
        const own = name.slice(name.lastIndexOf('.') + 1);
        for (const on of this.above(selfOf(t)).slice(1)) {
          const alike = (o) => o !== m && o.generic?.length === m.generic.length && o.params.length === m.params.length;
          const o = on.d?.members.get(own)?.find(alike);
          if (!o || (o.isOverride && !o.limits.size)) continue;
          const known = bindings(on);
          o.generic.forEach((g, i) => known.set(g, { p: m.generic[i] }));
          const mine = (g) => m.generic[o.generic.indexOf(g)];
          for (const [g, all] of o.limits) m.limits.set(mine(g), () => all().map((l) => put(l, known)));
          for (const kind of ['structs', 'classes', 'free']) if (o.limits[kind]) m.limits[kind] = new Set([...o.limits[kind]].map(mine)); // prettier-ignore
          break;
        }
      }
  }
  /** Is there such a namespace, as far as a file can see? */
  isSpaceFor(name, f) {
    return (
      this.spaces.has(name) &&
      (!this.spaceHomes || [...(this.spaceHomes.get(name)?.values() || [])].some((x) => this.reaches(f, x)))
    );
  }

  /** Has any type of the repository a method of that name, other than an extension? */
  isMember(name) {
    this.names ||= new Set(
      this.types.flatMap((t) => [...t.members].filter(([, list]) => list.some((m) => !m.isExtension)).map(([n]) => n)),
    );
    return this.names.has(name) || isKnownMember(name);
  }

  /** Is an extension the only thing of its name, and the name not one that others are likely to have too? */
  isOnly(m) {
    return this.extensions.get(m.name).length === 1 && !this.isMember(m.name) && m.name.length > 5 && /[a-z][A-Z]/.test(m.name);
  }

  /** What a type extends or implements, as types. */
  basesOf(t) {
    if (!t.bases) {
      this.finding = (this.finding || 0) + 1;
      t.bases = []; // while it is being found out: class A : A.B
      t.bases = t.parts.flatMap((p) => p.bases.map((n) => typeOf(this, n, p.head))).filter(Boolean);
      if (t.kind === 'enum') t.bases = [simple('Enum')];
      if (t.kind === 'delegate') t.bases = [simple('Delegate')];
      // The class that it extends comes first, in whichever part of it that stands.
      t.bases.sort((a, b) => isInterface(a) - isInterface(b));
      this.finding--;
    }
    return t.bases;
  }
  /** The type itself and everything above it: [type, its arguments put in]. */
  above(type) {
    // The same is asked very often of what has no parts: string, a class of the repository.
    const def = type?.args?.length || type?.outer ? null : defOf(type);
    if (def?.isAbove && !this.finding) return [type, ...def.isAbove];
    const all = this.lookAbove(type);
    if (def && !this.finding) def.isAbove = all.slice(1);
    return all;
  }
  lookAbove(type) {
    const out = [];
    const seen = new Set();
    const next = [type]; // a list, for a function that calls itself runs out of stack before a silly file runs out of classes
    while (next.length && out.length < MOST_ABOVE) {
      const x = next.pop();
      const def = defOf(x);
      // An interface may be there for several types: IEquatable<int> and IEquatable<string>.
      if (!x || (def && seen.has(def) && (!def.isOutside || out.some((o) => same(o, x))))) continue;
      out.push(x);
      if (!def) continue;
      seen.add(def);
      const known = bindings(x);
      for (const b of (x.d ? this.basesOf(x.d) : def.bases).toReversed()) next.push(put(b, known));
    }
    return out;
  }
  /** Is a type above it of which only the name is known, so that it may have more members than one can see? */
  isOpen(type) {
    return this.above(type).some((b) => !defOf(b));
  }
  /** The types that have the members of one, with how far away each is: for an interface there may be several ways. */
  owners(type) {
    const def = defOf(type);
    const above = this.above(type);
    if (def?.kind !== 'interface')
      return above.filter((on) => defOf(on) && defOf(on).kind !== 'interface').map((on, depth) => ({ on, depth }));
    const far = new Map(above.filter(defOf).map((on) => [defOf(on), 0]));
    for (let isDone = false, i = 0; !isDone && i < far.size; i++) {
      isDone = true;
      for (const on of above)
        for (const b of defOf(on) ? (on.d ? this.basesOf(on.d) : defOf(on).bases) : []) {
          const least = far.get(defOf(on)) + 1;
          if (defOf(b) && far.get(defOf(b)) < least) (far.set(defOf(b), least), (isDone = false));
        }
    }
    return above.filter(defOf).map((on) => ({ on, depth: far.get(defOf(on)) })).sort((a, b) => a.depth - b.depth); // prettier-ignore
  }
  /**
   * Members of that name, from the nearest type on: [{ m, on, depth }]. What a class has from its interfaces is
   * reached through these only. `isCall`: something that cannot be called is passed over. `ctx`: seen from where.
   */
  members(type, name, isCall = false, ctx = null) {
    const hits = [];
    const isFit = (m) => (!isCall || m.kind === 'method' || isCallable(m.type())) && (!ctx || this.isOpenTo(ctx, m));
    const add = (on, depth, list) => {
      const own = list.filter(isFit);
      const fresh = own.filter((m) => !hits.some((x) => (x.depth < depth || x.on === on) && overrides(x, { m, on })));
      for (const x of hits) if (x.m.isOverride && own.some((m) => overrides(x, { m, on }))) Object.assign(x, { depth, isFrom: true }); // prettier-ignore
      if (!fresh.length) return true;
      // A field or property hides everything that is further up; methods add up.
      if (fresh[0].kind !== 'method') {
        if (!hits.length) hits.push({ m: fresh.sort(byPlace)[0], on, depth });
        return false;
      }
      for (const m of fresh) if (m.kind === 'method') hits.push({ m, on, depth });
      return true;
    };
    for (const { on, depth } of this.owners(type)) {
      const list = defOf(on).members.get(name);
      if (list && !add(on, depth, list)) return hits;
    }
    // Everything is an object.
    const own = type.x === 'object' ? null : libraryOf(OBJECT).members.get(name);
    if (own) add(OBJECT, MOST_ABOVE, own);
    // What stands in for a method that is not known here is as far away as that must be.
    const far = Math.max(...hits.map((x) => x.depth));
    for (const x of hits) if (x.m.isOverride && !x.isFrom && this.isOpenAbove(x.on)) x.depth = far;
    return hits;
  }
  isOpenAbove(on) {
    return this.above(on).some((b) => !b.d && b.x !== 'object');
  }
  /** A type inside a type: { d, outer }. What an interface has inside belongs to it alone. */
  nested(type, name, arity, ctx) {
    for (const on of this.above(type)) {
      if (!on.d || (on.d.kind === 'interface' && type.d?.kind !== 'interface')) continue;
      const d = this.nearest(on.d.nested.get(name), arity, ctx);
      if (d) return { d, outer: on };
    }
    return null;
  }

  /** What builds on what: the types, and the methods that stand in for others. */
  family() {
    for (const t of this.types) this.table.guard(t.file, () => this.familyOf(t));
  }
  familyOf(t) {
    const { kin } = this.table;
    for (const b of this.basesOf(t)) if (b.d && b.d !== t) kin.push([t.sym, b.d.sym]);
    const self = selfOf(t);
    const up = this.above(self).filter((x) => x.d && x.d !== t);
    for (const [name, list] of t.members) {
      const mine = list.filter((m) => found(m.sym) && m.kind !== 'const');
      if (!mine.length) continue;
      for (const x of up) {
        const theirs = Map.groupBy(
          (x.d.members.get(name) || []).filter((o) => found(o.sym)),
          (o) => o.params?.length,
        );
        for (const m of mine) {
          const hit = theirs.get(m.params?.length)?.find((o) => overrides({ m, on: self }, { m: o, on: x }));
          if (hit?.kind === m.kind) kin.push([m.sym, hit.sym]);
        }
      }
    }
  }
}

/** How far a file is from the one that a class is looked for in: Order.cs, Order.Rules.cs, Rules.cs, Order.Generated.cs. */
function farFrom(part, t) {
  const [first, ...more] = part.file.path
    .split('/')
    .pop()
    .replace(/\.cs$/i, '')
    .split(/[.`{<]/);
  if (part.file.cls === GENERATED || /generated|designer/i.test(more.join('.'))) return 3;
  return first !== t.name ? 2 : more.length ? 1 : 0;
}
/** A property that holds no function is not what `Count()` calls. */
const isCallable = (type) => !type || Boolean(type.p) || !defOf(type) || defOf(type).kind === 'delegate';
const OBJECT = simple('object');
const byPlace = (a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.at - b.at);

/** Do two methods take the same? A field, which in broken code can have the name of one, takes nothing. */
const isAlike = ({ params: a, generic: x }, { params: b, generic: y }) =>
  Boolean(a && b) && a.length === b.length && x.length === y.length && a.every((p, i) => same(p.type(), b[i].type()));
/** Does a member take the place of another that is further up? Both are given as { m, on }. */
function overrides(a, b) {
  if (a.m.kind !== b.m.kind) return false;
  if (a.m.kind !== 'method') return true;
  if (a.m.params.length !== b.m.params.length || a.m.generic.length !== b.m.generic.length) return false;
  const [x, y] = [a, b].map(({ m, on }) => {
    const known = bindings(on);
    m.generic.forEach((g, i) => known.set(g, { p: `#${i}` }));
    // Transaction? and Transaction: of a type that nobody knows it is not said whether that is another one.
    return m.params
      .map((p) => put(p.type(), known))
      .map((type) => (type?.maybe && !type.p && !defOf(type) ? surely(type) : type));
  });
  return x.every((type, i) => (type && y[i] ? same(type, y[i]) : a.m.isOverride || type === y[i]));
}

/** A type as seen from inside: its parameters stand for themselves. */
export const selfOf = (t) => ({ d: t, args: t.params.map((p) => ({ p })), ...(t.outer ? { outer: selfOf(t.outer) } : {}) });
/** What its type parameters stand for, and those of the types around it. */
export function bindings(type) {
  const known = type.outer ? bindings(type.outer) : new Map();
  const params = defOf(type)?.params || [];
  for (const [i, p] of params.entries()) known.set(p, type.args?.[i]);
  return known;
}
/** Put what is known in the place of type parameters. */
export function put(type, known) {
  if (!type || !known.size) return type;
  if (type.p) {
    const to = known.has(type.p) ? known.get(type.p) || null : type;
    return type.maybe && to !== type ? maybe(to, true) : to;
  }
  if (!type.args?.length && !type.outer) return type;
  const outer = type.outer && put(type.outer, known);
  return { ...type, args: (type.args || []).map((a) => put(a, known)), ...(outer ? { outer } : {}) };
}

/** What one gets when going through something one by one. */
export function elementOf(type, program) {
  for (const t of type ? program.above(type) : []) {
    if (/^(\[\]|\[,\]|I(Async)?Enumer(able|ator)|ConfiguredCancelableAsyncEnumerable|(ReadOnly)?Span|DbSet)$/.test(t.x || '') && t.args.length) return t.args[0]; // prettier-ignore
    // foreach asks for the method, whether or not there is an interface that has it.
    const own = (t.d?.members.get('GetEnumerator') || t.d?.members.get('GetAsyncEnumerator'))?.find((m) => m.params?.every((p) => p.isOptional)); // prettier-ignore
    let gives = own && put(own.type(), bindings(t));
    if (!gives) continue;
    if (/Enumerator$/.test(gives.x || '')) return gives.args.length === 1 ? gives.args[0] : elementOf(gives.outer, program);
    if (gives.d?.outer === t.d) gives = { ...gives, outer: t };
    const [current] = gives.d ? program.members(gives, 'Current') : [];
    const of = current && put(current.m.type(), bindings(current.on));
    if (of) return of;
  }
  return null;
}

/**
 * The type that a piece of syntax names, seen from a place. `note` hears of every name in it: (node, type).
 * With `asNs` it may be a namespace as well, { ns }.
 */
export function typeOf(program, n, ctx, note = null, asNs = false) {
  if (!n) return null;
  const { f } = ctx;
  const text = (x) => f.src.slice(x.s, x.e).replace(/^@/, '');
  const inner = (x) => typeOf(program, x, ctx, note);
  const argsOf = (list) => (list ? list.k.filter((k) => !SKIP.has(k.t)).map(inner) : []);
  const arityOf = (list) => list.k.length || f.src.slice(list.s, list.e).split(',').length;
  /** A simple name, with or without type parameters: a type, or { ns } where a namespace will do. */
  const named = (x, maySpace = false) => {
    const [id, list] = x.t === 'generic_name' ? x.k : [x];
    const type = lookName(program, text(id), list ? arityOf(list) : 0, ctx, maySpace);
    if (type?.d) note?.(id, type.d);
    if (!list) return type;
    const args = argsOf(list);
    return type && type.ns === undefined ? withArgs(type, args) : type;
  };
  /** Outer.Inner or Space.Type: { ns } or a type. */
  const head = (x) => {
    if (x.t === 'alias_qualified_name') return { ns: text(field(x, 'name')), isGlobal: true };
    if (x.t === 'qualified_name') return step(x);
    return x.t === 'identifier' || x.t === 'generic_name' ? named(x, true) : inner(x);
  };
  const step = (x) => {
    const q = head(field(x, 'qualifier'));
    const name = field(x, 'name');
    const id = name.t === 'generic_name' ? name.k[0] : name;
    const args = name.t === 'generic_name' ? argsOf(name.k[1]) : [];
    const arity = name.t === 'generic_name' ? arityOf(name.k[1]) : 0;
    if (q?.ns !== undefined) {
      const full = q.ns ? `${q.ns}.${text(id)}` : text(id);
      const d = program.nearest(program.spaces.get(q.ns)?.get(text(id)), arity, ctx);
      if (d) return (note?.(id, d), { d, args });
      return program.spaces.has(full) ? { ns: full } : outsideIn(q.ns, text(id), args);
    }
    const hit = q?.d && program.nested(q, text(id), arity, ctx);
    if (hit) return (note?.(id, hit.d), withArgs(hit, args));
    if (q?.d) return null;
    const type = outsideIn(q?.x, text(id), args);
    return q?.args?.length ? { ...type, outer: q } : type; // List<T>.Enumerator
  };
  if (asNs) return head(n);
  switch (n.t) {
    case 'identifier':
      return text(n) === 'dynamic' ? null : named(n);
    case 'generic_name':
      return named(n);
    case 'qualified_name': {
      const type = step(n);
      return type?.ns === undefined ? type : null;
    }
    case 'alias_qualified_name': {
      // global::Shop
      const id = field(n, 'name');
      const d = id && program.nearest(program.spaces.get('')?.get(text(id)), 0, ctx);
      return d ? (note?.(id, d), { d, args: [] }) : lookName(program, text(id), 0, ctx);
    }
    case 'predefined_type':
      return simple(text(n));
    case 'nullable_type': {
      const type = inner(field(n, 'type') || n.k[0]);
      return maybe(type, Boolean(type?.p) && holdsValue(type.p, ctx));
    }
    case 'ref_type':
    case 'scoped_type':
      return inner(field(n, 'type') || n.k[0]);
    case 'array_type':
      if (text(field(n, 'rank') || n).includes(',')) return simple('[,]', [inner(field(n, 'type'))]);
      return simple('[]', [inner(field(n, 'type'))]);
    case 'pointer_type':
      return simple('*', [inner(field(n, 'type'))]);
    case 'function_pointer_type':
      return simple('fn*', n.k.filter((k) => k.t === 'function_pointer_parameter' || k.f === 'returns').map((k) => inner(field(k, 'type') || k))); // prettier-ignore
    case 'tuple_type':
      return { ...simple('(,)', n.k.map((e) => inner(field(e, 'type')))), names: n.k.map((e) => (field(e, 'name') ? text(field(e, 'name')) : null)) }; // prettier-ignore
    case 'implicit_type':
      return null;
    default:
      each(n, (k) => !SKIP.has(k.t) && /type|name|identifier/.test(k.t) && inner(k));
      return null;
  }
}

/** The same type with other arguments. */
const withArgs = (type, args) =>
  type.d
    ? { ...type, args }
    : type.x === 'Nullable' && args.length === 1
      ? maybe(args[0], true)
      : { x: type.x, args, space: type.space, isStrange: type.isStrange };
/** IO.Stream: what comes before the dot may be the last part of a namespace, or anything else that is not known. */
const outsideIn = (space, name, args) => {
  const type = simple(name, args);
  const all = spacesWith(name, args.length);
  type.space = all.find((s) => s === space || s.endsWith(`.${space}`));
  type.isStrange = all.length > 0 && !type.space;
  return type;
};

/**
 * What a simple name means at a place, from the inside out: { d } of the repository, { p } a parameter, { x } from
 * elsewhere, or, if that may be, a namespace { ns }.
 */
export function lookName(program, name, arity, ctx, asNs = false) {
  let isForeign = false; // is there a `using` of something that is not known here?
  for (let c = ctx; c; c = c.up) {
    if (!arity && c.generic?.includes(name)) return { p: name };
    if (c.type) {
      const hit = program.nested(selfOf(c.type), name, arity, ctx);
      if (hit) return { ...hit, args: c.type === hit.d ? selfOf(hit.d).args : [] };
      if (c.type.name === name && c.type.arity === arity) return selfOf(c.type);
    }
    if (c.space === undefined) continue;
    if (asNs && !arity) {
      const full = c.space ? `${c.space}.${name}` : name;
      if (program.isSpaceFor(full, ctx.f)) return { ns: full };
    }
    const own = program.nearest(program.spaces.get(c.space)?.get(name), arity, ctx);
    if (own) return { d: own, args: [] };
    const outside = spacesWith(name, arity);
    if (outside.includes(c.space)) return { ...simple(name), space: c.space };
    for (const { aliases } of c.says)
      if (!arity && aliases.has(name)) {
        const a = aliases.get(name);
        const written = a.ctx.f.src.slice(a.node.s, a.node.e);
        if (program.spaces.has(written)) {
          if (asNs) return { ns: written };
          continue;
        }
        return typeOf(program, a.node, { ...a.ctx, isAlias: true });
      }
    const hits = new Set();
    for (const says of c.says)
      for (const space of spacesOf(program, says, c.space)) {
        const d = program.nearest(space.get(name), arity, ctx);
        if (d) hits.add(d);
      }
    if (hits.size === 1) return { d: [...hits][0], args: [] };
    if (hits.size) return null;
    const said = c.says.flatMap((x) => x.usings);
    const space = outside.find((s) => said.includes(s));
    if (space) return { ...simple(name), space };
    isForeign ||= said.some((s) => !/^System\b/.test(s) && !program.spaces.has(fullName(program, s, c.space)));
    for (const { statics } of c.says)
      for (const s of statics) {
        const on = staticOf(program, s, ctx);
        const hit = on?.d && program.nested(on, name, arity, ctx);
        if (hit) return { ...hit, args: [] };
      }
  }
  // Color, where nothing says `using System.Drawing`, is somebody else's.
  return { ...simple(name), isStrange: isForeign && spacesWith(name, arity).length > 0 };
}

/** The type of `using static Shop.Tax`, in a file or, as `full`, for a whole project. */
export function staticOf(program, { node, ctx, full }, from) {
  if (!full) return typeOf(program, node, ctx);
  const dot = full.lastIndexOf('.');
  const d = program.nearest(program.spaces.get(full.slice(0, Math.max(0, dot)))?.get(full.slice(dot + 1)), 0, from);
  return d ? { d, args: [] } : outsideIn(full.slice(0, Math.max(0, dot)), full.slice(dot + 1), []);
}

/** where T : struct */
function holdsValue(p, ctx) {
  for (let c = ctx; c; c = c.up) if (c.generic?.includes(p)) return Boolean((c.limits || c.type?.limits)?.structs?.has(p));
  return false;
}

/** The namespaces of `using` lines. Inside a namespace the name may be given as seen from there. */
function spacesOf(program, says, from) {
  says.spaces ||= [...new Set(says.usings.map((u) => fullName(program, u, from)))]
    .map((u) => program.spaces.get(u))
    .filter(Boolean);
  return says.spaces;
}
export function fullName(program, name, from) {
  for (let at = from; at; at = at.includes('.') ? at.slice(0, at.lastIndexOf('.')) : '')
    if (program.spaces.has(`${at}.${name}`)) return `${at}.${name}`;
  return name;
}

export function spaceOf(t) {
  let at = t;
  while (at.outer) at = at.outer;
  for (let c = at.parts[0].ctx; c; c = c.up) if (c.space !== undefined) return c.space;
  return '';
}

/** What a delegate takes, or null for what is none. */
export function parametersOf(type) {
  if (type?.x === 'Expression' && type.args.length) return parametersOf(type.args[0]);
  const def = defOf(type);
  return def?.call ? def.call.params.map((p) => put(p.type(), bindings(type))) : null;
}
/** What a delegate gives. */
export function resultOf(type) {
  if (type?.x === 'Expression' && type.args.length) return resultOf(type.args[0]);
  const def = defOf(type);
  return def?.call ? put(def.call.type(), bindings(type)) : null;
}
