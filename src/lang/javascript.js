// JavaScript, TypeScript and JSX.
import { field, child } from '../parse.js';
import { isComponent } from './component.js';
import { objectIn, readOptions } from './options.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
/** What is no use of any name. */
const WORDLESS = new Set(['string', 'property_identifier', 'private_property_identifier', 'statement_identifier', 'jsx_text']);
/** `x ? a : b` and `a || b`: the type both have, or the one that is known. */
const either = (a, b) => (!a || !b || JSON.stringify(a) === JSON.stringify(b) ? a || b : null);
const OTHER = { other: true };
const FUNCTION =
  /^(arrow_function|function_expression|generator_function|method_definition|function_declaration|generator_function_declaration)$/;

const STATIC = /^(?:(?:public|protected|private|override)\s+)*static\s+(?!\()/;

/** What the code of one file says, one kind of thing at a time. `x` keeps what it finds. */
class JavascriptWalk {
  constructor(x) {
    this.x = x;

    this.said = null; // parameter types that a JSDoc comment gives
    this.returned = [];
    this.isScript = this.x.f.lang === 'javascript';
    this.cls = null;
    this.isStatic = false;
  }
  run(root) {
    if (this.isScript) this.commentImports();
    const { byThis, scripts } = this.x.f;
    each(root, (n) => {
      this.isTemplate = byThis && !scripts.some(({ from, to }) => from <= n.s && n.s < to);
      this.top(n);
    });
    this.isTemplate = false;
    // Without an `export { }` a file of declarations gives on all that it declares.
    if (/\.d\.[cm]?ts$/.test(this.x.f.path) && !/^export\s*(\{|=)/m.test(this.x.f.src)) this.x.f.out = undefined;
    if (this.x.f.dflt && this.x.f.top.has(this.x.f.dflt)) this.x.f.top.set('default', this.x.f.top.get(this.x.f.dflt));
    const { top, bind, alias } = this.x.f;
    for (const [as, name] of alias || [])
      if (top.has(as) && top.has(name) && as !== 'default') (this.x.f.outAs ||= new Map()).set(as, name);
      else if (top.has(name)) top.set(as, top.get(name));
      else if (bind.has(name) && !bind.has(as)) bind.set(as, { ...bind.get(name), node: null }); // import { a }; export { a as b }
  }

  /** A written type, in the form of World.typeOf. OTHER: something known not to be a class of ours. */
  typeOf(n) {
    if (!n) return null;
    switch (n.t) {
      case 'type_annotation':
      case 'parenthesized_type':
      case 'readonly_type':
      case 'asserts_annotation':
        return this.typeOf(n.k[0]);
      case 'type_identifier':
      case 'nested_type_identifier':
        return this.x.scope.get(this.x.text(n)) === undefined ? this.x.text(n) : OTHER;
      case 'generic_type': {
        const name = this.x.text(field(n, 'name'));
        const inner = this.typeOf(field(n, 'type_arguments')?.k[0]);
        if (name === 'Promise' || name === 'PromiseLike') return { promise: inner };
        return /^(Readonly|Partial|Required|NonNullable)$/.test(name) ? inner : this.typeOf(field(n, 'name'));
      }
      case 'union_type': {
        const all = n.k
          .flatMap((c) => (c.t === 'union_type' ? c.k : [c]))
          .filter((c) => !/^(null|undefined|void)$/.test(this.x.text(c)));
        return all.length === 1 ? this.typeOf(all[0]) : null;
      }
      case 'this_type':
        return { self: true };
      case 'predefined_type':
        return /any|unknown|object/.test(this.x.text(n)) ? null : OTHER;
      case 'intersection_type':
      case 'type_query':
      case 'lookup_type':
        return null;
      default:
        return OTHER;
    }
  }

  /** The type of an expression, as far as its form tells. */
  valueType(v) {
    if (!v) return null;
    switch (v.t) {
      case 'this':
        return this.isStatic ? { var: this.cls } : this.cls;
      case 'super': {
        const base = (this.x.f.bases.get(this.cls) || [])[0];
        return this.isStatic && base ? { var: base } : base;
      }
      case 'identifier': {
        const t = this.x.typeOf(this.x.text(v));
        if (t === undefined && this.isTemplate) return { in: 'default', field: this.x.text(v) };
        return t === undefined ? { var: this.x.text(v) } : t;
      }
      case 'new_expression': {
        const c = field(v, 'constructor');
        return /^(identifier|member_expression)$/.test(c?.t) ? this.x.text(c) : null;
      }
      case 'await_expression': {
        const t = this.valueType(v.k[0]);
        return t && { await: t };
      }
      case 'parenthesized_expression':
      case 'non_null_expression':
        return this.valueType(v.k[0]);
      case 'ternary_expression':
        return either(this.valueType(v.k[1]), this.valueType(v.k[2]));
      case 'binary_expression':
        return /\|\||\?\?/.test(this.x.f.src.slice(v.k[0].e, v.k[1].s))
          ? either(this.valueType(v.k[0]), this.valueType(v.k[1]))
          : null;
      case 'as_expression':
      case 'satisfies_expression':
        return this.typeOf(v.k[1]);
      case 'member_expression': {
        // this.$refs.dialog, where the template has <Confirm ref="dialog">
        const part = /^(?:this\.)?\$refs\.(\w+)$/.exec(this.x.text(v));
        if (part && this.x.f.partsAt?.has(part[1])) return this.x.f.partsAt.get(part[1]);
        const t = this.valueType(field(v, 'object'));
        return t && { in: t, field: this.x.text(field(v, 'property')) };
      }
      case 'call_expression': {
        const fn = field(v, 'function');
        if (fn.t === 'identifier' && this.x.typeOf(this.x.text(fn)) !== undefined) return null;
        if (fn.t === 'identifier') return { call: this.isTemplate ? { in: 'default', field: this.x.text(fn) } : this.x.text(fn) };
        if (fn.t !== 'member_expression') return null;
        const o = field(fn, 'object');
        const isModule = o.t === 'identifier' && this.x.typeOf(this.x.text(o)) === undefined && this.x.f.bind.has(this.x.text(o));
        if (isModule) return { call: this.x.text(fn) };
        const t = this.valueType(o);
        return t && { call: { in: t, field: this.x.text(field(fn, 'property')) } };
      }
      case 'string':
      case 'template_string':
      case 'number':
      case 'array':
      case 'regex':
      case 'arrow_function':
      case 'function_expression':
        return OTHER;
      default:
        return null;
    }
  }

  /** Names after `extends` and `implements`, without their type arguments. */
  baseNames(n) {
    return n.k.flatMap((c) => {
      if (/^(extends_clause|implements_clause|extends_type_clause)$/.test(c.t)) return this.baseNames(c);
      if (c.t === 'generic_type') return [this.x.text(field(c, 'name'))];
      return /^(identifier|type_identifier|member_expression|nested_type_identifier)$/.test(c.t) ? [this.x.text(c)] : [];
    });
  }

  pattern(p, type) {
    if (!p) return;
    if (p.t === 'identifier' || p.t === 'shorthand_property_identifier_pattern')
      return this.x.scope.set(this.x.text(p), type ?? this.said?.get(this.x.text(p)) ?? null);
    if (p.t === 'required_parameter' || p.t === 'optional_parameter') {
      this.decorators(p);
      const ty = field(p, 'type');
      if (ty) this.body(ty);
      const v = field(p, 'value');
      if (v) this.body(v);
      const t = this.typeOf(field(p, 'type')) || this.said?.get(this.x.text(field(p, 'pattern'))) || this.valueType(v);
      if (this.cls && child(p, 'accessibility_modifier'))
        this.x.f.fieldTypes.set(`${this.cls}.${this.x.text(field(p, 'pattern'))}`, t);
      return this.pattern(field(p, 'pattern'), t);
    }
    if (p.t === 'assignment_pattern' || p.t === 'object_assignment_pattern') {
      this.body(field(p, 'right'));
      return this.pattern(field(p, 'left'));
    }
    if (p.t === 'pair_pattern') return this.pattern(field(p, 'value'));
    if (/pattern$/.test(p.t)) each(p, (c) => this.pattern(c));
  }

  /** Type parameters are names of what they belong to: <T extends Options = Defaults>. */
  typeParams(n) {
    const list = field(n, 'type_parameters') || NOTHING;
    for (const t of list.k) this.x.scope.set(this.x.text(field(t, 'name') || t.k[0]));
    for (const t of list.k) each(t, (c) => c.f !== 'name' && this.body(c));
  }
  // the types of what the current function returns
  /** `key` is where to note the type of what it returns, when it does not say so itself. */
  fnInner(n, key = null) {
    return this.x.scoped(() => {
      const outer = this.said;
      this.said = this.jsdocOf(n);
      if (n.t === 'function_expression' && field(n, 'name')) this.x.scope.set(this.x.text(field(n, 'name')));
      this.typeParams(n);
      const ps = field(n, 'parameters'),
        one = field(n, 'parameter');
      if (one) this.pattern(one);
      if (ps) each(ps, (p) => this.pattern(p));
      this.said = outer;
      const r = field(n, 'return_type');
      if (r) this.body(r);
      const b = field(n, 'body');
      if (b) {
        const around = this.returned;
        this.returned = [];
        this.hoistVars(b);
        this.hoist(b);
        this.body(b);
        if (b.t !== 'statement_block') this.returned.push(this.valueType(b));
        const [first] = this.returned;
        if (key && first && !this.x.f.returns.has(key) && this.returned.every((t) => JSON.stringify(t) === JSON.stringify(first)))
          this.x.f.returns.set(key, /^async\b/.test(this.x.text(n)) ? { promise: first } : first);
        this.returned = around;
      }
    });
  }

  /** Types in the comment above a function: @param {Parser} parser. */
  jsdocOf(n) {
    if (!this.isScript) return null;
    let top = n;
    while (top.p && !/^(program|statement_block|class_body|object)$/.test(top.p.t)) top = top.p;
    const comment = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/.exec(this.x.f.src.slice(Math.max(0, top.s - 3000), top.s))?.[1];
    if (!comment) return null;
    const out = new Map();
    for (const [, type, name] of comment.matchAll(/@param\s*\{([^{}]+)\}\s*\[?(\w+)/g)) out.set(name, this.commentType(type));
    const back = /@returns?\s*\{([^{}]+)\}/.exec(comment);
    if (back) out.set('return', this.commentType(back[1]));
    return out;
  }

  commentType(text) {
    const all = text
      .replace(/^[!?]|[=!]$/g, '')
      .split('|')
      .map((t) => t.trim())
      .filter((t) => t && !/^(null|undefined)$/.test(t));
    if (all.length !== 1) return null;
    const [t] = all;
    const far = /^import\(\s*['"]([^'"]+)['"]\s*\)\.(\w+)$/.exec(t);
    if (far) {
      const key = `@${far[1]}:${far[2]}`;
      this.x.f.bind.set(key, { spec: far[1], name: far[2], node: null });
      return key;
    }
    return /^[A-Z][\w.]*$/.test(t) ? t : /^(any|\*|object|Object|unknown)$/.test(t) ? null : OTHER;
  }

  /** Types that comments bring in: @import { A, B } from './x' and @typedef {import('./x').A} A. */
  commentImports() {
    for (const [, names, spec] of this.x.f.src.matchAll(/@import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      for (const part of names.split(',')) {
        const [name, alias = name] = part.trim().split(/\s+as\s+/);
        if (/^\w+$/.test(alias) && !this.x.f.bind.has(alias)) this.x.f.bind.set(alias, { spec, name, node: null });
      }
    }
    for (const [, spec, name, alias] of this.x.f.src.matchAll(
      /@typedef\s*\{import\(\s*['"]([^'"]+)['"]\s*\)\.(\w+)[^}]*\}\s*(\w+)/g,
    ))
      if (!this.x.f.bind.has(alias)) this.x.f.bind.set(alias, { spec, name, node: null });
  }

  /** Note what a function returns, as far as it says so. */
  returns(n, key) {
    const t = this.typeOf(field(n, 'return_type')) || this.jsdocOf(n)?.get('return');
    if (t) this.x.f.returns.set(key, t);
  }

  /** A name declared anywhere in a block belongs to the whole block. */
  hoist(b) {
    for (const c of b.k) {
      if (/^(function|generator_function|class|abstract_class|type_alias|interface|enum)_declaration$/.test(c.t))
        this.x.scope.set(this.x.text(field(c, 'name')));
      else if (c.t === 'lexical_declaration')
        each(c, (d) => field(d, 'name')?.t === 'identifier' && this.x.scope.set(this.x.text(field(d, 'name'))));
    }
  }

  /** And var, wherever it stands, to the whole function. */
  hoistVars(n) {
    for (const c of n.k) {
      if (FUNCTION.test(c.t) || /class/.test(c.t)) continue;
      if (c.t === 'variable_declaration')
        each(c, (d) => field(d, 'name')?.t === 'identifier' && this.x.scope.set(this.x.text(field(d, 'name'))));
      this.hoistVars(c);
    }
  }

  isFn(v) {
    return v && /^(arrow_function|function_expression|generator_function)$/.test(v.t);
  }

  /** Functions in an object literal that is a module's interface, or a value of its own. */
  objectMembers(obj, owner, by = '') {
    const old = [this.cls, this.isStatic];
    [this.cls, this.isStatic] = [owner, false];
    if (owner === 'default') this.x.f.isObject = true;
    const isPart = owner === 'default' ? isComponent(this.x.f) || by : by && !/Store$/.test(by);
    if (!readOptions(this, obj, owner, Boolean(isPart))) for (const p of obj.k) this.property(p, owner);
    [this.cls, this.isStatic] = old;
  }
  /** {}, {} as X, or defineStore('cart', {}) for `owner`. */
  made(v, owner) {
    if (!v) return;
    const found = objectIn(v, (n) => this.x.text(n));
    if (!found) return void this.body(v);
    const { obj, by } = found;
    this.objectMembers(obj, owner, by);
    if (v.t === 'object') return;
    const around = (n) => {
      if (n === obj) return;
      if (n.s <= obj.s && obj.e <= n.e) each(n, around);
      else this.body(n);
    };
    around(v);
    if (by === 'defineStore') this.x.f.returns.set(`.${owner}`, owner);
  }
  /** `isOwn`: does the owner have it under this name, for others to use? */
  property(p, owner, isOwn = true) {
    const key = p.t === 'pair' ? field(p, 'key') : field(p, 'name');
    const v = p.t === 'pair' ? field(p, 'value') : null;
    if (key && (p.t === 'method_definition' || this.isFn(v))) {
      const s = this.x.def(this.plain(key), 'method', p, key, owner);
      const members = this.x.f.members.get(owner);
      if (!isOwn && members.get(this.plain(key)) === s) members.delete(this.plain(key));
      const at = isOwn ? `${owner}.${this.plain(key)}` : null;
      if (isOwn) this.returns(v || p, at);
      this.x.within(s, () => this.fnInner(v || p, at));
      return;
    }
    const isPart = isOwn && owner === 'default';
    if (isPart && p.t === 'shorthand_property_identifier') this.x.f.parts.set(this.x.text(p), this.x.text(p));
    else if (isPart && v?.t === 'identifier') this.x.f.parts.set(this.plain(key), this.x.text(v));
    this.body(p);
  }

  /** A property name without its quotes. */
  plain(n) {
    return n.t === 'string' ? this.str(n) : this.x.text(n);
  }

  req(v) {
    if (v?.t !== 'call_expression' || this.x.text(field(v, 'function')) !== 'require') return null;
    const a = field(v, 'arguments')?.k[0];
    return a?.t === 'string' ? a : null;
  }

  str(n) {
    return this.x.text(n).slice(1, -1);
  }

  /** @Module({ imports: [CartModule] }) before a class, @Column({ enum: Colour }) before a field. */
  decorators(n) {
    for (const d of n.k) if (d.t === 'decorator') this.body(d);
  }

  /** There `this` is the class. */
  inStatic(read) {
    const old = this.isStatic;
    this.isStatic = true;
    read();
    this.isStatic = old;
  }

  klass(n, ext, nameNode) {
    const id = nameNode || field(n, 'name');
    if (!id) return each(n, (c) => this.body(c));
    const name = this.x.text(id),
      s = this.x.def(name, 'class', ext, id);
    this.x.within(s, () =>
      this.x.scoped(() => {
        this.decorators(n);
        if (ext !== n) this.decorators(ext);
        this.typeParams(n);
        const h = child(n, 'class_heritage');
        if (h) {
          this.x.f.bases.set(name, this.baseNames(h));
          this.body(h);
        }
        const old = [this.cls, this.isStatic];
        [this.cls, this.isStatic] = [name, false];
        const methods = field(n, 'body').k.filter((m) => m.t === 'method_definition');
        const written = new Set(methods.map((m) => this.x.text(field(m, 'name'))));
        const ofObjects = new Set(methods.filter((m) => !STATIC.test(this.x.text(m))).map((m) => this.x.text(field(m, 'name'))));
        for (const m of field(n, 'body').k) {
          const mid = field(m, 'name') || field(m, 'property'),
            v = field(m, 'value'),
            ty = field(m, 'type');
          if (m.t === 'method_definition') {
            const ms = this.x.def(this.x.text(mid), 'method', m, mid, name);
            const isStatic = STATIC.test(this.x.text(m));
            if (isStatic) this.x.f.ofClasses.add(ms);
            if (isStatic && ofObjects.has(this.x.text(mid))) {
              this.x.apart(name, this.x.text(mid), ms);
              this.returns(m, `${name}.static ${this.x.text(mid)}`);
              this.x.within(ms, () => this.inStatic(() => this.fnInner(m, `${name}.static ${this.x.text(mid)}`)));
              continue;
            }
            this.returns(m, `${name}.${this.x.text(mid)}`);
            if (/^\s*(?:(?:static|public|protected|private|override)\s+)*get\s/.test(this.x.text(m)))
              this.x.f.fieldTypes.set(`${name}.${this.x.text(mid)}`, this.x.f.returns.get(`${name}.${this.x.text(mid)}`));
            const read = () => this.fnInner(m, `${name}.${this.x.text(mid)}`);
            this.x.within(ms, () => (isStatic ? this.inStatic(read) : read()));
          } else if (m.t === 'class_static_block') this.inStatic(() => this.body(m));
          else if (/field_definition$/.test(m.t) && mid) {
            this.isStatic = STATIC.test(this.x.text(m));
            this.decorators(m);
            if (mid.t === 'computed_property_name') this.body(mid); // [Field.NAME]: string
            if (ty) this.body(ty);
            const t = this.typeOf(ty) || this.valueType(v);
            if (!this.isFn(v)) {
              this.x.f.fields.add(this.x.text(mid));
              this.x.f.ownFields.add(`${name}.${this.x.text(mid)}`);
            }
            if (t && !this.isFn(v)) this.x.f.fieldTypes.set(`${name}.${this.x.text(mid)}`, t);
            if (this.isFn(v)) {
              const ms = this.x.def(this.x.text(mid), 'method', m, mid, name);
              this.returns(v, `${name}.${this.x.text(mid)}`);
              this.x.within(ms, () => this.fnInner(v, `${name}.${this.x.text(mid)}`));
            } else if (v) this.body(v);
            this.isStatic = false;
          } else if (/^(abstract_)?method_signature$/.test(m.t)) this.promised(m, name, written);
          else this.body(m);
        }
        [this.cls, this.isStatic] = old;
      }),
    );
  }

  /** abstract run(): void, and what stands for a method in a .d.ts file. Before the method itself it is one of its overloads. */
  promised(m, owner, written) {
    const id = field(m, 'name');
    const name = this.x.text(id);
    if (!id || written.has(name)) return this.body(m);
    const key = `${owner}.${name}`;
    const known = this.x.f.members.get(owner)?.get(name);
    if (known === undefined) this.returns(m, key);
    return this.x.within(known ?? this.x.def(name, 'method', m, id, owner), () => this.fnInner(m, key));
  }

  /** What an interface or an object type promises: methods are things to point at, fields have types. */
  shape(list, owner) {
    for (const m of list.k) {
      const id = field(m, 'name');
      const key = id && `${owner}.${this.x.text(id)}`;
      if (m.t === 'method_signature' && id?.t === 'property_identifier') {
        const known = this.x.f.members.get(owner)?.get(this.x.text(id)); // several signatures of one method
        this.returns(m, key);
        this.x.within(known ?? this.x.def(this.x.text(id), 'method', m, id, owner), () => this.body(m));
        continue;
      }
      const t = m.t === 'property_signature' && id && this.typeOf(field(m, 'type'));
      if (t) this.x.f.fieldTypes.set(key, t);
      if (m.t === 'property_signature' && id) this.x.f.ownFields.add(key);
      this.body(m);
    }
  }

  imp(n) {
    const src = field(n, 'source');
    if (!src) return;
    const spec = this.str(src),
      c = child(n, 'import_clause');
    if (!c) return void this.x.f.star.push({ spec, node: src, reexport: false });
    for (const p of c.k) {
      if (p.t === 'identifier') {
        this.x.f.bind.set(this.x.text(p), { spec, name: 'default', node: src });
        this.x.want(p);
      } else if (p.t === 'namespace_import') this.x.f.bind.set(this.x.text(p.k[0]), { spec, name: null, node: src });
      else if (p.t === 'named_imports')
        for (const i of p.k) {
          const nm = field(i, 'name');
          if (!nm) continue;
          const a = field(i, 'alias') || nm;
          this.x.f.bind.set(this.x.text(a), { spec, name: this.x.text(nm), node: src });
          this.x.want(nm, undefined, this.x.text(a));
        }
    }
  }

  /** export default function () {}: it has no name, so it goes by `default`. */
  anonymous(v, ext) {
    const word = { s: v.s, e: v.s + /^[a-z]*/.exec(this.x.text(v))[0].length };
    const isClass = /class/.test(v.t);
    const s = this.x.def(
      this.isFn(v) && field(v, 'name') ? this.x.text(field(v, 'name')) : 'default',
      isClass ? 'class' : 'func',
      ext,
      field(v, 'name') || word,
    );
    this.x.within(s, () => {
      this.decorators(ext);
      return isClass ? each(v, (c) => this.body(c)) : this.fnInner(v);
    });
  }

  /** exports.go = function () {}, app.listen = function () {}, Queue.prototype.push = function () {}. */
  assigned(n) {
    const l = field(n, 'left');
    const v = field(n, 'right');
    if (l?.t !== 'member_expression') return false;
    const o = field(l, 'object');
    const p = field(l, 'property');
    const on = this.x.text(o);
    const wholeModule = this.x.text(l) === 'module.exports';
    if (wholeModule && v.t === 'object') {
      this.objectMembers(v, 'default');
      return true;
    }
    if (wholeModule && v.t === 'identifier') this.x.f.dflt = this.x.text(v);
    if (!this.isFn(v) || !/^[\w$.]+$/.test(on)) return false;
    if (wholeModule) {
      this.anonymous(v, n.p.t === 'expression_statement' ? n.p : n);
      this.x.f.top.set('default', this.x.f.syms.at(-1).id);
      return true;
    }
    const isExport = on === 'exports' || on === 'module.exports';
    const owner = isExport ? null : on.replace(/\.prototype$/, '');
    if (owner && !this.x.f.top.has(owner) && !this.x.f.bind.has(owner)) return false;
    const s = this.x.def(this.x.text(p), owner ? 'method' : 'func', n.p.t === 'expression_statement' ? n.p : n, p, owner);
    if (owner) this.x.within(s, () => this.body(o));
    const old = this.cls;
    if (/\.prototype$/.test(on)) this.cls = owner;
    this.x.within(s, () => this.fnInner(v));
    this.cls = old;
    return true;
  }

  /** let parser; ... parser = new Parser(): a variable of the file that gets what it holds only later. */
  givenLater(name, value) {
    const { f } = this.x;
    if (this.x.typeOf(name) !== undefined || !f.top.has(name)) return;
    const type = this.valueType(value);
    const key = `.${name}`;
    this.later ||= new Map();
    if (!type || (f.fieldTypes.has(key) && !this.later.has(key))) return;
    const same = JSON.stringify(type);
    if (!this.later.has(key)) f.fieldTypes.set(key, type);
    else if (this.later.get(key) !== same) f.fieldTypes.set(key, '?'); // now this, now that
    this.later.set(key, same);
  }
  top(n, ext = n) {
    if (n.t === 'expression_statement' && n.k[0]?.t === 'assignment_expression' && this.assigned(n.k[0])) return undefined;
    switch (n.t) {
      case 'import_statement':
        return this.imp(n);
      case 'export_statement':
        return this.exported(n);
      case 'function_declaration':
      case 'generator_function_declaration': {
        const id = field(n, 'name'),
          s = this.x.def(this.x.text(id), 'func', ext, id);
        this.returns(n, `.${this.x.text(id)}`);
        return this.x.within(s, () => this.fnInner(n, `.${this.x.text(id)}`));
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
        return this.klass(n, ext);
      case 'interface_declaration':
      case 'type_alias_declaration':
      case 'enum_declaration': {
        const id = field(n, 'name'),
          s = this.x.def(this.x.text(id), n.t === 'interface_declaration' ? 'interface' : 'type', ext, id);
        const bases = child(n, 'extends_type_clause');
        if (bases) this.x.f.bases.set(this.x.text(id), this.baseNames(bases));
        return this.x.within(s, () =>
          this.x.scoped(() => {
            this.typeParams(n);
            each(n, (c) => {
              if (c === id || c.f === 'type_parameters') return;
              if (/^(interface_body|object_type)$/.test(c.t)) this.shape(c, this.x.text(id));
              else this.body(c);
            });
          }),
        );
      }
      case 'module':
      case 'internal_module': {
        // namespace X { export type Y }: X.Y from outside, Y inside. It must not replace a Y of the file.
        const name = this.plain(field(n, 'name'));
        const outside = new Map(this.x.f.top);
        const from = this.x.f.syms.length;
        each(field(n, 'body') || NOTHING, (c) => this.top(c));
        for (const s of this.x.f.syms.slice(from)) if (s.parent < 0) this.x.member(name, s.name, s.id);
        for (const [k, id] of outside) this.x.f.top.set(k, id);
        return undefined;
      }
      case 'statement_block':
        if (n.p.t === 'program') {
          // What the markup of a component does, or a whole script in { }: of that, only const and let are its own.
          if (isComponent(this.x.f)) return this.body(n);
          if (this.isOnlyBlock(n)) return each(n, (c) => (c.t === 'lexical_declaration' ? this.body(c) : this.top(c)));
          return this.body(n);
        }
      // falls through
      case 'ambient_declaration':
      case 'ERROR':
        return each(n, (c) => this.top(c));
      case 'lexical_declaration':
      case 'variable_declaration':
        for (const d of n.k) {
          if (d.t !== 'variable_declarator') continue;
          const id = field(d, 'name'),
            v = field(d, 'value'),
            r = this.req(v),
            ty = field(d, 'type');
          if (r) {
            const spec = this.str(r);
            if (id.t === 'identifier') this.x.f.bind.set(this.x.text(id), { spec, name: null, node: r });
            else
              for (const p of id.k) {
                const a = p.t === 'pair_pattern' ? field(p, 'value') : p,
                  k = p.t === 'pair_pattern' ? field(p, 'key') : p;
                this.x.f.bind.set(this.x.text(a), { spec, name: this.x.text(k), node: r });
                this.x.want(k, undefined, this.x.text(a));
              }
            continue;
          }
          if (ty) this.body(ty);
          if (id.t !== 'identifier') {
            if (v) this.body(v);
            for (const p of id.k) {
              const q = p.t === 'pair_pattern' ? field(p, 'value') : p;
              if (/identifier/.test(q.t)) this.x.def(this.x.text(q), 'var', d, q);
            }
            continue;
          }
          const one = n.k.filter((c) => c.t === 'variable_declarator').length === 1;
          const s = this.x.def(
            this.x.text(id),
            this.isFn(v) ? 'func' : /^const/.test(this.x.text(n)) ? 'const' : 'var',
            one ? ext : d,
            id,
          );
          const t = this.typeOf(ty) || this.valueType(v);
          if (t && t.var !== this.x.text(id)) this.x.f.fieldTypes.set(`.${this.x.text(id)}`, t);
          if (this.isFn(v)) this.returns(v, `.${this.x.text(id)}`);
          this.x.within(s, () => (this.isFn(v) ? this.fnInner(v, `.${this.x.text(id)}`) : this.made(v, this.x.text(id))));
        }
        return;
      default:
        this.body(n);
    }
  }
  /** Is nothing that is declared in this block declared anywhere else in the file, outside of functions? */
  isOnlyBlock(n) {
    const names = (b) => b.k.filter((c) => /^(function|class)_declaration$/.test(c.t)).map((c) => this.x.text(field(c, 'name')));
    if (!this.timesDeclared) {
      this.timesDeclared = new Map();
      for (const c of n.p.k)
        for (const name of c.t === 'statement_block' ? names(c) : names({ k: [c] }))
          this.timesDeclared.set(name, (this.timesDeclared.get(name) || 0) + 1);
    }
    return names(n).every((name) => this.timesDeclared.get(name) === 1);
  }
  exported(n) {
    const { f } = this.x;
    const out = f.out || new Set();
    if (!/^export\s*=/.test(this.x.text(n))) f.out = out;
    const src = field(n, 'source'),
      d = field(n, 'declaration'),
      v = field(n, 'value');
    if (src) {
      const spec = this.str(src),
        c = child(n, 'export_clause'),
        whole = child(n, 'namespace_export');
      if (whole) out.add(this.x.text(whole.k[0]));
      if (whole) this.x.f.bind.set(this.x.text(whole.k[0]), { spec, name: null, node: src });
      else if (!c) this.x.f.star.push({ spec, node: src });
      else
        for (const i of c.k) {
          const nm = field(i, 'name'),
            a = field(i, 'alias') || nm;
          if (!nm) continue;
          out.add(this.x.text(a));
          this.x.f.bind.set(this.x.text(a), { spec, name: this.x.text(nm), node: src });
          this.x.want(nm, undefined, this.x.text(a));
        }
      return;
    }
    const before = this.x.f.syms.length;
    if (d) {
      this.top(d, n);
      // Other files know a default by no name but `default`.
      const isDefault = /^export\s+default\b/.test(f.src.slice(n.s, n.s + 30));
      if (!isDefault && field(d, 'name')) out.add(this.plain(field(d, 'name')));
      if (!isDefault) for (const s of f.syms.slice(before)) if (s.parent < 0) out.add(s.name);
      for (const one of d.k) if (one.t === 'variable_declarator') out.add(this.x.text(field(one, 'name'))); // = require('./z')
    } else if (v) {
      if (v.t === 'identifier') {
        this.x.use(v);
        this.x.f.dflt = this.x.text(v);
      } else if (/class/.test(v.t) && field(v, 'name')) this.klass(v, n, field(v, 'name'));
      else if (/class/.test(v.t) || this.isFn(v)) this.anonymous(v, n);
      else if (objectIn(v, (c) => this.x.text(c))) this.made(v, 'default');
      else this.body(v);
    } else {
      const c = child(n, 'export_clause');
      if (c)
        for (const i of c.k) {
          const nm = field(i, 'name');
          if (!nm) continue;
          this.x.use(nm);
          out.add(this.x.text(field(i, 'alias') || nm));
        }
      // From the text: the grammar does not know that a word like `true` may be an alias.
      for (const [, name, as] of this.x.text(c).matchAll(/(\w+)\s+as\s+(\w+)/g)) {
        (this.x.f.alias ||= []).push([as, name]);
        out.add(as);
      }
    }
    if (/^export\s+default\b/.test(f.src.slice(n.s, n.s + 30)) && f.syms[before] && !f.isObject)
      this.x.f.top.set('default', this.x.f.syms[before].id);
    return;
  }

  inferred(n, out = []) {
    for (const c of n.k) {
      if (c.t === 'infer_type') out.push(this.x.text(c.k[0]));
      else this.inferred(c, out);
    }
    return out;
  }

  /** a | b, which in {{ date | short }} is a filter of Vue 2. */
  filtered(n) {
    const [left, right] = [field(n, 'left'), field(n, 'right')];
    if (!this.isTemplate || this.x.text({ s: left.e, e: right.s }).trim() !== '|') return each(n, (c) => this.body(c));
    this.body(left);
    const name = right.t === 'call_expression' ? field(right, 'function') : right;
    if (name.t !== 'identifier') return this.body(right);
    this.x.want(name, { type: 'filters' });
    return this.body(field(right, 'arguments'));
  }

  body(n) {
    if (!n || SKIP.has(n.t) || WORDLESS.has(n.t)) return;
    if (
      /^(function_type|constructor_type|method_signature|call_signature|construct_signature|function_signature|abstract_method_signature)$/.test(
        n.t,
      )
    ) {
      if (field(n, 'name')) this.x.f.fields.add(this.x.text(field(n, 'name')));
      return this.fnInner(n);
    }
    switch (n.t) {
      case 'conditional_type': {
        // The names that `infer` introduces hold in the first branch only.
        const names = this.inferred({ k: [field(n, 'right')].filter(Boolean) });
        for (const c of n.k) {
          if (c.f !== 'consequence' && c.f !== 'right') this.body(c);
          else
            this.x.scoped(() => {
              for (const name of names) this.x.scope.set(name);
              this.body(c);
            });
        }
        return undefined;
      }
      case 'infer_type':
        return undefined;
      case 'return_statement':
        if (n.k.length) this.returned.push(this.valueType(n.k[0]));
        return each(n, (c) => this.body(c));
      case 'object_type':
      case 'mapped_type':
      case 'index_signature': {
        // { [key in Keys]: ... }: key is a name of its own
        const map = n.k.find((c) => c.t === 'mapped_type_clause');
        return this.x.scoped(() => {
          if (map) this.x.scope.set(this.x.text(field(map, 'name') || map.k[0]));
          each(n, (c) => this.body(c));
        });
      }
      case 'property_signature':
        this.x.f.fields.add(this.x.text(field(n, 'name')));
        return each(n, (c) => this.body(c));
      case 'assignment_expression': {
        const l = field(n, 'left');
        if (l.t === 'member_expression') {
          const name = this.x.text(field(l, 'property'));
          this.x.f.fields.add(name);
          const t = this.cls && field(l, 'object').t === 'this' && this.valueType(field(n, 'right'));
          if (t && !this.x.f.fieldTypes.has(`${this.cls}.${name}`)) {
            this.x.f.fieldTypes.set(`${this.cls}.${name}`, t);
            this.x.f.assigned.add(`${this.cls}.${name}`);
          }
        }
        if (l.t === 'identifier') this.givenLater(this.x.text(l), field(n, 'right'));
        return each(n, (c) => this.body(c));
      }
      case 'binary_expression':
        return this.filtered(n);
      case 'identifier':
      case 'shorthand_property_identifier':
      case 'type_identifier':
        if (this.isTemplate && !this.x.f.tagsAt.has(n.s))
          return void (this.x.typeOf(this.x.text(n)) === undefined && this.x.want(n, { type: 'default' }));
        return this.x.use(n);
      case 'member_expression':
        return this.reached(n);
      case 'nested_type_identifier':
        if (field(n, 'module').t === 'identifier') this.x.use(field(n, 'module'));
        else this.body(field(n, 'module'));
        return this.x.want(field(n, 'name'), { ns: this.x.text(field(n, 'module')) });
      case 'function_declaration':
      case 'generator_function_declaration':
        this.x.scope.set(this.x.text(field(n, 'name')));
        return this.fnInner(n);
      case 'arrow_function':
      case 'function_expression':
      case 'generator_function':
      case 'method_definition':
        return this.fnInner(n);
      case 'statement_block':
      case 'for_statement':
      case 'for_in_statement':
      case 'switch_body':
        return this.x.scoped(() => {
          this.hoist(n);
          if (n.t === 'for_in_statement') {
            this.body(field(n, 'right'));
            this.pattern(field(n, 'left'));
            return this.body(field(n, 'body'));
          }
          each(n, (c) => this.body(c));
        });
      case 'catch_clause':
        return this.x.scoped(() => {
          this.pattern(field(n, 'parameter'));
          this.body(field(n, 'body'));
        });
      case 'variable_declarator':
        return this.declared(n);
      case 'class_declaration':
      case 'class':
        if (field(n, 'name')) this.x.scope.set(this.x.text(field(n, 'name')));
        return this.x.scoped(() => {
          this.typeParams(n);
          each(n, (c) => {
            if (c.f !== 'name' && c.f !== 'type_parameters') this.body(c);
          });
        });
      case 'type_alias_declaration':
      case 'interface_declaration':
      case 'enum_declaration':
        return this.x.scoped(() => {
          this.typeParams(n);
          each(n, (c) => {
            if (c.f !== 'name' && c.f !== 'type_parameters') this.body(c);
          });
        });
      case 'import_statement':
        return this.imp(n);
      case 'jsx_opening_element':
      case 'jsx_self_closing_element':
      case 'jsx_closing_element':
        return each(n, (c) => {
          if (c.f === 'name' && !/^[A-Z]/.test(this.x.text(c))) return;
          this.body(c);
        });
      case 'jsx_attribute':
        return n.k.slice(1).forEach((c) => this.body(c));
      default:
        each(n, (c) => this.body(c));
    }
  }
  reached(n) {
    const o = field(n, 'object'),
      p = field(n, 'property');
    this.body(o);
    const called = n.p.t === 'call_expression' && n.p.k[0] === n;
    const file = this.req(o);
    if (file) {
      const name = this.x.text(o); // require('./a').start()
      if (!this.x.f.bind.has(name)) this.x.f.bind.set(name, { spec: this.str(file), name: null, node: file });
      return this.x.want(p, { ns: name, called });
    }
    if (this.x.text(p) === 'constructor') return undefined; // x.constructor is a class, and every object has it
    if (p.t === 'private_property_identifier') return this.x.want(p, { type: this.cls }); // #x is never anybody else's
    if (o.t === 'identifier' && this.x.typeOf(this.x.text(o)) === undefined && (!this.isTemplate || this.x.f.tagsAt.has(o.s))) {
      // A module, a class, or a variable of the file: which one is known once all files are read.
      return this.x.want(p, { ns: this.x.text(o), called });
    }
    const t = this.valueType(o);
    if (t) return this.x.want(p, { type: t, called, isStatic: /^(this|super)$/.test(o.t) && this.isStatic });
    return called ? this.x.want(p, { any: true }) : undefined;
  }
  declared(n) {
    const v = field(n, 'value'),
      ty = field(n, 'type');
    if (ty) this.body(ty);
    const id = field(n, 'name');
    const r = this.req(v);
    if (r && id.t === 'identifier') return void this.x.f.bind.set(this.x.text(id), { spec: this.str(r), name: null, node: r });
    if (this.isFn(v) && id.t === 'identifier') this.x.scope.set(this.x.text(id));
    if (v) this.body(v);
    return this.pattern(id, this.typeOf(ty) || this.valueType(v));
  }
}

export function walkJavascript(root, x) {
  return new JavascriptWalk(x).run(root);
}
