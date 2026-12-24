// The first pass over C#: every type, what it holds, and what it builds on. Bodies are left for the second.
import { child, field } from '../parse.js';
import { SKIP, found } from './walk.js';
import { selfOf, typeOf } from './csharp-names.js';

const NOTHING = { k: [] };
const TYPE = /^(class|struct|record|interface|enum|delegate)_declaration$/;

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
        if (last && /[ \t]/.test(this.f.src[k.s - 1])) this.ctx = last;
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
    const params = (child(n, 'type_parameter_list') || field(n, 'type_parameters') || NOTHING).k.map((p) =>
      this.text(field(p, 'name')),
    );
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
      home.set(name, [...(home.get(name) || []), t]);
      program.types.push(t);
    }
    const part = { sym, file: f, at: id.s, inner: [], bases: [], ctx: null };
    part.ctx = { f, type: t, part, generic: params, up: ctx };
    if (kind !== 'enum') part.bases = (child(n, 'base_list') || NOTHING).k.map((b) => (b.t === 'primary_constructor_base_type' ? b.k[0] : b)).filter((b) => !/argument_list|comment/.test(b.t)); // prettier-ignore
    t.parts.push(part);
    this.limits(n, part.ctx, t.limits);
    f.cs.at.set(n.s, { t, part });
    const old = this.ctx;
    this.ctx = part.ctx;
    const list = child(n, 'parameter_list');
    if (kind === 'delegate') t.call = this.signature(n, part.ctx);
    else if (list && isRecord)
      for (const p of this.params(list, part.ctx)) this.add({ name: p.name, kind: 'field', type: p.type, at: n.s });
    if (list && kind !== 'delegate') this.add({ name: '.ctor', kind: 'method', params: this.params(list, part.ctx), generic: [], type: () => selfOf(t), at: n.s, isMain: true }); // prettier-ignore
    for (const m of (field(n, 'body') || NOTHING).k) this.member(m, t);
    this.ctx = old;
  }
  /** where T : IShape */
  limits(n, ctx, into) {
    for (const c of n.k.filter((k) => k.t === 'type_parameter_constraints_clause')) {
      const all = c.k.slice(1).map((k) => field(k, 'type')).filter(Boolean); // prettier-ignore
      if (c.k.some((k) => /^(struct|unmanaged)$/.test(this.text(k))))
        into.structs = (into.structs || new Set()).add(this.text(c.k[0]));
      into.set(this.text(c.k[0]), () => all.map((k) => typeOf(this.program, k, ctx)).filter(Boolean));
    }
  }
  /** Remember a member of the type that is being read. */
  add({ name, sym = -1, params = null, generic = [], at, ...rest }) {
    const { type: t } = this.ctx;
    const m = { name, sym, params, generic, at, of: t, file: this.f, ...rest };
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
          isOut: mods.has('out'),
        };
        last.isOptional = this.text(p).includes('=') && p.k.at(-1).f !== 'name';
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
    if (TYPE.test(m.t)) return void this.type(m);
    const mods = this.mods(m);
    const id = field(m, 'name');
    if (!id && /^(enum_member|method|constructor|property)_declaration$/.test(m.t)) return; // it is still being written
    const def = (k, node = m, at = id) => table.def(f, this.text(at), k, node, at, ctx.part.sym);
    const isStat = isStatic(mods);
    if (m.t === 'enum_member_declaration') this.add({ name: this.text(id), kind: 'const', sym: def('const'), type: () => selfOf(t), at: id.s, isStatic: true }); // prettier-ignore
    else if (m.t === 'method_declaration') {
      const sign = this.signature(m, ctx);
      const isExplicit = child(m, 'explicit_interface_specifier'); // known only by the interface
      const made = { name: isExplicit ? `${this.text(isExplicit)}${this.text(id)}` : this.text(id), kind: 'method', sym: def('method'), ...sign };
      if (isStat && made.name === 'Main' && isEntry(this.text(field(m, 'returns') || field(m, 'type')), this.text(field(m, 'parameters')))) f.entry = true;
      this.add({ ...made, at: id.s, isStatic: isStat, isOverride: mods.has('override'), isExtension: Boolean(sign.params[0]?.isThis) }); // prettier-ignore
    } else if (m.t === 'constructor_declaration') {
      if (mods.has('static')) this.show({ sym: def('constructor'), of: t, at: id.s, kind: 'method', params: [], generic: [] });
      else this.add({ name: '.ctor', kind: 'method', sym: def('constructor'), ...this.signature(m, ctx), type: () => selfOf(t), at: id.s }); // prettier-ignore
    } else if (m.t === 'property_declaration') {
      const isExplicit = child(m, 'explicit_interface_specifier');
      const type = this.lazy(field(m, 'type'), ctx);
      const name = isExplicit ? `${this.text(isExplicit)}${this.text(id)}` : this.text(id);
      this.add({ name, kind: 'property', sym: def('property'), type, at: id.s, isStatic: isStat });
    } else if (m.t === 'indexer_declaration') this.add({ name: '[]', kind: 'method', ...this.signature(m, ctx), at: m.s });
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
        this.add({ name: this.text(at), kind: isFixed ? 'const' : 'field', sym, type, at: at.s, isStatic: isStat });
      }
    } else if (m.t === 'event_declaration' && id) this.add({ name: this.text(id), kind: 'field', type: this.lazy(field(m, 'type'), ctx), at: id.s }); // prettier-ignore
  }
}

/** Is a static Main with this result and these parameters where a program starts? */
const isEntry = (result, params) =>
  /^(void|int|([\w.]+\.)?Task(\s*<\s*int\s*>)?)$/.test(result) &&
  /^\(\s*((params\s+)?(System\.)?[sS]tring\s*\[\s*\]\??\s*@?\w+\s*)?\)$/.test(params);
