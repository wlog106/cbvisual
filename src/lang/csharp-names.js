// What the C# files of a repository declare, and what a name means at one place in them: types by namespace,
// by nesting and by `using`, and the members that a type has from those above it.
import { field, parse } from '../parse.js';
import { choose, projectFiles, reachOf, symbolsFor, usingsIn } from './csharp-if.js';
import { SKIP, common, each, found } from './walk.js';
import { conversion, isInterface, maybe, same, simple } from './csharp-types.js';

const GENERATED = 2; // as in scan.js
const MOST_ABOVE = 200; // types that one type builds on

/** Everything that the files declare, and how names lead to it. */
export class Program {
  constructor(table, files) {
    this.table = table;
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
    // Parts of .NET that are written out for older versions of it, and belong to no project by their place.
    this.isSpare = (f) => this.projects.length > 0 && !this.projects.some((d) => !d || f.path.startsWith(`${d}/`));
    for (const f of files) f.project = this.projects.find((d) => !d || f.path.startsWith(`${d}/`)) ?? '';
  }
  read(f) {
    return parse('csharp', choose(f.src, this.symbols(f)));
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

  /** May code in one file use what is in another, going by the projects that they are in? */
  reaches(f, other) {
    if (f.project === other.project || this.isSpare(other)) return true;
    this.reach ||= reachOf(this.files);
    return this.reach(f.project).has(other.project);
  }

  /** Which of several types with one name: those with as many type parameters, and the nearest. */
  nearest(list, arity, f) {
    let all = (list || []).filter((t) => t.arity === arity && !t.isSpare);
    all = all.filter((t) => this.reaches(f, t.file));
    if (all.length > 1) {
      const own = all.filter((t) => t.project === f.project);
      if (own.length) all = own;
      else {
        const best = Math.max(...all.map((t) => common(t.file.path, f.path)));
        all = all.filter((t) => common(t.file.path, f.path) === best);
      }
    }
    return all.length === 1 ? all[0] : null;
  }

  link() {
    const { table } = this;
    for (const t of this.types) {
      // A type in several parts is known by the one in the file of its name.
      t.parts.sort(
        (a, b) => farFrom(a, t) - farFrom(b, t) || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.at - b.at),
      );
      t.sym = t.parts[0].sym;
      t.file = t.parts[0].file;
      if (t.parts.length > 1) table.parts.push(t.parts.map((p) => p.sym));
      t.isSpare = this.isSpare(t.file) && /^System\b/.test(spaceOf(t));
      for (const part of t.parts) for (const s of part.inner) table.syms[s].parent = part.sym;
      for (const list of t.members.values())
        for (const m of list) {
          if (!m.isExtension) continue;
          if (!this.extensions.has(m.name)) this.extensions.set(m.name, []);
          this.extensions.get(m.name).push(m);
        }
    }
    for (const list of this.extensions.values()) list.sort(byPlace);
  }

  /** Has any type of the repository a method of that name, other than an extension? */
  isMember(name) {
    this.names ||= new Set(
      this.types.flatMap((t) => [...t.members].filter(([, list]) => list.some((m) => !m.isExtension)).map(([n]) => n)),
    );
    return this.names.has(name);
  }

  /** Is an extension the only thing of its name, and the name not one that others are likely to have too? */
  isOnly(m) {
    return this.extensions.get(m.name).length === 1 && !this.isMember(m.name) && m.name.length > 5 && /[a-z][A-Z]/.test(m.name);
  }

  /** What a type extends or implements, as types. */
  basesOf(t) {
    if (!t.bases) {
      t.bases = []; // while it is being found out: class A : A.B
      t.bases = t.parts.flatMap((p) => p.bases.map((n) => typeOf(this, n, p.ctx))).filter(Boolean);
      if (t.kind === 'enum' || t.kind === 'delegate') t.bases = [];
      // The class that it extends comes first, in whichever part of it that stands.
      t.bases.sort((a, b) => isInterface(a) - isInterface(b));
    }
    return t.bases;
  }
  /** The type itself and everything above it: [type, its arguments put in]. */
  above(type) {
    const out = [];
    const seen = new Set();
    const next = [type]; // a list, for a function that calls itself runs out of stack before a silly file runs out of classes
    while (next.length && out.length < MOST_ABOVE) {
      const x = next.pop();
      if (!x || seen.has(x.d)) continue;
      out.push(x);
      if (!x.d) continue;
      seen.add(x.d);
      const known = bindings(x);
      for (const b of this.basesOf(x.d).toReversed()) next.push(put(b, known));
    }
    return out;
  }
  /** Is a type of another project or library above it, so that it may have members that are not known here? */
  isOpen(type) {
    return this.above(type).some((b) => !b.d);
  }
  /**
   * Members of that name, from the nearest type on: [{ m, on, depth }]. What a class has from its interfaces is
   * reached through these only. `isCall`: something that cannot be called is passed over.
   */
  members(type, name, isCall = false) {
    const hits = [];
    const above = this.above(type).filter((on) => on.d && (type.d.kind === 'interface' || on.d.kind !== 'interface'));
    for (const [depth, on] of above.entries()) {
      const own = (on.d.members.get(name) || []).filter((m) => !isCall || m.kind === 'method' || isCallable(m.type()));
      const fresh = own.filter((m) => !hits.some((x) => overrides(x, { m, on })));
      for (const x of hits) if (x.m.isOverride && own.some((m) => overrides(x, { m, on }))) x.depth = depth; // where it is from
      if (!fresh.length) continue;
      // A field or property hides everything that is further up; methods add up.
      if (fresh[0].kind !== 'method') return hits.length ? hits : [{ m: fresh.sort(byPlace)[0], on, depth }];
      for (const m of fresh) if (m.kind === 'method') hits.push({ m, on, depth });
    }
    return hits;
  }
  nested(type, name, arity, f) {
    for (const on of this.above(type)) {
      const hit = on.d && this.nearest(on.d.nested.get(name), arity, f);
      if (hit) return hit;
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
const isCallable = (type) =>
  !type || type.p || Boolean(parametersOf(type)) || Boolean(type.x && conversion(simple('int'), type, NOWHERE) === null);
const NOWHERE = { program: { above: () => [] }, limitsOf: () => [] };
const byPlace = (a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.at - b.at);

/** Does a member take the place of another that is further up? Both are given as { m, on }. */
function overrides(a, b) {
  if (a.m.kind !== b.m.kind) return false;
  if (a.m.kind !== 'method') return true;
  if (a.m.params.length !== b.m.params.length || a.m.generic.length !== b.m.generic.length) return false;
  const [x, y] = [a, b].map(({ m, on }) => {
    const known = bindings(on);
    m.generic.forEach((g, i) => known.set(g, { p: `#${i}` }));
    return m.params.map((p) => put(p.type(), known));
  });
  return x.every((type, i) => (type && y[i] ? same(type, y[i]) : a.m.isOverride || type === y[i]));
}

/** A type as seen from inside: its parameters stand for themselves. */
export const selfOf = (t) => ({ d: t, args: t.params.map((p) => ({ p })) });
export const bindings = (type) => new Map((type.d?.params || []).map((p, i) => [p, type.args?.[i]]));
/** Put what is known in the place of type parameters. */
export function put(type, known) {
  if (!type || !known.size) return type;
  if (type.p) {
    const to = known.has(type.p) ? known.get(type.p) || null : type;
    return type.maybe && to !== type ? maybe(to, true) : to;
  }
  if (!type.args?.length) return type;
  return { ...type, args: type.args.map((a) => put(a, known)) };
}

/** The type that a piece of syntax names, seen from a place. `note` hears of every name in it: (node, type). */
export function typeOf(program, n, ctx, note = null) {
  if (!n) return null;
  const { f } = ctx;
  const text = (x) => f.src.slice(x.s, x.e).replace(/^@/, '');
  const inner = (x) => typeOf(program, x, ctx, note);
  const argsOf = (list) => (list ? list.k.filter((k) => !SKIP.has(k.t)).map(inner) : []);
  const arityOf = (list) => list.k.length || f.src.slice(list.s, list.e).split(',').length;
  /** Outer.Inner or Space.Type: { ns } or a type. */
  const head = (x) => {
    if (x.t === 'alias_qualified_name') return { ns: text(field(x, 'name')), isGlobal: true };
    if (x.t === 'qualified_name') return step(x);
    const type = lookType(program, text(x.t === 'generic_name' ? x.k[0] : x), x.t === 'generic_name' ? arityOf(x.k[1]) : 0, ctx);
    if (type && !type.x) return inner(x);
    if (x.t === 'identifier') {
      const ns = spaceFrom(program, text(x), ctx);
      if (ns) return { ns };
    }
    return inner(x);
  };
  const step = (x) => {
    const q = head(field(x, 'qualifier'));
    const name = field(x, 'name');
    const id = name.t === 'generic_name' ? name.k[0] : name;
    const args = name.t === 'generic_name' ? argsOf(name.k[1]) : [];
    const arity = name.t === 'generic_name' ? arityOf(name.k[1]) : 0;
    if (q?.ns !== undefined) {
      const full = q.ns ? `${q.ns}.${text(id)}` : text(id);
      const d = program.nearest(program.spaces.get(q.ns)?.get(text(id)), arity, f);
      if (d) return (note?.(id, d), { d, args });
      return program.spaces.has(full) ? { ns: full } : simple(text(id), args);
    }
    const d = q?.d && program.nested(q, text(id), arity, f);
    if (d) return (note?.(id, d), { d, args });
    return q?.d ? null : simple(text(id), args);
  };
  switch (n.t) {
    case 'identifier': {
      if (text(n) === 'dynamic') return null;
      const type = lookType(program, text(n), 0, ctx);
      if (type?.d) note?.(n, type.d);
      return type;
    }
    case 'generic_name': {
      const [id, list] = n.k;
      const type = lookType(program, text(id), arityOf(list), ctx);
      if (type?.d) note?.(id, type.d);
      const args = argsOf(list);
      return type && (type.d ? { d: type.d, args } : simple(type.x, args));
    }
    case 'qualified_name': {
      const type = step(n);
      return type?.ns === undefined ? type : null;
    }
    case 'alias_qualified_name':
      return lookType(program, text(field(n, 'name')), 0, ctx);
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
      if (text(field(n, 'rank') || n).includes(',')) return (inner(field(n, 'type')), simple('[,]'));
      return simple('[]', [inner(field(n, 'type'))]);
    case 'tuple_type':
      return { ...simple('(,)', n.k.map((e) => inner(field(e, 'type')))), names: n.k.map((e) => (field(e, 'name') ? text(field(e, 'name')) : null)) }; // prettier-ignore
    case 'implicit_type':
      return null;
    default:
      each(n, (k) => !SKIP.has(k.t) && /type|name|identifier/.test(k.t) && inner(k));
      return null;
  }
}

/** A type by its simple name: { d } of the repository, { p } a parameter, or { x } from elsewhere. */
export function lookType(program, name, arity, ctx) {
  const { f } = ctx;
  for (let c = ctx; c; c = c.up) {
    if (!arity && c.generic?.includes(name)) return { p: name };
    if (c.type) {
      const d = program.nested(selfOf(c.type), name, arity, f);
      if (d) return { d, args: c.type === d ? selfOf(d).args : [] };
      if (c.type.name === name && c.type.arity === arity) return selfOf(c.type);
    }
    if (c.space !== undefined) {
      const own = program.nearest(program.spaces.get(c.space)?.get(name), arity, f);
      if (own) return { d: own, args: [] };
      for (const { aliases } of c.says)
        if (!arity && aliases.has(name)) {
          const a = aliases.get(name);
          return typeOf(program, a.node, { ...a.ctx, isAlias: true });
        }
      const hits = new Set();
      for (const says of c.says)
        for (const space of spacesOf(program, says, c.space)) {
          const d = program.nearest(space.get(name), arity, f);
          if (d) hits.add(d);
        }
      if (hits.size === 1) return { d: [...hits][0], args: [] };
      if (hits.size) return null;
      for (const { statics } of c.says)
        for (const s of statics) {
          const on = staticOf(program, s, f);
          const d = on?.d && program.nested(on, name, arity, f);
          if (d) return { d, args: [] };
        }
    }
  }
  return simple(name);
}

/** The type of `using static Shop.Tax`, in a file or, as `full`, for a whole project. */
export function staticOf(program, { node, ctx, full }, f) {
  if (!full) return typeOf(program, node, ctx);
  const dot = full.lastIndexOf('.');
  const d = program.nearest(program.spaces.get(full.slice(0, Math.max(0, dot)))?.get(full.slice(dot + 1)), 0, f);
  return d && { d, args: [] };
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

/** The namespace that a first name leads to, from the inside out. */
export function spaceFrom(program, name, ctx) {
  for (let c = ctx; c; c = c.up) {
    if (c.space === undefined) continue;
    const full = c.space ? `${c.space}.${name}` : name;
    if (program.spaces.has(full)) return full;
    for (const { aliases } of c.says) {
      const a = aliases.get(name);
      const written = a && a.ctx.f.src.slice(a.node.s, a.node.e);
      if (a && program.spaces.has(written)) return written;
    }
  }
  return null;
}

export function spaceOf(t) {
  let at = t;
  while (at.outer) at = at.outer;
  for (let c = at.parts[0].ctx; c; c = c.up) if (c.space !== undefined) return c.space;
  return '';
}

/** What a delegate takes, or null for what is none. */
export function parametersOf(type) {
  if (!type) return null;
  if (type.d) return type.d.call ? type.d.call.params.map((p) => put(p.type(), bindings(type))) : null;
  if (type.x === 'Expression') return parametersOf(type.args?.[0]);
  if (type.x === 'Func') return type.args.slice(0, -1);
  if (type.x === 'Action') return type.args;
  if (type.x === 'Predicate' || type.x === 'Converter') return type.args.slice(0, 1);
  if (type.x === 'Comparison') return [type.args[0], type.args[0]];
  if (type.x === 'EventHandler') return [simple('object'), type.args[0] || simple('EventArgs')];
  return null;
}
/** What a delegate gives. */
export function resultOf(type) {
  if (!type) return null;
  if (type.d) return type.d.call ? put(type.d.call.type(), bindings(type)) : null;
  if (type.x === 'Expression') return resultOf(type.args?.[0]);
  if (type.x === 'Func' || type.x === 'Converter') return type.args.at(-1) || null;
  if (type.x === 'Predicate') return simple('bool');
  return type.x === 'Action' ? simple('void') : null;
}
