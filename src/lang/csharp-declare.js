// The first pass over C#: every type, what it holds, and what it builds on. Bodies are left for the second.
import { RUNS } from '../entries.js';
import { child, countErrors, field } from '../parse.js';
import { SKIP, found } from './walk.js';
import { selfOf, typeOf } from './csharp-names.js';
import { simple } from './csharp-types.js';

export { RUNS };

const NOTHING = { k: [] };
const TYPE = /^(class|struct|record|interface|enum|delegate)_declaration$/;

/** extension(Shop shop) { ... }: see EXTENSION in csharp-mend.js. */
export const isBlock = (f, n) => n.t === 'class_declaration' && /^extension\b/.test(f.src.slice(n.s, n.s + 10));

/** What files have in common in both passes: where one is, in namespaces and types. */
export class Walker {
  constructor(program, f) {
    this.program = program;
    this.f = f;
  }
  text(n) {
    return n ? this.f.src.slice(n.s, n.e).replace(/^@/, '') : '';
  }
  mods(n) {
    return new Set(n.k.filter((k) => k.t === 'modifier').map((k) => this.text(k)));
  }
  file(root) {
    const { f, program } = this;
    f.cs ||= { at: new Map(), says: new Map() };
    const says = this.saysOf(root, '#file');
    this.ctx = { f, space: '', says: [says, program.globalOf(f)], up: null };
    this.inside(root);
  }
  /** The `using` lines of a file or a namespace: they are read in the first pass only. */
  saysOf(n, key) {
    const { says } = this.f.cs;
    if (!says.has(key)) says.set(key, { usings: [], aliases: new Map(), statics: [] });
    return says.get(key);
  }
  inside(n) {
    const old = this.ctx;
    let last = null; // the namespace that ended before this
    for (const k of n.k) {
      if (k.t === 'using_directive') this.using(k);
      else if (k.t === 'file_scoped_namespace_declaration')
        this.enter(k); // up to the end of the file
      else if (k.t === 'namespace_declaration') {
        const was = this.ctx;
        this.enter(k);
        this.inside(field(k, 'body') || NOTHING);
        last = this.ctx;
        this.ctx = was;
      } else if (TYPE.test(k.t)) {
        // Where the grammar lost count of the brackets, a namespace seems to end too early. The indent knows better.
        const was = this.ctx;
        if (last && n.t === 'compilation_unit' && /[ \t]/.test(this.f.src[k.s - 1]) && countErrors(n)) this.ctx = last;
        this.type(k);
        this.ctx = was;
      } else this.other(k);
    }
    this.ctx = old;
  }
  enter(n) {
    const { f, program } = this;
    const name = this.text(field(n, 'name')).replace(/\s/g, '');
    const parts = name.split('.');
    const outer = this.ctx.space;
    for (const [i] of parts.entries()) {
      const space = [outer, ...parts.slice(0, i + 1)].filter(Boolean).join('.');
      program.space(space);
      const isLast = i === parts.length - 1;
      this.ctx = { f, space, says: isLast ? [this.saysOf(n, n.s)] : [], up: this.ctx };
    }
  }
}

const isStatic = (mods) => mods.has('static') || mods.has('const');
/** Who may use it. `other` is what holds when nothing is said. */
function accessOf(mods, other) {
  if (mods.has('public')) return 'public';
  if (mods.has('file')) return 'file';
  if (mods.has('protected')) return mods.has('internal') ? 'protected internal' : mods.has('private') ? 'private protected' : 'protected'; // prettier-ignore
  return mods.has('internal') ? 'internal' : mods.has('private') ? 'private' : other;
}
export class Declarer extends Walker {
  other() {}
  using(n) {
    const { f, ctx } = this;
    const written = this.text(n);
    const target = n.k.filter((k) => k.f !== 'name' && !SKIP.has(k.t)).at(-1);
    const says = /^global\b/.test(written) ? this.program.globalOf(f) : ctx.says[0];
    const at = { node: target, ctx: { ...ctx, says: [] } };
    if (field(n, 'name')) says.aliases.set(this.text(field(n, 'name')), at);
    else if (!target) return;
    else if (/^(global\s+)?using\s+static\b/.test(written)) says.statics.push(at);
    else {
      const name = this.text(target).replace(/\s|^global::/g, '');
      says.usings.push(name);
      f.cs.outside = [...(f.cs.outside || []), name];
    }
  }
  type(n) {
    const { program, f, ctx } = this;
    const { table } = program;
    const id = field(n, 'name');
    if (!id) return;
    const name = this.text(id);
    const written = (child(n, 'type_parameter_list') || field(n, 'type_parameters') || NOTHING).k;
    const params = written.map((p) => this.text(field(p, 'name')));
    const isStruct = n.t === 'record_declaration' && /\brecord\s+struct\b/.test(f.src.slice(n.s, id.s));
    const kind = isStruct ? 'struct' : n.t.replace('_declaration', '');
    const isRecord = n.t === 'record_declaration';
    const outer = ctx.type;
    const home = outer ? outer.nested : program.space(ctx.space);
    const mods = this.mods(n);
    const sym = table.def(f, name, isRecord ? 'record' : kind, n, id, ctx.part?.sym ?? -1);
    if (outer) table.syms[sym].recv = outer.name;
    let t =
      mods.has('partial') &&
      (home.get(name) || []).find((x) => x.arity === params.length && x.isPartial && x.project === f.project);
    if (!t) {
      t = { name, kind, params, arity: params.length, outer, parts: [], members: new Map(), nested: new Map(), bases: null };
      Object.assign(t, { file: f, project: f.project, isPartial: mods.has('partial'), limits: new Map(), sym, isRecord });
      t.variance = written.map((p) => /^(in|out)\s/.exec(this.text(p))?.[1] || '');
      t.access = '';
      home.set(name, [...(home.get(name) || []), t]);
      program.types.push(t);
    }
    // Of a class in parts, one may be enough to say who may use it.
    t.isPattern ||= n.k.some((k) => k.t === 'attribute_list' && this.text(k).includes('InterpolatedStringHandler'));
    t.isOnStack ||= /\bref\s+(partial\s+)?struct\s*$/.test(f.src.slice(n.s, id.s));
    t.access = accessOf(mods, t.access || (outer ? (outer.kind === 'interface' ? 'public' : 'private') : 'internal'));
    const part = { sym, file: f, at: id.s, inner: [], bases: [], ctx: null };
    part.ctx = { f, type: t, part, generic: params, up: ctx };
    part.head = { f, generic: params, limits: t.limits, up: ctx }; // what it builds on is said outside of it
    if (kind !== 'enum') part.bases = (child(n, 'base_list') || NOTHING).k.map((b) => (b.t === 'primary_constructor_base_type' ? b.k[0] : b)).filter((b) => b.t !== 'argument_list'); // prettier-ignore
    t.parts.push(part);
    this.limits(n, part.head, t.limits);
    f.cs.at.set(n.s, { t, part });
    const old = this.ctx;
    this.ctx = part.ctx;
    const list = child(n, 'parameter_list');
    if (kind === 'delegate') t.call = this.signature(n, part.ctx);
    else if (list && isRecord)
      for (const p of this.params(list, part.ctx))
        this.add({ name: p.name, kind: 'field', type: p.type, at: n.s, access: 'public' });
    if (list && kind !== 'delegate') for (const p of this.params(list, part.ctx)) (t.primary ||= new Map()).set(p.name, p.type);
    if (list && kind !== 'delegate') this.add({ name: '.ctor', kind: 'method', params: this.params(list, part.ctx), generic: [], type: () => selfOf(t), at: n.s, isMain: true, access: 'public' }); // prettier-ignore
    const { k: members } = field(n, 'body') || NOTHING;
    for (const m of members) this.member(m, t);
    // Every record can be compared with one of its kind, and unless it says how, it is the record itself that is meant.
    if (isRecord && !members.some((m) => this.isEquals(m, name))) this.add({ name: 'Equals', kind: 'method', params: [{ name: 'other', type: () => selfOf(t) }], type: () => simple('bool'), at: n.s, access: 'public' }).sym = sym; // prettier-ignore
    this.ctx = old;
  }
  /** What is meant by the names in such a block, and what it adds to: { ctx, self }. */
  blockOf(n) {
    const { ctx } = this;
    const generic = (child(n, 'type_parameter_list') || NOTHING).k.map((p) => this.text(field(p, 'name')));
    const inner = { f: this.f, generic, limits: new Map(), up: ctx };
    this.limits(n, inner, inner.limits);
    const list = child(n, 'parameter_list');
    const [self] = this.params(list, inner);
    // extension(Shop): the one word is the type.
    if (self && !field(list.k[0], 'type')) Object.assign(self, { type: this.lazy(field(list.k[0], 'name'), inner), name: '' });
    return { ctx: inner, self: self && { ...self, isThis: true, isRef: false } };
  }
  /** Methods in it are extensions as any other: what they add to is their first parameter. */
  extending(n, t) {
    const { program, ctx } = this;
    const { ctx: inner, self } = this.blockOf(n);
    if (!self) return;
    for (const m of (field(n, 'body') || NOTHING).k) {
      const id = field(m, 'name');
      if (!id || !/^(method|property)_declaration$/.test(m.t)) continue;
      const name = this.text(id);
      const mods = this.mods(m);
      this.access = accessOf(mods, 'private');
      const kind = m.t === 'method_declaration' ? 'method' : 'property';
      const sym = program.table.def(this.f, name, kind, m, id, ctx.part.sym);
      const isOfType = mods.has('static');
      if (kind === 'property' || isOfType) {
        const sign = kind === 'method' ? this.signature(m, inner) : { type: this.lazy(field(m, 'type'), inner), params: [], generic: [], limits: new Map() }; // prettier-ignore
        const added = { name, kind, sym, ...sign, at: id.s, isStatic: isOfType, of: t, file: this.f, access: this.access, self: self.type, block: inner }; // prettier-ignore
        this.show(added);
        if (!program.values.has(name)) program.values.set(name, []);
        program.values.get(name).push(added);
        continue;
      }
      const sign = this.signature(m, inner);
      const limits = Object.assign(new Map([...inner.limits, ...sign.limits]), join(inner.limits, sign.limits));
      const added = { ...sign, params: [self, ...sign.params], generic: [...inner.generic, ...sign.generic], limits };
      this.add({ name, kind, sym, ...added, at: id.s, isStatic: true, isExtension: true, isBlock: true, own: sign.generic.length }); // prettier-ignore
    }
  }
  isEquals(m, name) {
    if (m.t !== 'method_declaration' || this.text(field(m, 'name')) !== 'Equals') return false;
    const all = (field(m, 'parameters') || NOTHING).k.map((p) => this.text(field(p, 'type')).replace(/<.*|\?$/, ''));
    return all.length === 1 && all[0] === name;
  }
  /** [OverloadResolutionPriority(1)] */
  priorityOf(m) {
    const said = m.k.filter((k) => k.t === 'attribute_list').map((k) => /\bOverloadResolutionPriority(?:Attribute)?\s*\(\s*(-?\d+)/.exec(this.text(k))); // prettier-ignore
    return Number(said.find(Boolean)?.[1] || 0);
  }
  /** where T : IShape */
  limits(n, ctx, into) {
    for (const c of n.k.filter((k) => k.t === 'type_parameter_constraints_clause')) {
      const all = c.k.slice(1).map((k) => field(k, 'type')).filter(Boolean); // prettier-ignore
      if (c.k.some((k) => /^(struct|unmanaged)$/.test(this.text(k))))
        into.structs = (into.structs || new Set()).add(this.text(c.k[0]));
      // mend() has taken that out, so it may stand after what the grammar takes for the end.
      if (/^[^{};]*?,?\s*\ballows\s+ref\s+struct\b/.test(this.f.src.slice(c.s + 5, c.e + 60).split(/\bwhere\b/)[0]))
        into.free = (into.free || new Set()).add(this.text(c.k[0]));
      if (c.k.some((k) => /^class\b/.test(this.text(k)))) into.classes = (into.classes || new Set()).add(this.text(c.k[0]));
      into.set(this.text(c.k[0]), () => all.map((k) => typeOf(this.program, k, ctx)).filter(Boolean));
    }
  }
  /** Remember a member of the type that is being read. */
  add({ name, sym = -1, params = null, generic = [], at, ...rest }) {
    const { type: t } = this.ctx;
    const m = { name, sym, params, generic, at, of: t, file: this.f, access: this.access, ...rest };
    if (!t.members.has(name)) t.members.set(name, []);
    t.members.get(name).push(m);
    if (found(sym)) this.show(m);
    return m;
  }
  show(m) {
    this.program.table.syms[m.sym].recv = m.of.name;
    this.f.cs.at.set(m.at, m);
  }
  lazy(n, ctx) {
    let known;
    return () => (known === undefined ? (known = typeOf(this.program, n, ctx)) : known);
  }
  params(list, ctx) {
    const out = [];
    let last = null;
    for (const p of list?.k || []) {
      if (p.t === 'parameter') {
        const mods = this.mods(p);
        const type = field(p, 'type');
        last = {
          name: this.text(field(p, 'name')),
          type: this.lazy(type, ctx),
          isThis: mods.has('this'),
          isRef: (mods.has('ref') && !mods.has('readonly')) || mods.has('out'),
          isIn:
            mods.has('in') ||
            /\bin\s+$/.test(this.f.src.slice(Math.max(0, p.s - 5), p.s)) ||
            (mods.has('ref') && mods.has('readonly')), // f(in x), f(ref x) and f(x)
        };
        last.isOptional = (this.text(p).includes('=') && p.k.at(-1).f !== 'name') || p.k.some((k) => k.t === 'attribute_list' && /\bOptional\b/.test(this.text(k))); // prettier-ignore
        last.isOpen = mods.has('params');
        out.push(last);
      } else if (p.f === 'type')
        out.push((last = { name: '', type: this.lazy(p, ctx), isOpen: true })); // params T[] rest
      else if (p.f === 'name' && last) last.name = this.text(p);
    }
    return out;
  }
  signature(n, ctx) {
    const generic = (field(n, 'type_parameters') || child(n, 'type_parameter_list') || NOTHING).k.map((p) =>
      this.text(field(p, 'name')),
    );
    const limits = new Map();
    const inner = { f: this.f, generic, limits, up: ctx };
    this.limits(n, inner, limits);
    const list = field(n, 'parameters') || child(n, 'parameter_list');
    return { params: this.params(list, inner), generic, limits, type: this.lazy(field(n, 'returns') || field(n, 'type'), inner) };
  }
  member(m, t) {
    const { ctx, f } = this;
    const { table } = this.program;
    if (isBlock(this.f, m)) return void this.extending(m, t);
    if (TYPE.test(m.t)) return void this.type(m);
    const mods = this.mods(m);
    const id = field(m, 'name');
    if (!id && /^(enum_member|method|constructor|property)_declaration$/.test(m.t)) return; // it is still being written
    const def = (k, node = m, at = id) => table.def(f, this.text(at), k, node, at, ctx.part.sym);
    const isStat = isStatic(mods);
    this.access = accessOf(mods, /^(interface|enum)$/.test(t.kind) ? 'public' : 'private');
    if (m.t === 'enum_member_declaration') this.add({ name: this.text(id), kind: 'const', sym: def('const'), type: () => selfOf(t), at: id.s, isStatic: true }); // prettier-ignore
    else if (m.t === 'method_declaration') {
      const sign = this.signature(m, ctx);
      const isExplicit = child(m, 'explicit_interface_specifier'); // known only by the interface
      const made = { name: isExplicit ? `${this.text(isExplicit)}${this.text(id)}` : this.text(id), kind: 'method', sym: def('method'), ...sign };
      if (isStat && made.name === 'Main' && isEntry(this.text(field(m, 'returns') || field(m, 'type')), this.text(field(m, 'parameters')))) f.entry = RUNS;
      const isPromise = mods.has('partial') && !field(m, 'body'); // and another part of the class keeps it
      this.add({ ...made, at: id.s, isStatic: isStat, isPromise, isOverride: mods.has('override'), isExtension: Boolean(sign.params[0]?.isThis), priority: this.priorityOf(m) }); // prettier-ignore
    } else if (m.t === 'constructor_declaration') {
      if (mods.has('static')) this.show({ sym: def('constructor'), of: t, at: id.s, kind: 'method', params: [], generic: [] });
      else this.add({ name: '.ctor', kind: 'method', sym: def('constructor'), ...this.signature(m, ctx), type: () => selfOf(t), at: id.s, priority: this.priorityOf(m) }); // prettier-ignore
    } else if (m.t === 'property_declaration') {
      const isExplicit = child(m, 'explicit_interface_specifier');
      const type = this.lazy(field(m, 'type'), ctx);
      const name = isExplicit ? `${this.text(isExplicit)}${this.text(id)}` : this.text(id);
      this.add({ name, kind: 'property', sym: def('property'), type, at: id.s, isStatic: isStat });
    } else if (m.t === 'indexer_declaration') this.add({ name: child(m, 'explicit_interface_specifier') ? 'explicit []' : '[]', kind: 'method', ...this.signature(m, ctx), at: m.s }); // prettier-ignore
    
    else if (m.t === 'operator_declaration') this.add({ name: `op ${this.text(field(m, 'operator')) || /\boperator\s*(\S+?)\s*\(/.exec(this.text(m))?.[1]}`, kind: 'method', ...this.signature(m, ctx), at: m.s, isStatic: true }); // prettier-ignore
    else if (m.t === 'conversion_operator_declaration') {
      // An explicit one needs a cast, and then the type is written there.
      const [p] = this.params(field(m, 'parameters'), ctx);
      if (/\bimplicit\b/.test(f.src.slice(m.s, field(m, 'type')?.s ?? m.e)) && p) (t.implicit ||= []).push({ takes: p.type, gives: this.lazy(field(m, 'type'), ctx) }); // prettier-ignore
    }
    else if (/^(event_)?field_declaration$/.test(m.t)) {
      const v = child(m, 'variable_declaration') || NOTHING;
      const type = this.lazy(field(v, 'type'), ctx);
      const isFixed = mods.has('const') || (mods.has('static') && mods.has('readonly'));
      for (const d of v.k.filter((k) => k.t === 'variable_declarator')) {
        const at = field(d, 'name');
        if (!at) continue;
        const sym = isFixed && m.t === 'field_declaration' ? def('const', m, at) : -1;
        const said = mods.has('const') ? d.k.at(-1) : null;
        const value = said?.t === 'integer_literal' ? Number(this.text(said).replaceAll('_', '')) : NaN;
        this.add({ name: this.text(at), kind: isFixed ? 'const' : 'field', sym, type, at: at.s, isStatic: isStat, isLiteral: mods.has('const'), value: Number.isNaN(value) ? undefined : value }); // prettier-ignore
      }
    } else if (m.t === 'event_declaration' && id) this.add({ name: this.text(id), kind: 'field', type: this.lazy(field(m, 'type'), ctx), at: id.s }); // prettier-ignore
  }
}

/** What is known of type parameters in two places. */
const join = (a, b) =>
  Object.fromEntries(
    ['structs', 'classes', 'free'].filter((k) => a[k] || b[k]).map((k) => [k, new Set([...(a[k] || []), ...(b[k] || [])])]),
  );

/** Is a static Main with this result and these parameters where a program starts? */
const isEntry = (result, params) =>
  /^(void|int|([\w.]+\.)?Task(\s*<\s*int\s*>)?)$/.test(result) &&
  /^\(\s*((params\s+)?(System\.)?[sS]tring\s*\[\s*\]\??\s*@?\w+\s*)?\)$/.test(params);
