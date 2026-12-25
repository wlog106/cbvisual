// Python: scopes, classes, imports, and as much of types as annotations and constructors tell.
import { field, fields, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
/** `a if x else b`: the type both have, or the one that is known. */
const either = (a, b) => (!a || !b || JSON.stringify(a) === JSON.stringify(b) ? a || b : null);
const OTHER = { other: true }; // a type known not to be a class of the repository
const WRAPPER = /^(Optional|Annotated|ClassVar|Final|Type|type|Required|NotRequired|ReadOnly)$/;
const PROPERTY = /^@\s*(functools\s*\.\s*)?(cached_property|property|cached|abc\.abstractproperty|abstractproperty)\b/;

/** What the code of one file says, one kind of thing at a time. `x` keeps what it finds. */
class PythonWalk {
  constructor(x) {
    this.x = x;

    this.cls = null; // the class whose method is being read
    this.returned = [];
  }
  run(root) {
    each(root, (c) => this.top(c));
  }
  // types of what the current function returns

  // ---- types, in the form of World.typeOf ----------------------------------------------------------
  typeOf(n) {
    if (!n) return null;
    switch (n.t) {
      case 'type':
        return this.typeOf(n.k[0]);
      case 'identifier':
        return this.x.text(n) === 'Self' ? { self: true } : /^(Any|object)$/.test(this.x.text(n)) ? null : this.x.text(n);
      case 'attribute':
      case 'member_type':
        return this.x.text(n);
      case 'string': {
        const t = this.x.text(n).slice(1, -1);
        return /^[A-Za-z_][\w.]*$/.test(t) ? t : null;
      }
      case 'generic_type':
      case 'subscript': {
        const name = this.x.text(n.k[0]).split('.').pop();
        if (!WRAPPER.test(name)) return /^(Awaitable|Coroutine|Union)$/.test(name) ? null : OTHER;
        const arg = n.t === 'subscript' ? n.k[1] : n.k[1]?.k[0];
        return this.typeOf(arg);
      }
      case 'union_type':
      case 'binary_operator': {
        const some = n.k.filter((c) => this.x.text(c) !== 'None');
        return some.length === 1 ? this.typeOf(some[0]) : null;
      }
      case 'none':
        return OTHER;
      default:
        return null;
    }
  }

  isLocal(name) {
    return this.x.typeOf(name) !== undefined;
  }

  valueType(v) {
    if (!v) return null;
    switch (v.t) {
      case 'identifier': {
        const t = this.x.typeOf(this.x.text(v));
        if (t?.use) return t.use.q ? null : { var: t.use.name };
        return t === undefined ? { var: this.x.text(v) } : t;
      }
      case 'attribute': {
        const o = field(v, 'object');
        if (o.t === 'identifier' && !this.isLocal(this.x.text(o)) && this.x.f.bind.has(this.x.text(o)))
          return { var: this.x.text(v) };
        const t = this.valueType(o);
        return t && { in: t, field: this.x.text(field(v, 'attribute')) };
      }
      case 'call': {
        const fn = field(v, 'function');
        const name = this.x.text(fn);
        if (name === 'super') return (this.x.f.bases.get(this.cls) || [])[0] || OTHER;
        if (fn.t === 'identifier') {
          const t = this.x.typeOf(name);
          if (t?.use) return t.use.q ? null : { call: t.use.name };
          return t === undefined ? { call: name } : typeof t === 'string' && name === 'cls' ? t : null;
        }
        if (fn.t !== 'attribute') return null;
        const o = field(fn, 'object');
        if (/^[\w.]+$/.test(this.x.text(o)) && !this.isLocal(this.x.text(o)) && this.x.f.bind.has(this.x.text(o)))
          return { call: name };
        const t = this.valueType(o);
        return t && { call: { in: t, field: this.x.text(field(fn, 'attribute')) } };
      }
      case 'await': {
        const t = this.valueType(v.k[0]);
        return t && { await: t };
      }
      case 'parenthesized_expression':
        return this.valueType(v.k[0]);
      case 'conditional_expression':
        return either(this.valueType(v.k[0]), this.valueType(v.k[2]));
      case 'boolean_operator':
        return this.x.f.src.slice(v.k[0].e, v.k[1].s).includes('or')
          ? either(this.valueType(v.k[0]), this.valueType(v.k[1]))
          : null;
      case 'string':
      case 'integer':
      case 'float':
      case 'true':
      case 'false':
      case 'list':
      case 'tuple':
      case 'set':
      case 'dictionary':
      case 'list_comprehension':
      case 'set_comprehension':
      case 'dictionary_comprehension':
      case 'lambda':
      case 'comparison_operator':
      case 'not_operator':
        return OTHER;
      default:
        return null;
    }
  }

  // ---- names --------------------------------------------------------------------------------------
  params(n) {
    for (const p of n?.k || []) {
      const splat = p.t === 'typed_parameter' ? p.k[0] : p;
      const id = p.t === 'identifier' ? p : field(p, 'name') || (splat.t === 'identifier' ? splat : child(splat, 'identifier'));
      const ty = field(p, 'type');
      if (ty) this.body(ty);
      const v = field(p, 'value');
      if (v) this.body(v);
      const packed = /splat/.test(splat.t); // *args: Foo is a tuple of Foo
      if (id) this.x.scope.set(this.x.text(id), packed ? OTHER : this.typeOf(ty));
    }
  }

  selfField(n) {
    return n.t === 'attribute' && this.cls && this.x.typeOf(this.x.text(field(n, 'object'))) === this.cls;
  }

  targets(n, ty) {
    if (n.t === 'identifier') {
      const old = this.x.scope.v.get(this.x.text(n));
      if (!(ty === null && typeof old === 'string')) this.x.scope.set(this.x.text(n), ty);
    } else if (/pattern|list|tuple/.test(n.t)) each(n, (c) => this.targets(c, null));
    else if (n.t === 'attribute') {
      // Giving a field a value makes it a field, not a use of some method called the same.
      const name = this.x.text(field(n, 'attribute'));
      this.x.f.fields.add(name);
      if (this.selfField(n) && ty && !this.x.f.fieldTypes.has(`${this.cls}.${name}`))
        this.x.f.fieldTypes.set(`${this.cls}.${name}`, ty);
      this.body(field(n, 'object'));
    } else this.body(n);
  }

  /** Python decides per function which names are local: those given a value anywhere in it. */
  hoist(n, outside = new Set()) {
    const give = (t) => {
      if (t.t === 'identifier') {
        if (!outside.has(this.x.text(t))) this.x.scope.set(this.x.text(t));
      } else if (/pattern|list|tuple/.test(t.t)) t.k.forEach(give);
    };
    const visit = (c) => {
      if (/^(global|nonlocal)_statement$/.test(c.t)) c.k.forEach((i) => outside.add(this.x.text(i)));
      if (c.t === 'assignment' || c.t === 'augmented_assignment' || c.t === 'for_statement') give(field(c, 'left'));
      if (c.t === 'as_pattern_target') c.k.forEach(give);
      if (c.t === 'function_definition' || c.t === 'class_definition') give(field(c, 'name'));
      else if (!/^(lambda|.*comprehension|generator_expression)$/.test(c.t)) c.k.forEach(visit);
    };
    n.k.forEach((c) => /^(global|nonlocal)_statement$/.test(c.t) && visit(c));
    n.k.forEach(visit);
  }

  // ---- functions and classes ------------------------------------------------------------------------
  func(n, ext, owner) {
    const id = field(n, 'name');
    const name = this.x.text(id);
    const s = this.x.def(name, owner ? 'method' : 'func', ext, id, owner);
    const key = `${owner || ''}.${name}`;
    let t = this.typeOf(field(n, 'return_type'));
    this.x.within(s, () => {
      const got = this.inner(n, owner, ext);
      t ||= got;
    });
    if (!t) return;
    if (/^async\b/.test(this.x.text(n))) t = { promise: t };
    if (owner && ext.k.some((d) => d.t === 'decorator' && PROPERTY.test(this.x.text(d)))) this.x.f.fieldTypes.set(key, t);
    else this.x.f.returns.set(key, t);
  }

  /** Walks a function. Returns the type of what it returns, if all its returns agree. */
  inner(n, owner, ext = n) {
    let type = null;
    this.x.scoped(() => {
      this.params(field(n, 'parameters'));
      const isStatic = ext.k.some((d) => d.t === 'decorator' && /^@\s*staticmethod\b/.test(this.x.text(d)));
      const first = field(n, 'parameters')?.k[0];
      if (owner && !isStatic && first?.t === 'identifier') this.x.scope.set(this.x.text(first), owner);
      const r = field(n, 'return_type');
      if (r) this.body(r);
      const around = this.returned;
      this.returned = [];
      const b = field(n, 'body');
      const given = new Map(this.x.scope.v);
      this.hoist(b);
      for (const [k, v] of given) this.x.scope.set(k, v);
      this.body(b);
      const [one] = this.returned;
      if (one && this.returned.every((t) => JSON.stringify(t) === JSON.stringify(one)))
        type = one === owner ? { self: true } : one;
      this.returned = around;
    });
    return type;
  }

  decorators(n) {
    return each(n, (q) => q.t === 'decorator' && this.body(q));
  }

  klass(n, ext, owner = null) {
    const id = field(n, 'name');
    const name = this.x.text(id);
    const s = this.x.def(name, 'class', ext, id, owner);
    if (owner && !this.x.f.top.has(name)) this.x.f.top.set(name, s);
    const sup = field(n, 'superclasses');
    this.x.within(s, () => {
      if (sup) {
        const bases = sup.k.map((c) => (c.t === 'subscript' ? c.k[0] : c)).filter((c) => /^(identifier|attribute)$/.test(c.t));
        this.x.f.bases.set(
          name,
          bases.map((c) => this.x.text(c)),
        );
        this.body(sup);
      }
      const old = this.cls;
      this.cls = name;
      // What the class body itself says sees the names of the class; its methods do not.
      const outside = this.x.scope;
      let own = null;
      this.x.scoped(() => (own = this.x.scope));
      for (const c of field(n, 'body').k) {
        const d = c.t === 'decorated_definition' ? field(c, 'definition') : c;
        this.x.scope = own;
        if (d !== c) this.decorators(c);
        const dn = field(d, 'name');
        this.x.scope = outside;
        if (d.t === 'function_definition') this.func(d, c, name);
        else if (d.t === 'class_definition') this.klass(d, c, name);
        else {
          this.x.scope = own;
          const a = c.t === 'expression_statement' && c.k[0]?.t === 'assignment' ? c.k[0] : null;
          const l = a && field(a, 'left');
          this.body(c);
          if (l?.t === 'identifier') {
            this.x.f.fields.add(this.x.text(l));
            const t = this.typeOf(field(a, 'type')) || this.valueType(field(a, 'right'));
            if (t) this.x.f.fieldTypes.set(`${name}.${this.x.text(l)}`, t);
          }
        }
        if (/^(function|class)_definition$/.test(d.t))
          own.set(this.x.text(dn), { use: { q: { type: name }, name: this.x.text(dn) } });
      }
      this.x.scope = outside;
      this.cls = old;
    });
  }

  // ---- imports ------------------------------------------------------------------------------------
  /** An import inside a function is known there only. */
  imp(n, local) {
    const bind = (name, what) => {
      const key = local ? `${name}@${n.s}` : name;
      this.x.f.bind.set(key, what);
      if (local) this.x.scope.set(name, { use: { q: undefined, name: key } });
      return key;
    };
    const parts = (c) => {
      const p = c.t === 'aliased_import' ? field(c, 'name') : c;
      return [p, this.x.text(c.t === 'aliased_import' ? field(c, 'alias') : p)];
    };
    if (n.t === 'import_statement') {
      for (const c of fields(n, 'name')) {
        const [p, as] = parts(c);
        if (local && as.includes('.')) this.x.f.bind.set(as, { spec: this.x.text(p), name: null, node: p });
        else bind(as, { spec: this.x.text(p), name: null, node: p });
      }
      return;
    }
    const m = field(n, 'module_name');
    const spec = this.x.text(m);
    if (child(n, 'wildcard_import')) {
      this.x.f.star.push({ spec, node: m });
      return;
    }
    for (const c of fields(n, 'name')) {
      const [p, as] = parts(c);
      const name = this.x.text(p);
      const key = bind(as, { spec, name, node: m, sub: `${spec}${/\.$/.test(spec) ? '' : '.'}${name}` });
      this.x.want(p, undefined, key);
    }
  }

  // ---- statements -----------------------------------------------------------------------------------
  top(n) {
    const d = n.t === 'decorated_definition' ? field(n, 'definition') : n;
    if (d !== n) this.decorators(n);
    if (d.t === 'function_definition') return this.func(d, n, null);
    if (d.t === 'class_definition') return this.klass(d, n);
    if (/^import(_from)?_statement$/.test(n.t)) return this.imp(n, false);
    if (/^(if_statement|try_statement|with_statement|block|else_clause|except_clause|finally_clause|elif_clause)$/.test(n.t)) {
      for (const c of n.k)
        if (/_statement$|_definition$|_clause$|^block$/.test(c.t) && c.t !== 'with_clause') this.top(c);
        else this.body(c);
      return undefined;
    }
    if (n.t === 'expression_statement' && n.k[0]?.t === 'assignment') {
      const a = n.k[0];
      const l = field(a, 'left');
      if (l.t === 'identifier') {
        const name = this.x.text(l);
        const s = this.x.f.top.get(name) ?? this.x.def(name, 'var', n, l);
        const v = field(a, 'right');
        this.x.within(s, () => {
          this.body(field(a, 'type'));
          this.body(v);
        });
        const t = this.typeOf(field(a, 'type')) || this.valueType(v);
        if (t && t.var !== name) this.x.f.fieldTypes.set(`.${name}`, t);
        return undefined;
      }
    }
    return this.body(n);
  }

  /** The names a `case` gives, and the classes and constants it asks for. */
  capture(n) {
    if (n.t === 'dotted_name') {
      if (n.k.length === 1) this.x.scope.set(this.x.text(n.k[0]));
      else {
        this.x.use(n.k[0]);
        this.x.want(n.k.at(-1), {
          ns: n.k
            .slice(0, -1)
            .map((c) => this.x.text(c))
            .join('.'),
        });
      }
    } else if (n.t === 'class_pattern') {
      const [name, ...rest] = n.k;
      if (name.k.length > 1) this.capture(name);
      else this.x.use(name.k[0]);
      rest.forEach((c) => this.capture(c));
    } else if (n.t === 'keyword_pattern') n.k.slice(1).forEach((c) => this.capture(c));
    else if (n.t === 'identifier') this.x.scope.set(this.x.text(n));
    else if (!SKIP.has(n.t)) each(n, (c) => this.capture(c));
  }

  body(n) {
    if (!n || SKIP.has(n.t) || n.t === 'string_content') return undefined;
    switch (n.t) {
      case 'identifier':
        return this.x.use(n);
      case 'attribute': {
        const o = field(n, 'object');
        const a = field(n, 'attribute');
        this.body(o);
        const full = this.x.text(o);
        const t = o.t === 'identifier' ? this.x.typeOf(full) : undefined;
        if (t?.use && !t.use.q) return this.x.want(a, { ns: t.use.name });
        // A module, a class or a variable of the file: which one is known once all files are read.
        if (o.t === 'identifier' ? t === undefined : this.x.f.bind.has(full)) return this.x.want(a, { ns: full });
        const type = this.valueType(o);
        return this.x.want(a, type ? { type } : { any: true });
      }
      case 'function_definition':
        this.x.scope.set(this.x.text(field(n, 'name')));
        this.inner(n, null);
        return undefined;
      case 'class_definition':
        this.x.scope.set(this.x.text(field(n, 'name')));
        return each(n, (c) => c.f !== 'name' && this.body(c));
      case 'return_statement':
        if (n.k.length) this.returned.push(this.valueType(n.k[0]));
        return each(n, (c) => this.body(c));
      case 'lambda':
        return this.x.scoped(() => {
          this.params(field(n, 'parameters'));
          this.body(field(n, 'body'));
        });
      case 'list_comprehension':
      case 'set_comprehension':
      case 'dictionary_comprehension':
      case 'generator_expression':
        return this.x.scoped(() => {
          for (const c of n.k) {
            if (c.t !== 'for_in_clause') continue;
            this.body(field(c, 'right'));
            this.targets(field(c, 'left'), null);
          }
          for (const c of n.k) if (c.t !== 'for_in_clause') this.body(c);
        });
      case 'assignment': {
        const r = field(n, 'right');
        const ty = field(n, 'type');
        this.body(ty);
        this.body(r);
        return this.targets(field(n, 'left'), this.typeOf(ty) || this.valueType(r));
      }
      case 'named_expression':
        this.body(field(n, 'value'));
        return this.x.scope.set(this.x.text(field(n, 'name')), this.valueType(field(n, 'value')));
      case 'for_statement':
        this.body(field(n, 'right'));
        this.targets(field(n, 'left'), null);
        return each(n, (c) => c.f !== 'left' && c.f !== 'right' && this.body(c));
      case 'as_pattern':
        this.body(n.k[0]);
        if (n.k[1]) each(n.k[1].t === 'as_pattern_target' ? n.k[1] : NOTHING, (c) => this.targets(c, this.valueType(n.k[0])));
        return undefined;
      case 'case_clause':
        return this.x.scoped(() => {
          for (const c of n.k) if (c.t === 'case_pattern') this.capture(c);
          for (const c of n.k) if (c.t !== 'case_pattern') this.body(c);
        });
      case 'keyword_argument':
        return this.body(field(n, 'value'));
      case 'import_statement':
      case 'import_from_statement':
        return this.imp(n, this.x.from !== -1);
      case 'global_statement':
      case 'nonlocal_statement':
        return undefined;
      default:
        return each(n, (c) => this.body(c));
    }
  }
}

export function walkPython(root, x) {
  return new PythonWalk(x).run(root);
}
