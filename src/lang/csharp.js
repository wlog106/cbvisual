// C#: enough of a type checker to say which method `x.Run()` means. Classes are found by namespace and not
// by file, so this has two passes of its own, as Go has. Pass 1 declares every type and what it holds.
// Pass 2 reads the code, follows the types of expressions and records what each name stands for.
// The rule throughout: a missing arrow is better than a wrong one.
import { child, field } from '../parse.js';
import { memberOutside } from './csharp-library.js';
import { SKIP, each, found } from './walk.js';
import { ELEMENTS, conversion, elementOf, simple, surely, together, withoutTask } from './csharp-types.js';
import { Program, bindings, lookType, parametersOf, put, resultOf, selfOf, spaceFrom, staticOf, typeOf } from './csharp-names.js';
import { Declarer } from './csharp-declare.js';
import { Caller } from './csharp-calls.js';

const NOTHING = { k: [] };
const TYPE = /^(class|struct|record|interface|enum|delegate)_declaration$/;

const KEEP = 12_000_000; // characters of source whose trees are kept between the passes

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
    if (found(sym)) this.program.table.ref(this.f, node, sym, this.from);
  }
  /** Read a type, with arrows for the names in it. */
  type_(n) {
    return typeOf(this.program, n, this.ctx, (node, d) => this.note(node, d.sym));
  }

  // ---- declarations ----
  using(n) {
    const target = n.k.filter((k) => k.f !== 'name' && !SKIP.has(k.t)).at(-1);
    if (target && (field(n, 'name') || /\bstatic\b/.test(this.text(n)))) typeOf(this.program, target, { ...this.ctx, says: [] }, (node, d) => this.note(node, d.sym)); // prettier-ignore
  }
  other(n) {
    if (n.t === 'global_statement') {
      this.f.entry = true;
      this.scope ||= { up: null, v: new Map() }; // a program without a class around it
      this.go(n);
    } else if (n.t === 'attribute_list' || n.t === 'global_attribute') this.go(n);
  }
  type(n) {
    const at = this.f.cs.at.get(n.s);
    if (!at?.part) return;
    const { t, part } = at;
    this.within(part.sym, () =>
      this.scoped(() => {
        this.scope.isType = true;
        this.heads(n);
        const list = child(n, 'parameter_list');
        const main = t.members.get('.ctor')?.find((m) => m.at === n.s);
        if (n.t === 'delegate_declaration') this.type_(field(n, 'type'));
        if (list) this.declareParams(list, n.t === 'delegate_declaration' ? t.call : main);
        for (const b of (child(n, 'base_list') || NOTHING).k) {
          if (b.t === 'primary_constructor_base_type') each(b, (k) => (k.t === 'argument_list' ? this.args(k) : this.type_(k)));
          else if (b.t === 'argument_list') this.args(b);
          else this.type_(b);
        }
        for (const m of (field(n, 'body') || NOTHING).k) this.member(m, t);
      }, part.ctx),
    );
  }
  /** What stands before a declaration, and the limits of its type parameters. */
  heads(n) {
    for (const k of n.k) {
      if (k.t === 'attribute_list') this.go(k);
      else if (k.t === 'type_parameter_constraints_clause') for (const c of k.k.slice(1)) this.type_(field(c, 'type'));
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
  member(m, t) {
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
          if (list) this.declareParams(list, mine?.params ? mine : null);
          const call = child(m, 'constructor_initializer');
          if (call) this.chained(call, t);
          const result = this.mods(m).has('async') ? withoutTask(type) : type;
          if (field(m, 'accessors')) this.let('value', type);
          for (const k of m.k) {
            if (k.t === 'block' || k.t === 'arrow_expression_clause' || k.t === 'accessor_list') this.body(k, result);
            else if (k.f === 'value' && k.t !== 'arrow_expression_clause') this.ex(k, type);
          }
        },
        { f: this.f, generic, limits: known?.limits, up: this.ctx },
      );
    });
  }
  /** : this(1) or : base(1) */
  chained(n, t) {
    const list = child(n, 'argument_list');
    const m = /\b(this|base)\s*$/.exec(this.f.src.slice(n.s, list?.s ?? n.e));
    const args = this.args(list, true);
    const type = m && (m[1] === 'this' ? selfOf(t) : this.baseOf(t));
    const at = m && { s: n.s + m.index, e: n.s + m.index + 4 };
    const hit = type?.d && this.pick(this.program.members({ d: type.d, args: type.args, own: true }, '.ctor').filter((x) => x.on.d === type.d), args); // prettier-ignore
    if (hit) this.note(at, hit.m.sym);
    this.late(args, hit);
  }
  baseOf(t) {
    return this.program.basesOf(t).find((b) => !b.d || /^(class|record)$/.test(b.d.kind)) || null;
  }
  /** A body, and what it returns: the type of the first value that is known. */
  body(n, wanted = null) {
    return this.scoped(() => {
      this.scope.returns = { wanted, type: null };
      const { returns } = this.scope;
      if (n.t === 'arrow_expression_clause') {
        returns.type = this.ex(
          n.k.find((k) => !SKIP.has(k.t)),
          wanted,
        );
      } else this.go(n);
      return returns.type;
    });
  }

  // ---- statements and expressions ----
  /** The type of an expression; the names in it get their arrows. `wanted`: the type of the place that it is for. */
  ex(n, wanted = null) {
    const v = this.go(n, wanted);
    if (!v) return null;
    if (v.group) {
      // A method without a call: when there is only one, that is the one.
      if (v.group.length === 1) this.note(v.at, v.group[0].m.sym);
      else {
        const takes = parametersOf(wanted)?.length;
        const fit = v.group.filter((x) => x.m.params.length === takes);
        if (takes !== undefined && fit.length === 1) this.note(v.at, fit[0].m.sym);
      }
      return null;
    }
    if (v.ns !== undefined || v.isType) return null;
    return v;
  }
  /** Of a name before a dot: a type, a namespace { ns }, a type itself { isType, type }, or methods { group }. */
  go(n, wanted = null) {
    if (!n || (SKIP.has(n.t) && n.t !== 'string_literal' && n.t !== 'raw_string_literal')) return null;
    const how = this[n.t];
    if (how) return how.call(this, n, wanted);
    for (const k of n.k) {
      const v = this.go(k);
      if (v?.group?.length === 1) this.note(v.at, v.group[0].m.sym);
    }
    return null;
  }

  identifier(n) {
    const name = this.text(n);
    const known = this.local(name);
    if (known !== undefined) return known;
    return this.nameHere(name, n, 0);
  }
  /** A bare name: what the types around have, then types, then what `using static` brings, then namespaces. */
  nameHere(name, n, arity) {
    const { program } = this;
    const nsOrType = () => {
      const type = lookType(program, name, arity, this.ctx);
      if (type?.d) return (this.note(n, type.d.sym), { isType: true, type });
      return null;
    };
    for (let c = this.ctx; c; c = c.up) {
      if (!c.type) continue;
      const hits = program.members(selfOf(c.type), name);
      if (hits.length && (!arity || hits[0].m.kind === 'method')) return this.valueOf(hits, n);
      if (!arity && c.generic?.includes(name)) return { isType: true, type: { p: name } };
    }
    const type = nsOrType();
    if (type) return type;
    for (let c = this.ctx; c; c = c.up)
      for (const { statics } of c.says || []) {
        const hits = statics.flatMap((s) => {
          const on = staticOf(program, s, this.f);
          return on?.d ? program.members(on, name).filter((x) => x.m.isStatic) : [];
        });
        if (hits.length) return this.valueOf(hits, n);
      }
    const ns = spaceFrom(program, name, this.ctx);
    if (ns) return { ns };
    const isOutside = /^[A-Z]/.test(name) && !this.isInOpenType();
    return isOutside ? { isType: true, type: simple(name) } : null;
  }
  /** May a name come from a base class that is not in the repository? */
  isInOpenType() {
    for (let c = this.ctx; c; c = c.up) if (c.type && this.program.above(selfOf(c.type)).some((b) => !b.d && !/^I[A-Z]/.test(b.x || ''))) return true; // prettier-ignore
    return false;
  }
  /** What members stand for: a type, or methods that are still to be told apart. */
  valueOf(hits, at) {
    if (hits[0].m.kind === 'method') return { group: hits, at };
    const [{ m, on }] = hits;
    this.note(at, m.sym);
    return put(m.type(), bindings(on));
  }
  generic_name(n) {
    const [id, list] = n.k;
    const args = list.k.map((k) => this.type_(k));
    const v = this.nameHere(this.text(id), id, list.k.length);
    if (v?.group) return { ...v, args };
    return v?.isType ? { isType: true, type: { ...v.type, args } } : v;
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
    for (let c = this.ctx; c; c = c.up) if (c.type) return this.baseOf(c.type) || simple('object');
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
      const d = program.nearest(program.spaces.get(on.ns)?.get(name), args?.length || 0, this.f);
      if (d) return (this.note(id, d.sym), { isType: true, type: { d, args: args || [] } });
      const full = on.ns ? `${on.ns}.${name}` : name;
      return program.spaces.has(full) ? { ns: full } : { isType: true, type: simple(name, args || []) };
    }
    if (on.group) return null;
    let type = on.isType ? on.type : on;
    if (type.maybe) {
      if (name === 'HasValue') return simple('bool');
      type = surely(type);
      if (name === 'Value' || name === 'GetValueOrDefault') return isCall ? { fn: { params: [], type: () => type } } : type;
    }
    const hits = this.membersOf(type, name, isCall);
    if (hits.length) {
      const v = this.valueOf(hits, id);
      return v?.group ? { ...v, args, on: type, isType_: on.isType } : v;
    }
    if (on.isType && type.d) {
      const d = program.nested(type, name, args?.length || 0, this.f);
      if (d) return (this.note(id, d.sym), { isType: true, type: { d, args: args || [] } });
    }
    return { outside: type, name, args, at: id, isType_: on.isType };
  }
  /** Members of a type; those of a type parameter are what its limits have. */
  membersOf(type, name, isCall = false) {
    if (type.d) return this.program.members(type, name, isCall);
    if (!type.p) return [];
    for (const limit of this.limitsOf(type.p)) {
      const hits = limit.p === type.p ? [] : this.membersOf(limit, name, isCall);
      if (hits.length) return hits;
    }
    return [];
  }
  limitsOf(p) {
    for (let c = this.ctx; c; c = c.up) if (c.generic?.includes(p)) return (c.limits || c.type?.limits)?.get(p)?.() || [];
    return [];
  }
  /** A value that is not called: what a library is known to have, else nothing. */
  settled(v) {
    if (v?.outside) return memberOutside(v.outside, v.name, null, this) || null;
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
    if (n.t !== 'identifier' || this.local(this.text(n)) !== undefined) return null;
    const { program } = this;
    const name = this.text(n);
    for (let c = this.ctx; c; c = c.up) {
      const hits = c.type ? program.members(selfOf(c.type), name) : [];
      if (!hits.length) continue;
      const type = hits[0].m.kind === 'method' ? null : surely(hits[0].m.type());
      if (!type || (type.d ? type.d.name : type.x) !== name) return null;
      const id = this.text(next.t === 'generic_name' ? next.k[0] : next);
      // Of a type from elsewhere it is not known which it is, but an extension needs a value.
      if (!type.d) return program.extensions.has(id) ? null : { isType: true, type };
      const isOfType = this.membersOf(type, id).some((x) => x.m.isStatic) || type.d.nested.has(id);
      if (!isOfType) return null;
      this.note(n, type.d.sym);
      return { isType: true, type };
    }
    return null;
  }
  conditional_access_expression(n) {
    const on = this.ex(field(n, 'condition'));
    const old = this.bound;
    this.bound = surely(on);
    const v = this.ex(n.k.filter((k) => k.f !== 'condition').at(-1));
    this.bound = old;
    return v;
  }
  member_binding_expression(n) {
    return this.settled(this.access(this.bound, field(n, 'name')));
  }
  element_binding_expression(n) {
    this.args(n);
    return elementOf(this.bound, this.program);
  }
  element_access_expression(n) {
    const on = this.ex(field(n, 'expression'));
    const args = this.args(field(n, 'subscript'));
    if (!on) return null;
    const hits = this.membersOf(on, '[]');
    const hit = hits.length && this.pick(hits, args);
    if (hit) return put(hit.m.type(), bindings(hit.on));
    if (hits.length) return null;
    const pairs = this.program.above(on).find((t) => ELEMENTS.pairs.has(t.x));
    return pairs ? pairs.args[1] || null : elementOf(on, this.program);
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
    const args = this.args(list, true);
    if (type?.d?.call) return void this.lateFor(args, [{ type: () => type }], new Map());
    const hits = type?.d ? (type.d.members.get('.ctor') || []).map((m) => ({ m, on: type })) : [];
    const hit = hits.length && this.pick(hits, args);
    if (hit) this.lateFor(args, hit.m.params, bindings(type));
    this.late(args);
    this.initialised(field(n, 'initializer') || child(n, 'initializer_expression'), type);
  }
  /** { Name = value, [key] = value } or { item, item } */
  initialised(n, type) {
    for (const k of n?.k || []) {
      const left = k.t === 'assignment_expression' && field(k, 'left');
      if (!left) {
        if (k.t === 'initializer_expression') this.initialised(k, null);
        else if (type?.d) {
          // new Rules { r => r.Name } calls Add.
          const args = this.args({ k: [{ t: 'argument', k: [k] }] }, true);
          const hit = this.pick(this.membersOf(type, 'Add', true), args);
          if (hit) this.lateFor(args, hit.m.params, bindings(hit.on), hit.m.generic);
          this.late(args);
        } else this.ex(k, elementOf(type, this.program));
        continue;
      }
      let of;
      if (left.t === 'identifier') {
        const hits = type ? this.membersOf(type, this.text(left)) : [];
        if (hits.length) of = this.valueOf(hits, left);
        else of = type && !type.d ? memberOutside(type, this.text(left), null, this) : null;
      } else {
        this.go(left);
        of = type && ELEMENTS.pairs.has(type.x) ? type.args[1] : elementOf(type, this.program);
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
    let of = null;
    for (const k of child(n, 'initializer_expression')?.k || []) of = this.ex(k) || of;
    return simple('[]', [of]);
  }
  initializer_expression(n, wanted) {
    this.initialised(n, wanted);
    return wanted;
  }
  collection_expression(n, wanted) {
    const of = elementOf(wanted, this.program);
    each(n, (k) => this.ex(k.t === 'collection_element' ? k.k[0] : k, of));
    return wanted;
  }
  anonymous_object_creation_expression(n) {
    const names = new Map();
    let name = null;
    for (const k of n.k) {
      if (k.f === 'name' || (k.t === 'identifier' && this.f.src.slice(k.e).match(/^\s*=[^=>]/))) name = this.text(k);
      else {
        const type = this.ex(k);
        names.set(name || this.text(k.t === 'member_access_expression' ? field(k, 'name') : k), type);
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
    const main = type.d?.isRecord && type.d.members.get('.ctor')?.find((m) => m.params.length === count);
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
  lambda_expression(n, wanted) {
    return this.scoped(() => {
      const params = parametersOf(wanted) || [];
      const list = field(n, 'parameters');
      if (list?.t === 'implicit_parameter') this.let(this.text(list), params[0]);
      else
        (list?.k || []).forEach((p, i) => {
          const type = field(p, 'type') ? this.type_(field(p, 'type')) : params[i];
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
    const type = body.t === 'block' ? this.body(body, result) : this.ex(body, result);
    return isAsync ? simple('Task', type ? [type] : []) : type;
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
    if (s) s.returns.type ||= type;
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
      }
      if (id) this.let(this.text(id), type || got);
      else for (const k of d.k) if (k.t === 'tuple_pattern') this.names(k, got);
    }
    return null;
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
      this.ex(field(n, 'body'));
      return null;
    });
  }
  for_statement(n) {
    return this.scoped(() => (each(n, (k) => this.ex(k)), null));
  }
  using_statement(n) {
    return this.for_statement(n);
  }
  fixed_statement(n) {
    return this.for_statement(n);
  }
  switch_section(n) {
    return this.scoped(() => {
      for (const k of n.k) this.matching(k, this.switched);
      return null;
    });
  }
  switch_statement(n) {
    const old = this.switched;
    this.switched = this.ex(field(n, 'value'));
    this.ex(field(n, 'body'));
    this.switched = old;
    return null;
  }
  switch_expression(n, wanted) {
    const on = this.ex(n.k[0]);
    let type = null;
    for (const arm of n.k.slice(1))
      this.scoped(() => {
        const last = arm.k.at(-1);
        for (const k of arm.k) if (k !== last) this.matching(k, on);
        type = this.ex(last, wanted) || type;
      });
    return type || wanted;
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
    this.matching(field(n, 'pattern'), this.ex(field(n, 'expression')));
    return simple('bool');
  }
  /** A pattern, for a value of a type. What is no pattern is read as it is. */
  matching(p, on) {
    if (!p) return;
    const name = field(p, 'name');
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
              of = hits.length ? this.valueOf(hits, id) : memberOutside(type, this.text(id), null, this);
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
      case 'list_pattern':
        each(p, (k) => this.matching(k, p.t === 'list_pattern' ? elementOf(on, this.program) : on));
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
    return type;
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
    return this.ex(
      n.k.find((k) => !SKIP.has(k.t) || /literal/.test(k.t)),
      wanted,
    );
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
    return this.text(n).startsWith('!') ? simple('bool') : type;
  }
  throw_expression(n) {
    each(n, (k) => this.ex(k));
    return null;
  }
  conditional_expression(n, wanted) {
    this.ex(field(n, 'condition'));
    const a = this.ex(field(n, 'consequence'), wanted);
    const b = this.ex(field(n, 'alternative'), wanted);
    return (a?.x === 'null' ? b : a) || b || wanted;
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
    if (a?.x === 'string' || b?.x === 'string') return simple('string');
    if (a?.d?.kind === 'enum' || (a?.x && a.x === b?.x)) return a;
    if (a?.x && b?.x && together(surely(a), surely(b))) return together(surely(a), surely(b));
    const hits = [a, b].flatMap((on) => (on?.d ? this.program.members(surely(on), `op ${op}`) : []));
    const hit = this.pick(hits.filter((h, i) => hits.findIndex((o) => o.m === h.m) === i), [{ type: a }, { type: b }]); // prettier-ignore
    return hit ? put(hit.m.type(), bindings(hit.on)) : null;
  }
  calledAfterAll(left, right) {
    let fn = field(left, 'left');
    const type = fn.t === 'cast_expression' ? this.type_(field(fn, 'type')) : null;
    if (type) fn = field(fn, 'value');
    const of = field(left, 'right');
    const parts = of.t === 'tuple_expression' ? of.k.map((a) => a.k.at(-1)) : null;
    const given = parts
      ? simple(
          '(,)',
          parts.map((p) => this.type_(p.t === 'declaration_expression' ? field(p, 'type') : p)),
        )
      : this.type_(of);
    if (parts) given.names = parts.map((p) => (p.t === 'declaration_expression' ? this.text(field(p, 'name')) : null));
    const called = fn.t === 'member_access_expression' ? this.dotted(fn, true) : this.go(fn);
    const args = this.args(
      right.t === 'tuple_expression' ? right : { k: [{ t: 'argument', s: right.s, e: right.e, k: right.k }] },
      true,
    );
    const v = this.call(called && { ...called, args: [given] }, args);
    this.late(args);
    return type || v;
  }
  tuple_expression(n, wanted) {
    const args = n.k.map((a, i) => this.ex(a.k.at(-1), wanted?.x === '(,)' ? wanted.args[i] : null));
    return { ...simple('(,)', args), names: n.k.map((a) => (field(a, 'name') ? this.text(field(a, 'name')) : null)) };
  }
  interpolated_string_expression(n) {
    each(n, (k) => k.t === 'interpolation' && each(k, (x) => this.ex(x)));
    return simple('string');
  }
  string_literal() {
    return simple('string');
  }
  raw_string_literal() {
    return simple('string');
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
    const text = this.text(n).toLowerCase();
    const [isUnsigned, isLong] = [/u/.test(text), text.includes('l')];
    return isUnsigned || isLong
      ? simple(`${isUnsigned ? 'u' : ''}${isLong ? 'long' : 'int'}`)
      : { ...simple('int'), isWritten: true };
  }
  real_literal(n) {
    return simple(/[mM]$/.test(this.text(n)) ? 'decimal' : /[fF]$/.test(this.text(n)) ? 'float' : 'double');
  }
  query_expression(n) {
    return this.scoped(() => {
      let type = null;
      for (const c of n.k) {
        const id = field(c, 'name');
        const rest = c.k.filter((k) => k !== id && k.f !== 'type');
        if (c.t === 'from_clause' || c.t === 'join_clause') {
          const own = this.type_(field(c, 'type'));
          const [over, ...more] = rest.filter((k) => k.t !== 'join_into_clause');
          const of = own || elementOf(this.ex(over), this.program);
          const first = id || c.k.find((k) => k.t === 'identifier');
          if (first) this.let(this.text(first), of);
          for (const k of more) this.ex(k);
        } else if (c.t === 'let_clause') this.let(this.text(id), this.ex(rest.at(-1)));
        else if (c.t === 'select_clause') type = this.ex(c.k.at(-1));
        else each(c, (k) => this.ex(k));
      }
      return simple('IEnumerable', [type]);
    });
  }
  attribute(n) {
    const id = field(n, 'name');
    const last = id.t === 'qualified_name' ? field(id, 'name') : id;
    const base = last.t === 'generic_name' ? last.k[0] : last;
    let type;
    if (id.t === 'identifier') {
      const long = lookType(this.program, `${this.text(id)}Attribute`, 0, this.ctx);
      type = long?.d ? long : lookType(this.program, this.text(id), 0, this.ctx);
      if (type?.d) this.note(base, type.d.sym);
    } else type = this.type_(id);
    const list = child(n, 'attribute_argument_list');
    const args = [];
    for (const a of list?.k || []) {
      const set = a.k[0]?.t === 'assignment_expression' && field(a.k[0], 'left');
      if (!set) args.push(a);
      else {
        const hits = type ? this.membersOf(type, this.text(set)) : [];
        const of = hits.length ? this.valueOf(hits, set) : null;
        this.ex(field(a.k[0], 'right'), of);
      }
    }
    this.args({ k: args });
    return null;
  }
}
