// C#: enough of a type checker to say which method `x.Run()` means. Classes are found by namespace and not
// by file, so this has two passes of its own, as Go has. Pass 1 declares every type and what it holds.
// Pass 2 reads the code, follows the types of expressions and records what each name stands for.
// The rule throughout: a missing arrow is better than a wrong one.
import { child, field } from '../parse.js';
import { isKnownExtension } from './csharp-library.js';
import { SKIP, each, found } from './walk.js';
import {
  conversion,
  defOf,
  isNumber,
  limitOf,
  maybe,
  plain,
  same,
  simple,
  surely,
  together,
  withoutTask,
} from './csharp-types.js';
import {
  Program,
  bindings,
  elementOf,
  lookName,
  parametersOf,
  put,
  resultOf,
  selfOf,
  spaceOf,
  staticOf,
  typeOf,
} from './csharp-names.js';
import { Declarer, RUNS, isBlock } from './csharp-declare.js';
import { Caller, asRead, isNeverDone, returnsValue } from './csharp-calls.js';

const NOTHING = { k: [] };
const TYPE = /^(class|struct|record|interface|enum|delegate)_declaration$/;

const KEEP = 12_000_000; // characters of source whose trees are kept between the passes

/** What is known of a type by its name alone: is it one of .NET that is meant here? */
const spaceHas = (type) => Boolean(type.x && defOf(type));
/** new { shop, item.Price, it?.Size }: what a part is called that is given without a name. */
function nameIn(n) {
  if (!n || n.t === 'identifier') return n || null;
  if (n.t === 'member_access_expression' || n.t === 'member_binding_expression') return field(n, 'name');
  return n.t === 'conditional_access_expression' ? nameIn(n.k.filter((k) => k.f !== 'condition').at(-1)) : null;
}
/** What has a `+` of its own in the language. */
const PLAIN_SUM = new Set(['string', 'object', 'int', 'long', 'double', 'char', 'decimal', 'float', 'bool']);

export function analyseCsharp(table) {
  const files = table.files.filter((f) => f.lang === 'csharp');
  if (!files.length) return;
  const program = new Program(table, files);
  const trees = new Map();
  let kept = 0;
  for (const f of files) {
    const root = table.guard(f, () => program.read(f));
    if (!root) continue;
    table.guard(f, () => new Declarer(program, f).file(root));
    if ((kept += f.src.length) < KEEP) trees.set(f, root);
    else prune(root);
  }
  program.link();
  for (const f of files) {
    if (!f.cs) continue;
    table.guard(f, () => new Reader(program, f).file(trees.get(f) || program.read(f)));
    trees.delete(f);
  }
  program.family();
  for (const f of files) delete f.cs;
}

/** Bodies are read again later; what is declared is all that has to stay. */
function prune(n) {
  if (n.t === 'block' || n.t === 'arrow_expression_clause') n.k = [];
  else each(n, prune);
}

/** The second pass: what every name in the code stands for. */
export class Reader extends Caller {
  constructor(program, f) {
    super(program, f);
    this.from = -1;
    this.scope = null;
  }
  file(root) {
    super.file(root);
    for (const name of this.f.cs.outside || []) {
      if (/^System\b/.test(name) || this.isOwnSpace(name)) continue;
      this.program.table.external(this.f, name.split('.').slice(0, 2).join('.'));
    }
  }

  /** Is it a namespace of the repository, also when written as seen from the one around it? */
  isOwnSpace(name) {
    const { spaces } = this.program;
    return spaces.has(name) || [...spaces.keys()].some((s) => s.endsWith(`.${name}`));
  }

  // ---- places, scopes, arrows ----
  scoped(fn, ctx = null) {
    const [scope, old] = [this.scope, this.ctx];
    this.scope = { up: scope, v: new Map() };
    if (ctx) this.ctx = ctx;
    const r = fn();
    this.scope = scope;
    this.ctx = old;
    return r;
  }
  within(sym, fn) {
    const old = this.from;
    if (found(sym)) this.from = sym;
    fn();
    this.from = old;
  }
  let(name, type) {
    if (this.scope && name !== '_') this.scope.v.set(name, type || null);
  }
  local(name) {
    for (let s = this.scope; s; s = s.up) if (s.v.has(name)) return s.v.get(name);
    return undefined;
  }
  /** Draw an arrow. */
  note(node, sym) {
    if (found(sym) && !this.isDry) this.program.table.ref(this.f, node, sym, this.from);
  }
  /** Read something only to learn its type. */
  dry(fn) {
    const old = this.isDry;
    this.isDry = true;
    try {
      return fn();
    } finally {
      this.isDry = old;
    }
  }
  /** Read a type, with arrows for the names in it. */
  type_(n, asNs = false) {
    return typeOf(this.program, n, this.ctx, (node, d) => this.note(node, d.sym), asNs);
  }

  // ---- declarations ----
  using(n) {
    const target = n.k.filter((k) => k.f !== 'name' && !SKIP.has(k.t)).at(-1);
    if (target && (field(n, 'name') || /\bstatic\b/.test(this.text(n)))) typeOf(this.program, target, { ...this.ctx, says: [] }, (node, d) => this.note(node, d.sym)); // prettier-ignore
  }
  other(n) {
    if (n.t === 'global_statement') {
      this.f.entry = RUNS;
      this.scope ||= { up: null, v: new Map() }; // a program without a class around it
      this.go(n);
    } else if (n.t === 'attribute_list' || n.t === 'global_attribute') this.go(n);
  }
  type(n) {
    const at = this.f.cs.at.get(n.s);
    if (!at?.part) return;
    const { t, part } = at;
    // What is local to a program without a class, or to a class around, is not known in here.
    const around = this.scope;
    this.scope = null;
    this.within(part.sym, () => {
      this.scoped(() => this.heads(n, part.head), part.ctx);
      this.scoped(() => {
        this.scope.isType = true;
        const list = child(n, 'parameter_list');
        const main = t.members.get('.ctor')?.find((m) => m.at === n.s);
        if (n.t === 'delegate_declaration') this.type_(field(n, 'type'));
        if (list) this.scoped(() => {
          this.declareParams(list, n.t === 'delegate_declaration' ? t.call : main);
        }); // prettier-ignore
        let above = null;
        for (const b of (child(n, 'base_list') || NOTHING).k) {
          const inner = b.t === 'primary_constructor_base_type' ? b.k : [b];
          for (const k of inner) {
            if (k.t === 'argument_list') this.given(k, above);
            else above = this.scoped(() => this.type_(k), part.head);
          }
        }
        for (const m of (field(n, 'body') || NOTHING).k) this.member(m, t);
      }, part.ctx);
    });
    this.scope = around;
  }
  /** What stands before a declaration, and the limits of its type parameters, which are said from `outside` of it. */
  heads(n, outside = this.ctx) {
    for (const k of n.k) {
      if (k.t === 'attribute_list') this.go(k);
      else if (k.t === 'type_parameter_list') each(k, (p) => each(p, (a) => a.t === 'attribute_list' && this.go(a)));
      else if (k.t === 'type_parameter_constraints_clause')
        this.scoped(() => k.k.slice(1).forEach((c) => this.type_(field(c, 'type'))), outside); // prettier-ignore
      else if (k.t === 'explicit_interface_specifier') this.type_(k.k[0]);
    }
  }
  declareParams(list, member = null) {
    const known = member?.params || [];
    let i = 0;
    for (const p of list?.k || []) {
      if (p.t === 'parameter') {
        each(p, (k) => k.t === 'attribute_list' && this.go(k));
        const type = this.type_(field(p, 'type'));
        const value = p.k.at(-1);
        if (value.f !== 'name' && value.f !== 'type' && this.text(p).includes('=')) this.ex(value, type);
        if (field(p, 'name')) this.let(this.text(field(p, 'name')), known[i]?.type() || type);
        i++;
      } else if (p.f === 'type') {
        this.let(known[i]?.name, this.type_(p));
        i++;
      }
    }
  }
  /** extension(Shop shop) { ... } */
  extending(n, t) {
    const { ctx, self } = Object.assign(new Declarer(this.program, this.f), { ctx: this.ctx }).blockOf(n);
    this.scoped(() => {
      this.heads(n);
      const [first] = child(n, 'parameter_list')?.k || [];
      if (first) this.type_(field(first, 'type') || field(first, 'name'));
      if (self?.name) this.let(self.name, self.type());
      for (const m of (field(n, 'body') || NOTHING).k) this.member(m, t);
    }, ctx);
  }
  member(m, t) {
    if (isBlock(this.f, m)) return void this.extending(m, t);
    if (TYPE.test(m.t)) return void this.type(m);
    const id = field(m, 'name');
    const known = id && this.f.cs.at.get(id.s);
    if (/^(event_)?field_declaration$/.test(m.t)) {
      each(m, (k) => k.t === 'attribute_list' && this.go(k));
      const v = child(m, 'variable_declaration') || NOTHING;
      const type = this.type_(field(v, 'type'));
      for (const d of v.k.filter((k) => k.t === 'variable_declarator'))
        this.within(this.f.cs.at.get(field(d, 'name')?.s)?.sym ?? -1, () =>
          this.scoped(() => each(d, (k) => k.f !== 'name' && this.ex(k, type))),
        );
      return;
    }
    const mine = t.members.get(m.t === 'indexer_declaration' ? '[]' : '')?.find((x) => x.at === m.s) || known;
    this.within(known?.sym ?? -1, () => {
      const generic = (field(m, 'type_parameters') || NOTHING).k.map((p) => this.text(field(p, 'name')));
      this.scoped(
        () => {
          this.scope.wants = null;
          this.heads(m);
          const type = this.type_(field(m, 'returns') || field(m, 'type'));
          const list = field(m, 'parameters');
          // The first parameter of what stands in a block for extensions is said above.
          const own = mine?.isBlock ? { params: mine.params.slice(1) } : mine;
          if (list) this.declareParams(list, own?.params ? own : null);
          const call = child(m, 'constructor_initializer');
          if (call) this.chained(call, t);
          const result = this.mods(m).has('async') ? withoutTask(type) : type;
          this.scope.assigned = type;
          for (const k of m.k) {
            if (k.t === 'block' || k.t === 'arrow_expression_clause' || k.t === 'accessor_list') this.body(k, result);
            else if (k.f === 'value' && k.t !== 'arrow_expression_clause') this.ex(k, type);
          }
        },
        { f: this.f, generic, limits: known?.limits, up: this.ctx },
      );
    });
  }
  /** `value` is what is assigned, and in `get` it is a name as any other. */
  accessor_declaration(n) {
    return this.scoped(() => {
      const isGet = /^\s*(get)\b/.test(this.f.src.slice(n.k.filter((k) => /modifier|attribute/.test(k.t)).at(-1)?.e ?? n.s, n.e));
      let s = this.scope;
      while (s && s.assigned === undefined) s = s.up;
      if (!isGet) this.let('value', s?.assigned);
      const body = child(n, 'block', 'arrow_expression_clause');
      for (const k of n.k) if (k !== body) this.go(k);
      if (body) this.body(body, isGet ? s?.assigned : simple('void'));
      return null;
    });
  }
  /** : this(1) or : base(1) */
  chained(n, t) {
    const list = child(n, 'argument_list');
    const m = /\b(this|base)\s*$/.exec(this.f.src.slice(n.s, list?.s ?? n.e));
    const type = m && (m[1] === 'this' ? selfOf(t) : this.baseOf(t));
    const hit = this.given(list, type);
    if (hit) this.note({ s: n.s + m.index, e: n.s + m.index + 4 }, hit.m.sym);
  }
  baseOf(t) {
    return this.program.basesOf(t).find((b) => (defOf(b) ? /^(class|record)$/.test(defOf(b).kind) : !/^I[A-Z]/.test(b.x || ''))) || null; // prettier-ignore
  }
  /** A body, and what it returns: the type of the first value that is known. */
  body(n, wanted = null) {
    return this.scoped(() => {
      this.scope.returns = { wanted, all: [] };
      const { returns } = this.scope;
      if (n.t === 'arrow_expression_clause') {
        const v = n.k.find((k) => !SKIP.has(k.t) || /literal/.test(k.t));
        returns.all.push(this.ex(v, wanted));
      } else this.go(n);
      return this.together(returns.all);
    });
  }

  // ---- statements and expressions ----
  /** The type of an expression; the names in it get their arrows. `wanted`: the type of the place that it is for. */
  ex(n, wanted = null) {
    const v = this.go(n, wanted);
    if (!v) return null;
    if (v.group) {
      // A method without a call: when there is only one, that is the one.
      this.grouped(v, wanted);
      return null;
    }
    if (v.ns !== undefined || v.isType) return null;
    return asRead(n, v);
  }
  /** Of a name before a dot: a type, a namespace { ns }, a type itself { isType, type }, or methods { group }. */
  go(n, wanted = null, isCall = false) {
    if (!n || (SKIP.has(n.t) && n.t !== 'string_literal' && n.t !== 'raw_string_literal')) return null;
    const how = this[n.t];
    if (how) return how.call(this, n, wanted, isCall);
    for (const k of n.k) {
      const v = this.go(k);
      if (v?.group?.length === 1) this.note(v.at, v.group[0].m.sym);
    }
    return null;
  }

  identifier(n, _wanted, isCall) {
    const name = this.text(n);
    const known = this.local(name);
    if (known !== undefined) return known;
    return this.nameHere(name, n, 0, isCall);
  }
  /**
   * A bare name, from the inside out: what a type around has or what stands inside it, then types and namespaces, and
   * what `using static` brings. What is called is no type.
   */
  nameHere(name, n, arity, isCall = false) {
    const { program, ctx } = this;
    for (let c = ctx; c; c = c.up) {
      if (!c.type) {
        if (c.space === undefined && !arity && c.generic?.includes(name)) return { isType: true, type: { p: name } };
        continue;
      }
      const hits = program.members(selfOf(c.type), name, isCall, ctx);
      if (hits.length && (!arity || hits[0].m.kind === 'method')) return this.valueOf(hits, n);
      const primary = !arity && c === this.typeCtx(c) ? c.type.primary?.get(name) : undefined;
      if (primary !== undefined) return primary();
      const inner = !isCall && program.nested(selfOf(c.type), name, arity, ctx);
      if (inner) return (this.note(n, inner.d.sym), { isType: true, type: { ...inner, args: [] } });
      if (!arity && c.generic?.includes(name)) return { isType: true, type: { p: name } };
    }
    const type = isCall ? null : lookName(program, name, arity, ctx, true);
    if (type?.ns !== undefined) return type;
    if (type && !type.x) return (type.d && this.note(n, type.d.sym), { isType: true, type });
    for (let c = ctx; c; c = c.up)
      for (const { statics } of c.says || []) {
        const hits = statics.flatMap((s) => {
          const on = staticOf(program, s, ctx);
          return on && defOf(on)
            ? program.members(on, name, isCall, ctx).filter((x) => x.m.isStatic || x.m.kind === 'const')
            : [];
        });
        if (hits.length) return this.valueOf(hits, n);
      }
    const isOutside = type && (spaceHas(type) || (/^[A-Z]/.test(name) && !this.isInOpenType()));
    return isOutside ? { isType: true, type } : null;
  }
  typeCtx(c) {
    return c.part ? c : null;
  }
  /** May a name come from a base class of which nothing is known? */
  isInOpenType() {
    for (let c = this.ctx; c; c = c.up)
      if (c.type && this.program.above(selfOf(c.type)).some((b) => !defOf(b) && !/^I[A-Z]/.test(b.x || ''))) return true;
    return false;
  }
  /** What members stand for: a type, or methods that are still to be told apart. */
  valueOf(hits, at) {
    if (hits[0].m.kind === 'method') return { group: hits, at };
    const [{ m, on }] = hits;
    this.note(at, m.sym);
    const type = put(m.type(), bindings(on));
    if (m.of?.isOutside && m.isStatic) return limitOf(type, m.name);
    return m.isLiteral && isNumber(type) ? { ...type, isConst: true, value: m.value } : type;
  }
  generic_name(n, _wanted, isCall) {
    const [id, list] = n.k;
    const args = list.k.map((k) => this.type_(k));
    const v = this.nameHere(this.text(id), id, list.k.length || this.text(list).split(',').length, isCall);
    if (v?.group) return { ...v, args };
    return v?.isType ? { isType: true, type: { ...v.type, args, def: undefined } } : v;
  }
  qualified_name(n) {
    const type = this.type_(n);
    return type && { isType: true, type };
  }
  predefined_type(n) {
    return { isType: true, type: simple(this.text(n)) };
  }
  alias_qualified_name(n) {
    const name = this.text(field(n, 'name'));
    const alias = field(n, 'alias');
    if (alias && this.text(alias) !== 'global') return this.access(this.go(alias), field(n, 'name'));
    if (this.program.spaces.has(name)) return { ns: name };
    const type = this.type_(n);
    return type && { isType: true, type };
  }
  this() {
    for (let c = this.ctx; c; c = c.up) if (c.type) return selfOf(c.type);
    return null;
  }
  this_expression() {
    return this.this();
  }
  base() {
    for (let c = this.ctx; c; c = c.up) if (c.type) return { ...(this.baseOf(c.type) || simple('object')), isBase: true };
    return null;
  }
  base_expression() {
    return this.base();
  }

  /** on.name, where `on` is what stands before the dot. */
  access(on, nameNode, isCall = false) {
    const { program } = this;
    const isGeneric = nameNode?.t === 'generic_name';
    const id = isGeneric ? nameNode.k[0] : nameNode;
    const args = isGeneric ? nameNode.k[1].k.map((k) => this.type_(k)) : null;
    const name = this.text(id);
    if (!on) return { lost: true, name, at: id };
    if (on.ns !== undefined) {
      const d = program.nearest(program.spaces.get(on.ns)?.get(name), args?.length || 0, this.ctx);
      if (d) return (this.note(id, d.sym), { isType: true, type: { d, args: args || [] } });
      const full = on.ns ? `${on.ns}.${name}` : name;
      return program.spaces.has(full) ? { ns: full } : { isType: true, type: simple(name, args || []) };
    }
    if (on.group) return null;
    let type = on.isType ? on.type : on;
    if (type.x === '*') [type] = type.args;
    if (!type) return { lost: true, name, at: id };
    if (type.maybe) {
      if (name === 'HasValue') return simple('bool');
      type = surely(type);
      if (name === 'Value' || name === 'GetValueOrDefault') return isCall ? { fn: { params: [], type: () => type } } : type;
    }
    const special = isCall ? null : this.special(type, name, on.isType);
    if (special) return special;
    const hits = this.membersOf(type, name, isCall);
    if (hits.length) {
      const v = this.valueOf(hits, id);
      return v?.group ? { ...v, args, on: on.isType ? type : on, isType_: on.isType, either: on.either } : v;
    }
    if (isCall && name === 'Invoke' && type.d?.kind === 'delegate') return type; // its call is a call of the delegate
    if (on.isType && type.d) {
      const hit = program.nested(type, name, args?.length || 0, this.ctx);
      if (hit) return (this.note(id, hit.d.sym), { isType: true, type: { ...hit, args: args || [] } });
    }
    // System.IO.Stream, or a type inside one of .NET.
    if (on.isType && !defOf(type) && /^[A-Z]/.test(name) && !isCall) return { outside: type, name, args, at: id, isType_: true, isType: true, type: simple(name, args || []) }; // prettier-ignore
    const added = this.added(on, name, isCall, id);
    if (added) return added;
    // Read as an attempt only: with what it was given it cannot be what is meant.
    if (this.isDry && this.isKnownInFull(type) && !program.extensions.has(name) && !isKnownExtension(name)) this.hasFailed = true;
    return { outside: on.isType ? type : on, name, args, at: id, isType_: on.isType };
  }
  /** What `extension(Shop shop) { }` adds: Shop.Default, shop.Size, and Shop.Open(). */
  added(on, name, isCall, at) {
    const { program, ctx } = this;
    const type = on.isType ? on.type : on;
    const fit = (program.values.get(name) || []).filter((m) => {
      if (m.isStatic !== Boolean(on.isType) || (m.kind === 'method') !== isCall) return false;
      if (!program.reaches(this.f, m.file) || !program.isOpenTo(ctx, m) || !this.isInSight(m.of)) return false;
      return this.suits({ params: [{ type: m.self }], generic: m.block.generic, limits: m.block.limits }, type);
    });
    if (!fit.length) return null;
    const hits = fit.map((m) => ({ m, on: { d: m.of, args: [] } }));
    if (isCall) return { group: hits, at };
    if (fit.length > 1) return null;
    this.note(at, fit[0].sym);
    return this.typeAdded(fit[0], type);
  }
  typeAdded(m, type) {
    const known = new Map(m.block.generic.map((g) => [g, null]));
    this.learnFrom(m.self(), type, known);
    return put(m.type(), known);
  }
  /** Do `using` lines bring in what a static class adds to others? */
  isInSight(t) {
    const { program } = this;
    for (let c = this.ctx; c; c = c.up) {
      if (c.space === undefined) continue;
      if (spaceOf(t) === c.space) return true;
      const { spaces, statics } = this.saidAt(c);
      if (spaces.has(spaceOf(t)) || statics.has(t)) return program.isOpenTo(this.ctx, { ...t, of: t.outer });
    }
    return false;
  }
  /** Is there nothing about a type that is not known, so that it can be said what it does not have? */
  isKnownInFull(type) {
    if (type.p) return this.limitsOf(type.p).every((l) => l.p !== type.p && this.isKnownInFull(l));
    return type.x === '{}' || (Boolean(defOf(type)) && !this.program.isOpen(type));
  }
  /** Members that are written nowhere: those of (int a, T b), of new { a, b } and of enums that are not known. */
  special(type, name, isType) {
    if (type.names instanceof Map) return type.names.get(name) || null;
    if (type.x === '(,)') {
      const at = type.names?.indexOf(name) ?? -1;
      return type.args[found(at) ? at : Number(/^Item(\d)$/.exec(name)?.[1]) - 1] || null;
    }
    return isType && defOf(type)?.kind === 'enum' && !type.d ? type : null;
  }
  /** Members of a type, as seen from here; those of a type parameter are what its limits have. */
  membersOf(type, name, isCall = false) {
    if (type.x === '{}') return this.membersOf(simple('object'), name, isCall);
    if (!type.p) return defOf(type) || !type.names ? this.program.members(type, name, isCall, this.ctx) : [];
    const limits = this.limitsOf(type.p).filter((l) => l.p !== type.p);
    const hits = limits.flatMap((l) => this.membersOf(l, name, isCall));
    const seen = hits.filter((x, i) => hits.findIndex((o) => o.m === x.m) === i);
    return seen.length || limits.length ? seen : this.program.members(simple('object'), name, isCall, this.ctx);
  }
  limitsOf(p) {
    for (let c = this.ctx; c; c = c.up) if (c.generic?.includes(p)) return (c.limits || c.type?.limits)?.get(p)?.() || [];
    return [];
  }
  /** Is a type parameter sure to stand for a class? */
  isClass(p) {
    for (let c = this.ctx; c; c = c.up) if (c.generic?.includes(p) && (c.limits || c.type?.limits)?.classes?.has(p)) return true;
    return this.limitsOf(p).some((l) => l.p !== p && (l.p ? this.isClass(l.p) : defOf(l)?.kind === 'class'));
  }
  /** A value that is not called: what a library is known to have, else nothing. */
  settled(v) {
    if (v?.outside) return v.isType ? { isType: true, type: v.type } : null;
    return v?.lost ? null : v;
  }
  member_access_expression(n) {
    return this.settled(this.dotted(n));
  }
  dotted(n, isCall = false) {
    const e = field(n, 'expression');
    return this.access(this.twin(e, field(n, 'name')) || this.go(e), field(n, 'name'), isCall);
  }
  /** Color Color { get; }: before a dot the name may mean either, and what comes next decides. */
  twin(n, next) {
    if (n.t !== 'identifier') return null;
    const { program } = this;
    const name = this.text(n);
    const here = this.local(name);
    if (here !== undefined) return here ? this.eitherOf(n, name, next, surely(here), null) : null;
    for (let c = this.ctx; c; c = c.up) {
      const hits = c.type ? program.members(selfOf(c.type), name) : [];
      if (!hits.length) continue;
      return this.eitherOf(n, name, next, hits[0].m.kind === 'method' ? null : surely(hits[0].m.type()), hits[0].m.sym);
    }
    return null;
  }
  eitherOf(n, name, next, type, member) {
    if (!type || (type.d ? type.d.name : type.x) !== name) return null;
    const id = this.text(next.t === 'generic_name' ? next.k[0] : next);
    // Of a type from elsewhere it is not known which it is, but an extension needs a value.
    if (!defOf(type)) return this.program.extensions.has(id) ? null : { isType: true, type };
    const all = this.membersOf(type, id);
    // Color.Mix(1) may be of the type and Color.Mix("a") of what stands in the property: that is known once it is settled.
    if (type.d && new Set(all.map((x) => x.m.kind === 'method' && Boolean(x.m.isStatic))).size > 1) return { isType: true, type, either: { at: n, type: type.d.sym, member } }; // prettier-ignore
    const isOfType = all.some((x) => x.m.isStatic || x.m.kind === 'const') || defOf(type).nested.has(id) || (defOf(type).kind === 'enum' && !type.d); // prettier-ignore
    if (!isOfType) return null;
    if (type.d) this.note(n, type.d.sym);
    return { isType: true, type };
  }
  conditional_access_expression(n, _wanted, isCall = false) {
    const on = this.ex(field(n, 'condition'));
    const old = this.bound;
    this.bound = surely(on);
    const next = n.k.filter((k) => k.f !== 'condition').at(-1);
    const isCalled = isCall && next.t === 'member_binding_expression';
    const v = isCalled ? this.access(this.bound, field(next, 'name'), true) : this.ex(next);
    this.bound = old;
    return isCalled || v?.x === 'void' ? v : maybe(v);
  }
  member_binding_expression(n) {
    return this.settled(this.access(this.bound, field(n, 'name')));
  }
  element_binding_expression(n) {
    return this.element(this.bound, n);
  }
  element_access_expression(n) {
    return this.element(this.ex(field(n, 'expression')), field(n, 'subscript'));
  }
  /** on[args] */
  element(on, list) {
    const args = this.args(list);
    if (!on) return null;
    if (on.x === '[,]' || on.x === '*') return on.args[0] || null;
    if (args.length === 1 && args[0].node.t === 'range_expression' && !on.d) return on; // text[1..]
    if (args[0]?.type?.x === 'Index') args[0].type = simple('int');
    const hits = this.membersOf(on, '[]');
    const hit = hits.length ? this.pick(hits, args) : null;
    if (hit) return put(hit.m.type(), bindings(hit.on));
    return hits.length ? this.inCommon(hits, args) : null;
  }
  range_expression(n) {
    each(n, (k) => this.ex(k));
    return simple('Range');
  }

  // ---- making things ----
  object_creation_expression(n) {
    const type = this.type_(field(n, 'type'));
    this.made(n, type);
    return type;
  }
  implicit_object_creation_expression(n, wanted) {
    this.made(n, wanted);
    return wanted;
  }
  made(n, type) {
    const list = field(n, 'arguments') || child(n, 'argument_list');
    this.given(list, type);
    this.initialised(field(n, 'initializer') || child(n, 'initializer_expression'), type);
  }
  /** What a constructor is given; the constructor, if it is known which. */
  given(list, type) {
    const args = this.args(list, true);
    if (type && defOf(type)?.call) return void this.lateFor(args, [{ type: () => type }], new Map());
    const all = (type && defOf(type)?.members.get('.ctor')) || [];
    // A struct can always be made from nothing.
    if (!args.length && defOf(type)?.kind === 'struct' && !all.some((m) => m.params.length === 0)) return null;
    const hits = all.filter((m) => this.program.isOpenTo(this.ctx, m)).map((m) => ({ m, on: type }));
    const hit = hits.length ? this.pick(hits, args) : null;
    if (hit) this.lateFor(args, hit.m.params, bindings(type));
    this.late(args);
    return hit;
  }
  /** { Name = value, [key] = value } or { item, item } */
  initialised(n, type) {
    for (const k of n?.k || []) {
      const left = k.t === 'assignment_expression' && field(k, 'left');
      if (!left) {
        const adds = type && type.x !== '[]' ? this.membersOf(type, 'Add', true) : [];
        if (adds.length) {
          // new Rules { r => r.Name, { 1, 2 } } calls Add.
          const items = k.t === 'initializer_expression' ? k.k : [k];
          const args = this.args({ k: items.map((x) => ({ t: 'argument', s: x.s, e: x.e, k: [x] })) }, true);
          const hit = this.pick(adds, args);
          if (hit) this.lateFor(args, hit.m.params, bindings(hit.on), hit.m.generic);
          this.late(args);
        } else if (k.t === 'initializer_expression') this.initialised(k, type && elementOf(type, this.program));
        else this.ex(k, elementOf(type, this.program));
        continue;
      }
      let of;
      if (left.t === 'identifier') {
        const hits = type ? this.membersOf(type, this.text(left)) : [];
        of = hits.length ? this.valueOf(hits, left) : null;
      } else {
        const at =
          left.t === 'element_binding_expression' || left.t === 'bracketed_argument_list' ? left : field(left, 'subscript');
        if (at) of = this.element(type, at);
        else this.go(left);
      }
      const right = field(k, 'right');
      if (right?.t === 'initializer_expression') this.initialised(right, of);
      else this.ex(right, of);
    }
  }
  with_expression(n) {
    const type = this.ex(n.k[0]);
    for (const k of n.k.slice(1)) {
      const pairs = k.t === 'with_initializer' ? [k] : k.k;
      for (const p of pairs) {
        const [id, value] = p.t === 'assignment_expression' ? [field(p, 'left'), field(p, 'right')] : p.k;
        const hits = type && id?.t === 'identifier' ? this.membersOf(type, this.text(id)) : [];
        const of = hits.length ? this.valueOf(hits, id) : null;
        this.ex(value, of);
      }
    }
    return type;
  }
  array_creation_expression(n) {
    const type = this.type_(field(n, 'type'));
    each(field(n, 'type') || NOTHING, (k) => k.t === 'array_rank_specifier' && each(k, (x) => this.ex(x)));
    this.initialised(child(n, 'initializer_expression'), type);
    return type;
  }
  implicit_array_creation_expression(n) {
    const all = (child(n, 'initializer_expression')?.k || []).map((k) => this.ex(k));
    return simple('[]', [plain(this.together(all))]);
  }
  initializer_expression(n, wanted) {
    this.initialised(n, wanted);
    return wanted;
  }
  collection_expression(n, wanted) {
    const of = elementOf(wanted, this.program);
    each(n, (k) => this.ex(/^(collection_element|argument)$/.test(k.t) ? k.k[0] : k, of));
    return wanted;
  }
  anonymous_object_creation_expression(n) {
    const names = new Map();
    let name = null;
    for (const k of n.k) {
      if (k.f === 'name' || (k.t === 'identifier' && this.f.src.slice(k.e).match(/^\s*=[^=>]/))) name = this.text(k);
      else {
        const type = this.ex(k);
        names.set(name || this.text(nameIn(k) || k), type);
        name = null;
      }
    }
    return { ...simple('{}'), names };
  }
  assignment_expression(n) {
    const left = field(n, 'left');
    const right = field(n, 'right');
    if (left.t === 'tuple_expression' || left.t === 'declaration_expression') {
      const type = this.ex(right);
      this.unpack(left, type);
      return type;
    }
    const type = this.ex(left);
    this.ex(right, type);
    return type;
  }
  /** (var a, b) = pair */
  unpack(n, type) {
    const parts = n.t === 'tuple_expression' ? n.k.map((a) => a.k.at(-1)) : n.k.filter((k) => k.f !== 'type');
    const list = n.t === 'declaration_expression' && parts[0]?.t !== 'identifier' ? parts[0].k : parts;
    list.forEach((k, i) => {
      if (!k) return;
      const of = this.partOf(type, i, list.length);
      if (k.t === 'declaration_expression') {
        const own = field(k, 'type')?.t === 'implicit_type' ? of : this.type_(field(k, 'type'));
        const id = field(k, 'name');
        if (id?.t === 'identifier') this.let(this.text(id), own);
        else if (id) this.unpack(k, of);
      } else if (n.t === 'declaration_expression' && k.t === 'identifier') this.let(this.text(k), of);
      else if (/tuple_pattern|parenthesized_variable/.test(k.t)) this.names(k, of);
      else this.ex(k);
    });
  }
  partOf(type, i, count) {
    if (!type) return null;
    if (type.x === '(,)' || type.x === 'KeyValuePair') return type.args[i] || null;
    const take = this.membersOf(type, 'Deconstruct').filter((x) => x.m.params.length === count);
    if (take.length === 1) return put(take[0].m.params[i].type(), bindings(take[0].on));
    const main = type.d?.isRecord && type.d.members.get('.ctor')?.find((m) => m.isMain && m.params.length === count);
    return main ? put(main.params[i].type(), bindings(type)) : null;
  }
  /** var (a, (b, c)) */
  names(n, type) {
    const all = n.k.filter((k) => /identifier|tuple_pattern|discard/.test(k.t));
    all.forEach((k, i) => {
      if (k.t === 'identifier') this.let(this.text(k), this.partOf(type, i, all.length));
      else this.names(k, this.partOf(type, i, all.length));
    });
  }

  // ---- functions ----
  /** The type that all of these can be given for, as for the two sides of `a ? b : c`. */
  together(all) {
    // Of an array with a thousand numbers in it one is enough.
    const isMaybe = all.some((t) => t?.x === 'null');
    const isKnown = (known, t) => known.some((o) => o === t || (t?.value === undefined && o?.value === undefined && same(o, t)));
    const known = [];
    for (const t of all.length > 32 ? all.map(plain) : all) if (t?.x !== 'null' && !isKnown(known, t)) known.push(t);
    if (known.includes(null) || !known.length) return known.find(Boolean) && all.length < 2 ? known[0] : null;
    const fit = known.filter((t) => known.every((o) => o === t || same(o, t) || conversion(o, t, this) > 0));
    const best = fit.find((t) => fit.every((o) => same(o, t) || t.x !== 'object')) || null;
    return best && isMaybe ? maybe(best) : best;
  }
  functionOf(n, wanted) {
    return this[n.t](n, wanted);
  }
  lambda_expression(n, wanted) {
    // [Quiet] static async Task<Shop> ([Named] int id = Shop.First) => ...
    const marked = (x) => each(x, (k) => k.t === 'attribute_list' && this.go(k));
    marked(n);
    if (field(n, 'type')) this.type_(field(n, 'type'));
    return this.scoped(() => {
      const params = parametersOf(wanted) || [];
      const list = field(n, 'parameters');
      if (list?.t === 'implicit_parameter')
        this.scope.v.set(this.text(list), params[0] || null); // _ is a name here
      else
        (list?.k || []).forEach((p, i) => {
          marked(p);
          const type = field(p, 'type') ? this.type_(field(p, 'type')) : params[i];
          const last = p.k.at(-1);
          if (p.k.length > 1 && last !== field(p, 'name') && last !== field(p, 'type')) this.ex(last, type);
          const id = field(p, 'name') || (p.t === 'identifier' || p.t === 'implicit_parameter' ? p : null);
          if (id) this.let(this.text(id), type);
        });
      return this.functionBody(n, wanted);
    });
  }
  anonymous_method_expression(n, wanted) {
    return this.scoped(() => {
      this.declareParams(field(n, 'parameters'));
      return this.functionBody(n, wanted);
    });
  }
  isAsync(n) {
    return this.mods(n).has('async') || /^(static\s+)?async\b/.test(this.text(n));
  }
  functionBody(n, wanted) {
    const body = field(n, 'body') || child(n, 'block');
    if (!body) return null;
    const isAsync = this.isAsync(n);
    const result = isAsync ? withoutTask(resultOf(wanted)) : resultOf(wanted);
    let type = body.t === 'block' ? this.body(body, result) : this.ex(body, result);
    if (body.t === 'block' && !returnsValue(body)) type = isNeverDone(body) ? null : simple('void');
    if (!isAsync) return type;
    return type && simple('Task', type.x === 'void' ? [] : [type]);
  }
  local_function_statement(n) {
    const sign = this.localSign(n);
    this.let(this.text(field(n, 'name')), { fn: sign });
    this.scoped(() => {
      this.heads(n);
      const type = this.type_(field(n, 'type'));
      this.declareParams(field(n, 'parameters'), sign);
      const body = field(n, 'body');
      if (body) this.body(body, this.mods(n).has('async') ? withoutTask(type) : type);
    }, sign.ctx);
  }
  localSign(n) {
    const d = new Declarer(this.program, this.f);
    const sign = d.signature(n, this.ctx);
    return { ...sign, ctx: { f: this.f, generic: sign.generic, limits: sign.limits, up: this.ctx } };
  }

  // ---- statements ----
  block(n) {
    return this.scoped(() => {
      // A function inside a function may be called before it is written.
      for (const k of n.k)
        if (k.t === 'local_function_statement') this.let(this.text(field(k, 'name')), { fn: this.localSign(k) });
      each(n, (k) => this.ex(k));
      return null;
    });
  }
  global_statement(n) {
    for (const k of n.k) if (k.t === 'local_function_statement') this.let(this.text(field(k, 'name')), { fn: this.localSign(k) });
    each(n, (k) => this.ex(k));
    return null;
  }
  return_statement(n) {
    let s = this.scope;
    while (s && !s.returns) s = s.up;
    const type = n.k.length ? this.ex(n.k.at(-1), s?.returns.wanted) : null;
    if (s && n.k.length) s.returns.all.push(type);
    return null;
  }
  yield_statement(n) {
    let s = this.scope;
    while (s && !s.returns) s = s.up;
    each(n, (k) => this.ex(k, elementOf(s?.returns.wanted, this.program)));
    return null;
  }
  variable_declaration(n) {
    const type = this.type_(field(n, 'type'));
    for (const d of n.k) {
      if (d.t !== 'variable_declarator') continue;
      const id = field(d, 'name');
      let got = null;
      for (const k of d.k) {
        if (k === id || k.t === 'tuple_pattern') continue;
        if (k.t === 'bracketed_argument_list') this.args(k);
        else got = this.ex(k, type);
        if (!type && /^(lambda|anonymous_method)_expression$/.test(k.t)) got = this.naturally(k, got);
      }
      // const int size = 5: this is known to be 5 wherever it is used.
      const isConst = isNumber(type) && got?.value !== undefined && /^const\b/.test(this.text(n.p));
      if (id) this.letHere(this.text(id), isConst ? { ...type, value: got.value } : type || plain(got));
      else for (const k of d.k) if (k.t === 'tuple_pattern') this.names(k, got);
    }
    return null;
  }
  /** What is declared in `case 1:` is known in `case 2:` too. */
  letHere(name, type) {
    if (this.scope?.isSection && this.scope.up) this.scope.up.v.set(name, type || null);
    else this.let(name, type);
  }
  declaration_expression(n, wanted) {
    const type = field(n, 'type')?.t === 'implicit_type' ? wanted : this.type_(field(n, 'type'));
    const id = field(n, 'name');
    if (id?.t === 'identifier') this.let(this.text(id), type);
    else if (id) this.names(id, type);
    return type;
  }
  foreach_statement(n) {
    return this.scoped(() => {
      const over = this.ex(field(n, 'right'));
      const type = this.type_(field(n, 'type')) || elementOf(over, this.program);
      const left = field(n, 'left');
      if (left?.t === 'identifier') this.let(this.text(left), type);
      else if (left) this.names(left, type);
      this.embedded(field(n, 'body'));
      return null;
    });
  }
  /** A statement that belongs to another one: what it declares ends with it. */
  embedded(n) {
    this.scoped(() => this.ex(n));
  }
  if_statement(n) {
    // What the condition declares is known after it: if (x is not T t) return;
    this.ex(field(n, 'condition'));
    this.embedded(field(n, 'consequence'));
    if (field(n, 'alternative')) this.embedded(field(n, 'alternative'));
    return null;
  }
  for_statement(n) {
    return this.scoped(() => (each(n, (k) => (k.f === 'body' ? this.embedded(k) : this.ex(k))), null));
  }
  while_statement(n) {
    return this.for_statement(n);
  }
  do_statement(n) {
    return this.for_statement(n);
  }
  lock_statement(n) {
    return this.for_statement(n);
  }
  using_statement(n) {
    return this.for_statement(n);
  }
  fixed_statement(n) {
    return this.for_statement(n);
  }
  switch_section(n) {
    return this.scoped(() => {
      this.scope.isSection = true;
      for (const k of n.k) this.matching(k, this.switched);
      return null;
    });
  }
  switch_statement(n) {
    const old = this.switched;
    this.switched = this.ex(field(n, 'value'));
    this.embedded(field(n, 'body'));
    this.switched = old;
    return null;
  }
  switch_expression(n, wanted) {
    const on = this.ex(n.k[0]);
    const all = [];
    for (const arm of n.k.filter((k) => k.t === 'switch_expression_arm'))
      this.scoped(() => {
        const last = arm.k.at(-1);
        for (const k of arm.k) if (k !== last) this.matching(k, on);
        if (last.t !== 'throw_expression') all.push(this.ex(last, wanted));
        else this.ex(last);
      });
    return this.together(all) || wanted;
  }
  labeled_statement(n) {
    each({ k: n.k.slice(1) }, (k) => this.ex(k));
    return null;
  }
  goto_statement(n) {
    if (!/^goto\s+(case|default)/.test(this.text(n))) return null;
    each(n, (k) => this.ex(k));
    return null;
  }
  catch_clause(n) {
    return this.scoped(() => {
      for (const k of n.k) {
        if (k.t !== 'catch_declaration') this.ex(k);
        else {
          const type = this.type_(field(k, 'type'));
          if (field(k, 'name')) this.let(this.text(field(k, 'name')), type);
        }
      }
      return null;
    });
  }

  // ---- patterns ----
  is_pattern_expression(n) {
    const p = field(n, 'pattern');
    const on = this.ex(field(n, 'expression'));
    // In `it is Layout` a type goes before a property of that name.
    const id = p?.t === 'constant_pattern' && p.k[0]?.t === 'identifier' ? p.k[0] : null;
    if (id && lookName(this.program, this.text(id), 0, this.ctx)?.d) this.type_(id);
    else this.matching(p, on);
    return simple('bool');
  }
  /** A pattern, for a value of a type. What is no pattern is read as it is. */
  matching(p, on) {
    if (!p) return;
    const name = field(p, 'name');
    if (this.f.src[p.s] === '[') {
      // [first, .. var rest], which mend() may have written with round brackets.
      const parts = p.k.flatMap((k) =>
        k.t === 'positional_pattern_clause' ? k.k.map((s) => s.k.at(-1)) : k === name ? [] : [k],
      );
      for (const k of parts) this.matching(k, /\.\.\s*$/.test(this.f.src.slice(Math.max(0, k.s - 4), k.s)) ? on : elementOf(on, this.program)); // prettier-ignore
      if (name) this.let(this.text(name), on);
      return;
    }
    switch (p.t) {
      case 'declaration_pattern': {
        const written = field(p, 'type');
        const type = written?.t === 'implicit_type' ? on : this.type_(written);
        if (name) this.let(this.text(name), type);
        return;
      }
      case 'var_pattern':
        if (name?.t === 'identifier') this.let(this.text(name), on);
        else each(p, (k) => k.t === 'tuple_pattern' && this.names(k, on));
        return;
      case 'type_pattern':
        this.type_(field(p, 'type') || p.k[0]);
        return;
      case 'constant_pattern':
        this.ex(p.k[0], on);
        return;
      case 'recursive_pattern': {
        const type = field(p, 'type') ? this.type_(field(p, 'type')) : on;
        for (const c of p.k) {
          if (c.t === 'positional_pattern_clause')
            c.k.forEach((s, i) => this.matching(s.k.at(-1), this.partOf(type, i, c.k.length)));
          if (c.t !== 'property_pattern_clause') continue;
          for (const s of c.k) {
            const [id, ...rest] = s.k;
            if (!id) continue;
            let of = null;
            if (id.t === 'identifier' && type) {
              const hits = this.membersOf(type, this.text(id));
              of = hits.length ? this.valueOf(hits, id) : this.settled(this.access(type, id));
            } else if (id.t === 'member_access_expression' && type) of = this.chain(id, type);
            for (const r of rest) this.matching(r, of?.group ? null : of);
          }
        }
        if (name) this.let(this.text(name), type);
        return;
      }
      case 'and_pattern':
      case 'or_pattern':
      case 'negated_pattern':
      case 'parenthesized_pattern':
        each(p, (k) => this.matching(k, on));
        return;
      default:
        this.ex(p);
    }
  }
  /** { Owner.Name: "x" } */
  chain(n, type) {
    const e = field(n, 'expression');
    const on = e.t === 'member_access_expression' ? this.chain(e, type) : this.settled(this.access(type, e));
    return this.settled(this.access(on, field(n, 'name')));
  }

  // ---- other expressions ----
  as_expression(n) {
    this.ex(field(n, 'left'));
    return this.type_(field(n, 'right'));
  }
  is_expression(n) {
    this.ex(field(n, 'left'));
    this.type_(field(n, 'right'));
    return simple('bool');
  }
  cast_expression(n) {
    const type = this.type_(field(n, 'type'));
    this.ex(field(n, 'value'), type);
    return this.through(n, type);
  }
  /** What stands behind a pointer, where mend() has taken out the `*` that asks for it. */
  through(n, type) {
    if (type?.x !== '*' || !/\*\s*$/.test(this.f.src.slice(Math.max(0, n.s - 4), n.s))) return type;
    return n.p?.t === 'prefix_unary_expression' ? type : type.args[0];
  }
  typeof_expression(n) {
    this.type_(field(n, 'type'));
    return simple('Type');
  }
  sizeof_expression(n) {
    this.type_(field(n, 'type'));
    return simple('int');
  }
  default_expression(n, wanted) {
    return field(n, 'type') ? this.type_(field(n, 'type')) : wanted;
  }
  await_expression(n) {
    return withoutTask(this.ex(n.k.at(-1)));
  }
  parenthesized_expression(n, wanted) {
    const inner = n.k.find((k) => !SKIP.has(k.t) || /literal/.test(k.t));
    return this.through(n, this.ex(inner, wanted));
  }
  checked_expression(n, wanted) {
    return this.ex(n.k.at(-1), wanted);
  }
  ref_expression(n, wanted) {
    return this.ex(n.k.at(-1), wanted);
  }
  postfix_unary_expression(n, wanted) {
    return this.ex(n.k[0], wanted);
  }
  prefix_unary_expression(n) {
    const type = this.ex(n.k[0]);
    const op = this.text(n)[0];
    if (op === '!') return simple('bool');
    if (op === '^') return simple('Index');
    if (op === '*') return type?.x === '*' ? type.args[0] : null;
    if (op === '&' && type) return simple('*', [plain(type)]);
    if (/[-+~]/.test(op) && !/^(\+\+|--)/.test(this.text(n)) && type && !isNumber(type)) {
      const all = this.membersOf(surely(type), `op ${op}`).filter((x) => x.m.params.length === 1);
      if (all.length === 1) return put(all[0].m.type(), bindings(all[0].on));
    }
    if (/^(\+\+|--|&|\*)/.test(this.text(n)) || !isNumber(type)) return type;
    if (type.value === 2 ** 31 && op === '-') return { ...simple('int'), value: -type.value };
    if (type.value !== undefined && op === '-') return { ...type, value: -type.value };
    return op === '-' && type.x === 'uint' ? simple('long') : together(type, type);
  }
  throw_expression(n) {
    each(n, (k) => this.ex(k));
    return null;
  }
  conditional_expression(n, wanted) {
    this.ex(field(n, 'condition'));
    const sides = ['consequence', 'alternative'].filter((f) => field(n, f)?.t !== 'throw_expression');
    each(n, (k) => k.t === 'throw_expression' && k.f !== 'condition' && this.ex(k));
    // isNew ? new() : old: one of them says what the other is.
    const isOpen = (k) => k?.t === 'implicit_object_creation_expression' || (k?.t === 'default_expression' && !field(k, 'type'));
    const open = sides.map((f) => field(n, f)).filter(isOpen);
    const all = sides.map((f) => field(n, f)).filter((k) => !isOpen(k)).map((k) => this.ex(k, wanted)); // prettier-ignore
    const both = this.together(all);
    for (const k of open) this.ex(k, wanted || both);
    return both && isNumber(both) && all.length === 2 ? plain(both) : both || wanted;
  }
  binary_expression(n, wanted) {
    const [left, right] = [field(n, 'left'), field(n, 'right')];
    if (!left || !right) return (each(n, (k) => this.ex(k)), null);
    const between = (a, b) => this.f.src.slice(a.e, b.s).trim();
    const op = between(left, right);
    // Read<Shop>(1) in some places comes as (Read < Shop) > (1).
    if (op === '>' && /^(parenthesized|tuple)_expression$/.test(right.t) && left.t === 'binary_expression' && between(field(left, 'left'), field(left, 'right')) === '<') return this.calledAfterAll(left, right); // prettier-ignore
    const a = this.ex(field(n, 'left'));
    const b = this.ex(field(n, 'right'), op.includes('??') ? a || wanted : null);
    if (op.includes('??'))
      return a
        ? conversion(b, surely(a), this) !== 0 || !conversion(surely(a), b, this)
          ? surely(a)
          : b
        : b?.d && !wanted
          ? null
          : b;
    if (/==|!=|<|>|&&|\|\|/.test(op) && !/<<|>>/.test(op)) return simple('bool');
    const [x, y] = [surely(a), surely(b)];
    if (x?.x === '*' || y?.x === '*') return x?.x === '*' ? (y?.x === '*' ? simple('long') : x) : y;
    // XNamespace.None + "name" is no string, for what stands there says what it is.
    const isSaid = [x, y].some((t) => t && !PLAIN_SUM.has(t.x) && this.membersOf(t, `op ${op}`).length);
    if (op === '+' && !isSaid && (x?.x === 'string' || y?.x === 'string')) return simple('string');
    const orNull = (t) => (t && (a?.maybe || b?.maybe) ? maybe(t) : t);
    if (/^(<<|>>|>>>)$/.test(op) && isNumber(x)) return orNull(together(x, x));
    if (isNumber(x) && isNumber(y)) return orNull(together(x, y));
    if (x?.x === 'bool' && y?.x === 'bool') return orNull(simple('bool'));
    const enumOf = [x, y].find((t) => t && defOf(t)?.kind === 'enum');
    if (enumOf) return op === '-' && x && y && same(x, y) ? simple('int') : orNull(enumOf);
    const hits = [x, y].flatMap((on) => (on && defOf(on) ? this.program.members(on, `op ${op}`) : []));
    const hit = this.pick(hits.filter((h, k) => hits.findIndex((o) => o.m === h.m) === k), [{ type: x }, { type: y }]); // prettier-ignore
    return hit ? orNull(put(hit.m.type(), bindings(hit.on))) : null;
  }
  calledAfterAll(left, right) {
    let fn = field(left, 'left');
    // new Pair<(int, Shop)>(1)
    const isNew = fn.t === 'object_creation_expression' && field(fn, 'type');
    if (isNew) fn = isNew;
    const type = fn.t === 'cast_expression' ? this.type_(field(fn, 'type')) : null;
    if (type) fn = field(fn, 'value');
    const of = field(left, 'right');
    const parts = of.t === 'tuple_expression' ? of.k.map((a) => a.k.at(-1)).filter(Boolean) : null;
    const given = parts
      ? simple(
          '(,)',
          parts.map((p) => this.type_(p.t === 'declaration_expression' ? field(p, 'type') : p)),
        )
      : this.type_(of);
    if (parts) given.names = parts.map((p) => (p.t === 'declaration_expression' ? this.text(field(p, 'name')) : null));
    const list = right.t === 'tuple_expression' ? right : { k: [{ t: 'argument', s: right.s, e: right.e, k: right.k }] };
    if (isNew) {
      const is = fn.t === 'identifier' ? lookName(this.program, this.text(fn), 1, this.ctx) : null;
      if (is?.d) this.note(fn, is.d.sym);
      const made = is && { ...is, args: [given] };
      this.given(list, made);
      return made;
    }
    const called = fn.t === 'member_access_expression' ? this.dotted(fn, true) : this.go(fn);
    const args = this.args(list, true);
    const v = this.call(called && { ...called, args: [given] }, args);
    this.late(args);
    return type || v;
  }
  tuple_expression(n, wanted) {
    const args = n.k.map((a, i) => this.ex(a.k.at(-1), wanted?.x === '(,)' ? wanted.args[i] : null));
    // (shop, item.Price) has a part called shop and one called Price.
    const names = n.k.map((a) => {
      const id = field(a, 'name') || nameIn(a.k.at(-1));
      return id && this.text(id);
    });
    return { ...simple('(,)', args), names: names.map((x, i) => (names.indexOf(x) === i && names.lastIndexOf(x) === i ? x : null)) }; // prettier-ignore
  }
  interpolated_string_expression(n) {
    each(n, (k) => k.t === 'interpolation' && each(k, (x) => this.ex(x)));
    return { ...simple('string'), isPattern: n.k.some((k) => k.t === 'interpolation') };
  }
  string_literal(n) {
    return /"u8$/i.test(this.text(n)) ? simple('ReadOnlySpan', [simple('byte')]) : simple('string');
  }
  raw_string_literal(n) {
    return this.string_literal(n);
  }
  verbatim_string_literal() {
    return simple('string');
  }
  character_literal() {
    return simple('char');
  }
  boolean_literal() {
    return simple('bool');
  }
  null_literal() {
    return simple('null');
  }
  integer_literal(n) {
    const text = this.text(n).toLowerCase().replaceAll('_', '');
    const [, digits, end] = /^(0x[\da-f]+|0b[01]+|\d+)([ul]*)$/.exec(text) || [null, '0', ''];
    const value = Number(digits);
    const isWide = value > 2 ** 32 - 1;
    const isUnsigned = end.includes('u') || (value > 2 ** 31 - 1 && !isWide && !end.includes('l')) || value > 2 ** 63 - 1;
    const isLong = end.includes('l') || isWide;
    return { ...simple(`${isUnsigned ? 'u' : ''}${isLong ? 'long' : 'int'}`), value };
  }
  real_literal(n) {
    return simple(/[mM]$/.test(this.text(n)) ? 'decimal' : /[fF]$/.test(this.text(n)) ? 'float' : 'double');
  }
  query_expression(n) {
    return this.scoped(() => {
      let type = null;
      let of = null; // what the whole of it is made of
      for (const c of n.k) {
        const into = child(c, 'join_into_clause')?.k[0];
        const id = field(c, 'name') || (/^(join|let)_clause$/.test(c.t) ? child(c, 'identifier') : null);
        const rest = c.k.filter((k) => k !== id && k.f !== 'type');
        if (c.t === 'from_clause' || c.t === 'join_clause') {
          const own = this.type_(field(c, 'type'));
          const [over, ...more] = rest.filter((k) => k.t !== 'join_into_clause');
          const all = this.ex(over);
          const made = this.madeOf(all);
          of ||= made;
          const one = own || made.one;
          if (id) this.let(this.text(id), one);
          for (const k of more) this.ex(k);
          if (into) this.let(this.text(into), made.all(one));
        } else if (c.t === 'let_clause') this.let(this.text(id), this.ex(rest.at(-1)));
        else if (c.t === 'select_clause') type = this.ex(c.k.at(-1));
        else if (c.t === 'group_clause') {
          const [what, by] = c.k.map((k) => this.ex(k));
          type = simple('IGrouping', [by || null, what]);
        } else if (c.t === 'identifier')
          this.let(this.text(c), type); // ... into name
        else each(c, (k) => this.ex(k));
      }
      return of ? of.all(type) : null;
    });
  }
  /** What `from x in all` goes over: what x is, and what `select y` makes of it. */
  madeOf(type) {
    const one = elementOf(type, this.program);
    if (one || !type) {
      const isAsked = type && this.program.above(type).some((t) => t.x === 'IQueryable');
      return { one, all: (x) => simple(isAsked ? 'IQueryable' : 'IEnumerable', [x]) };
    }
    // It says itself what that is, or an extension does: static Parser<U> Select<T, U>(this Parser<T> it, Func<T, U> f)
    const own = this.membersOf(type, 'Select', true).map((x) => ({ ...x, f: x.m.params[0] }));
    const more = (this.program.extensions.get('Select') || []).filter((m) => this.program.reaches(this.f, m.file) && this.suits(m, type)).map((m) => ({ m, on: null, f: m.params[1] })); // prettier-ignore
    const [hit] = [...own, ...more].filter((x) => x.f && x.m.generic.length && parametersOf(x.f.type())?.length === 1);
    if (!hit) return { one: null, all: () => null };
    const known = hit.on ? bindings(hit.on) : new Map(hit.m.generic.map((g) => [g, null]));
    if (!hit.on) this.learnFrom(hit.m.params[0].type(), type, known);
    const [takes] = parametersOf(hit.f.type());
    const gives = resultOf(hit.f.type());
    return { one: put(takes, known), all: (x) => gives?.p && put(hit.m.type(), new Map([...known, [gives.p, x]])) };
  }
  attribute(n) {
    const id = field(n, 'name');
    const last = id.t === 'qualified_name' ? field(id, 'name') : id;
    const base = last.t === 'generic_name' ? last.k[0] : last;
    // Only what is an attribute is meant, whatever else has the name: Shop.Rules.Checked is Shop.Rules.CheckedAttribute.
    const isAttribute = (t) => t && t.ns === undefined && (t.d ? this.program.above(t).some((b) => !defOf(b) || b.x === 'Attribute') : defOf(t) || t.isStrange); // prettier-ignore
    const args = last === base ? [] : last.k[1].k.map((k) => this.type_(k));
    const on = id.t === 'qualified_name' ? this.type_(field(id, 'qualifier'), true) : null;
    const named = (name) => {
      if (!on) return lookName(this.program, name, args.length, this.ctx);
      if (on.ns === undefined) return on.d ? this.program.nested(on, name, args.length, this.ctx) : null;
      const d = this.program.nearest(this.program.spaces.get(on.ns)?.get(name), args.length, this.ctx);
      return d && { d, args: [] };
    };
    const name = this.text(base);
    const isExact = this.f.src[base.s] === '@'; // [@Quiet] is no QuietAttribute
    let type = (isExact ? [name] : [`${name}Attribute`, name]).map(named).find(isAttribute) || null;
    if (type?.d) this.note(base, type.d.sym);
    if (type && args.length) type = { ...type, args };
    const list = child(n, 'attribute_argument_list');
    const given = [];
    for (const a of list?.k || []) {
      const set = a.k[0]?.t === 'assignment_expression' && field(a.k[0], 'left');
      if (!set) given.push(a);
      else {
        const hits = type ? this.membersOf(type, this.text(set)) : [];
        const of = hits.length ? this.valueOf(hits, set) : null;
        this.ex(field(a.k[0], 'right'), of);
      }
    }
    this.args({ k: given });
    return null;
  }
}
