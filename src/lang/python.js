// Python: scopes, classes, imports, and as much of types as annotations and constructors tell.
import { field, fields, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
/** `a if x else b`: the type both have, or the one that is known. */
const either = (a, b) => (!a || !b || JSON.stringify(a) === JSON.stringify(b) ? a || b : null);
const OTHER = { other: true }; // a type known not to be a class of the repository
const WRAPPER = /^(Optional|Annotated|ClassVar|Final|Type|type|Required|NotRequired|ReadOnly)$/;
const PROPERTY = /^@\s*(functools\s*\.\s*)?(cached_property|property|cached|abc\.abstractproperty|abstractproperty)\b/;

export function walkPython(root, x) {
  let cls = null; // the class whose method is being read
  let returned = []; // types of what the current function returns

  // ---- types, in the form of World.typeOf ----------------------------------------------------------
  const typeOf = (n) => {
    if (!n) return null;
    switch (n.t) {
      case 'type':
        return typeOf(n.k[0]);
      case 'identifier':
        return x.text(n) === 'Self' ? { self: true } : /^(Any|object)$/.test(x.text(n)) ? null : x.text(n);
      case 'attribute':
      case 'member_type':
        return x.text(n);
      case 'string': {
        const t = x.text(n).slice(1, -1);
        return /^[A-Za-z_][\w.]*$/.test(t) ? t : null;
      }
      case 'generic_type':
      case 'subscript': {
        const name = x.text(n.k[0]).split('.').pop();
        if (!WRAPPER.test(name)) return /^(Awaitable|Coroutine|Union)$/.test(name) ? null : OTHER;
        const arg = n.t === 'subscript' ? n.k[1] : n.k[1]?.k[0];
        return typeOf(arg);
      }
      case 'union_type':
      case 'binary_operator': {
        const some = n.k.filter((c) => x.text(c) !== 'None');
        return some.length === 1 ? typeOf(some[0]) : null;
      }
      case 'none':
        return OTHER;
      default:
        return null;
    }
  };
  const isLocal = (name) => x.typeOf(name) !== undefined;
  const valueType = (v) => {
    if (!v) return null;
    switch (v.t) {
      case 'identifier': {
        const t = x.typeOf(x.text(v));
        if (t?.use) return t.use.q ? null : { var: t.use.name };
        return t === undefined ? { var: x.text(v) } : t;
      }
      case 'attribute': {
        const o = field(v, 'object');
        if (o.t === 'identifier' && !isLocal(x.text(o)) && x.f.bind.has(x.text(o))) return { var: x.text(v) };
        const t = valueType(o);
        return t && { in: t, field: x.text(field(v, 'attribute')) };
      }
      case 'call': {
        const fn = field(v, 'function');
        const name = x.text(fn);
        if (name === 'super') return (x.f.bases.get(cls) || [])[0] || OTHER;
        if (fn.t === 'identifier') {
          const t = x.typeOf(name);
          if (t?.use) return t.use.q ? null : { call: t.use.name };
          return t === undefined ? { call: name } : typeof t === 'string' && name === 'cls' ? t : null;
        }
        if (fn.t !== 'attribute') return null;
        const o = field(fn, 'object');
        if (/^[\w.]+$/.test(x.text(o)) && !isLocal(x.text(o)) && x.f.bind.has(x.text(o))) return { call: name };
        const t = valueType(o);
        return t && { call: { in: t, field: x.text(field(fn, 'attribute')) } };
      }
      case 'await': {
        const t = valueType(v.k[0]);
        return t && { await: t };
      }
      case 'parenthesized_expression':
        return valueType(v.k[0]);
      case 'conditional_expression':
        return either(valueType(v.k[0]), valueType(v.k[2]));
      case 'boolean_operator':
        return x.f.src.slice(v.k[0].e, v.k[1].s).includes('or') ? either(valueType(v.k[0]), valueType(v.k[1])) : null;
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
  };

  // ---- names --------------------------------------------------------------------------------------
  const params = (n) => {
    for (const p of n?.k || []) {
      const splat = p.t === 'typed_parameter' ? p.k[0] : p;
      const id = p.t === 'identifier' ? p : field(p, 'name') || (splat.t === 'identifier' ? splat : child(splat, 'identifier'));
      const ty = field(p, 'type');
      if (ty) body(ty);
      const v = field(p, 'value');
      if (v) body(v);
      const packed = /splat/.test(splat.t); // *args: Foo is a tuple of Foo
      if (id) x.scope.set(x.text(id), packed ? OTHER : typeOf(ty));
    }
  };
  const selfField = (n) => n.t === 'attribute' && cls && x.typeOf(x.text(field(n, 'object'))) === cls;
  const targets = (n, ty) => {
    if (n.t === 'identifier') {
      const old = x.scope.v.get(x.text(n));
      if (!(ty === null && typeof old === 'string')) x.scope.set(x.text(n), ty);
    } else if (/pattern|list|tuple/.test(n.t)) each(n, (c) => targets(c, null));
    else if (n.t === 'attribute') {
      // Giving a field a value makes it a field, not a use of some method called the same.
      const name = x.text(field(n, 'attribute'));
      x.f.fields.add(name);
      if (selfField(n) && ty && !x.f.fieldTypes.has(`${cls}.${name}`)) x.f.fieldTypes.set(`${cls}.${name}`, ty);
      body(field(n, 'object'));
    } else body(n);
  };
  /** Python decides per function which names are local: those given a value anywhere in it. */
  const hoist = (n, outside = new Set()) => {
    const give = (t) => {
      if (t.t === 'identifier') {
        if (!outside.has(x.text(t))) x.scope.set(x.text(t));
      } else if (/pattern|list|tuple/.test(t.t)) t.k.forEach(give);
    };
    const visit = (c) => {
      if (/^(global|nonlocal)_statement$/.test(c.t)) c.k.forEach((i) => outside.add(x.text(i)));
      if (c.t === 'assignment' || c.t === 'augmented_assignment' || c.t === 'for_statement') give(field(c, 'left'));
      if (c.t === 'as_pattern_target') c.k.forEach(give);
      if (c.t === 'function_definition' || c.t === 'class_definition') give(field(c, 'name'));
      else if (!/^(lambda|.*comprehension|generator_expression)$/.test(c.t)) c.k.forEach(visit);
    };
    n.k.forEach((c) => /^(global|nonlocal)_statement$/.test(c.t) && visit(c));
    n.k.forEach(visit);
  };

  // ---- functions and classes ------------------------------------------------------------------------
  const func = (n, ext, owner) => {
    const id = field(n, 'name');
    const name = x.text(id);
    const s = x.def(name, owner ? 'method' : 'func', ext, id, owner);
    const key = `${owner || ''}.${name}`;
    let t = typeOf(field(n, 'return_type'));
    x.within(s, () => {
      const got = inner(n, owner, ext);
      t ||= got;
    });
    if (!t) return;
    if (/^async\b/.test(x.text(n))) t = { promise: t };
    if (owner && ext.k.some((d) => d.t === 'decorator' && PROPERTY.test(x.text(d)))) x.f.fieldTypes.set(key, t);
    else x.f.returns.set(key, t);
  };
  /** Walks a function. Returns the type of what it returns, if all its returns agree. */
  const inner = (n, owner, ext = n) => {
    let type = null;
    x.scoped(() => {
      params(field(n, 'parameters'));
      const isStatic = ext.k.some((d) => d.t === 'decorator' && /^@\s*staticmethod\b/.test(x.text(d)));
      const first = field(n, 'parameters')?.k[0];
      if (owner && !isStatic && first?.t === 'identifier') x.scope.set(x.text(first), owner);
      const r = field(n, 'return_type');
      if (r) body(r);
      const around = returned;
      returned = [];
      const b = field(n, 'body');
      const given = new Map(x.scope.v);
      hoist(b);
      for (const [k, v] of given) x.scope.set(k, v);
      body(b);
      const [one] = returned;
      if (one && returned.every((t) => JSON.stringify(t) === JSON.stringify(one))) type = one === owner ? { self: true } : one;
      returned = around;
    });
    return type;
  };
  const decorators = (n) => each(n, (q) => q.t === 'decorator' && body(q));
  const klass = (n, ext, owner = null) => {
    const id = field(n, 'name');
    const name = x.text(id);
    const s = x.def(name, 'class', ext, id, owner);
    if (owner && !x.f.top.has(name)) x.f.top.set(name, s);
    const sup = field(n, 'superclasses');
    x.within(s, () => {
      if (sup) {
        const bases = sup.k.map((c) => (c.t === 'subscript' ? c.k[0] : c)).filter((c) => /^(identifier|attribute)$/.test(c.t));
        x.f.bases.set(
          name,
          bases.map((c) => x.text(c)),
        );
        body(sup);
      }
      const old = cls;
      cls = name;
      // What the class body itself says sees the names of the class; its methods do not.
      const outside = x.scope;
      let own = null;
      x.scoped(() => (own = x.scope));
      for (const c of field(n, 'body').k) {
        const d = c.t === 'decorated_definition' ? field(c, 'definition') : c;
        x.scope = own;
        if (d !== c) decorators(c);
        const dn = field(d, 'name');
        x.scope = outside;
        if (d.t === 'function_definition') func(d, c, name);
        else if (d.t === 'class_definition') klass(d, c, name);
        else {
          x.scope = own;
          const a = c.t === 'expression_statement' && c.k[0]?.t === 'assignment' ? c.k[0] : null;
          const l = a && field(a, 'left');
          body(c);
          if (l?.t === 'identifier') {
            x.f.fields.add(x.text(l));
            const t = typeOf(field(a, 'type')) || valueType(field(a, 'right'));
            if (t) x.f.fieldTypes.set(`${name}.${x.text(l)}`, t);
          }
        }
        if (/^(function|class)_definition$/.test(d.t)) own.set(x.text(dn), { use: { q: { type: name }, name: x.text(dn) } });
      }
      x.scope = outside;
      cls = old;
    });
  };

  // ---- imports ------------------------------------------------------------------------------------
  /** An import inside a function is known there only. */
  const imp = (n, local) => {
    const bind = (name, what) => {
      const key = local ? `${name}@${n.s}` : name;
      x.f.bind.set(key, what);
      if (local) x.scope.set(name, { use: { q: undefined, name: key } });
      return key;
    };
    const parts = (c) => {
      const p = c.t === 'aliased_import' ? field(c, 'name') : c;
      return [p, x.text(c.t === 'aliased_import' ? field(c, 'alias') : p)];
    };
    if (n.t === 'import_statement') {
      for (const c of fields(n, 'name')) {
        const [p, as] = parts(c);
        if (local && as.includes('.')) x.f.bind.set(as, { spec: x.text(p), name: null, node: p });
        else bind(as, { spec: x.text(p), name: null, node: p });
      }
      return;
    }
    const m = field(n, 'module_name');
    const spec = x.text(m);
    if (child(n, 'wildcard_import')) {
      x.f.star.push({ spec, node: m });
      return;
    }
    for (const c of fields(n, 'name')) {
      const [p, as] = parts(c);
      const name = x.text(p);
      const key = bind(as, { spec, name, node: m, sub: `${spec}${/\.$/.test(spec) ? '' : '.'}${name}` });
      x.want(p, undefined, key);
    }
  };

  // ---- statements -----------------------------------------------------------------------------------
  const top = (n) => {
    const d = n.t === 'decorated_definition' ? field(n, 'definition') : n;
    if (d !== n) decorators(n);
    if (d.t === 'function_definition') return func(d, n, null);
    if (d.t === 'class_definition') return klass(d, n);
    if (/^import(_from)?_statement$/.test(n.t)) return imp(n, false);
    if (/^(if_statement|try_statement|with_statement|block|else_clause|except_clause|finally_clause|elif_clause)$/.test(n.t)) {
      for (const c of n.k)
        if (/_statement$|_definition$|_clause$|^block$/.test(c.t) && c.t !== 'with_clause') top(c);
        else body(c);
      return undefined;
    }
    if (n.t === 'expression_statement' && n.k[0]?.t === 'assignment') {
      const a = n.k[0];
      const l = field(a, 'left');
      if (l.t === 'identifier') {
        const name = x.text(l);
        const s = x.f.top.get(name) ?? x.def(name, 'var', n, l);
        const v = field(a, 'right');
        x.within(s, () => {
          body(field(a, 'type'));
          body(v);
        });
        const t = typeOf(field(a, 'type')) || valueType(v);
        if (t && t.var !== name) x.f.fieldTypes.set(`.${name}`, t);
        return undefined;
      }
    }
    return body(n);
  };
  /** The names a `case` gives, and the classes and constants it asks for. */
  const capture = (n) => {
    if (n.t === 'dotted_name') {
      if (n.k.length === 1) x.scope.set(x.text(n.k[0]));
      else {
        x.use(n.k[0]);
        x.want(n.k.at(-1), {
          ns: n.k
            .slice(0, -1)
            .map((c) => x.text(c))
            .join('.'),
        });
      }
    } else if (n.t === 'class_pattern') {
      const [name, ...rest] = n.k;
      if (name.k.length > 1) capture(name);
      else x.use(name.k[0]);
      rest.forEach(capture);
    } else if (n.t === 'keyword_pattern') n.k.slice(1).forEach(capture);
    else if (n.t === 'identifier') x.scope.set(x.text(n));
    else if (!SKIP.has(n.t)) each(n, capture);
  };
  const body = (n) => {
    if (!n || SKIP.has(n.t) || n.t === 'string_content') return undefined;
    switch (n.t) {
      case 'identifier':
        return x.use(n);
      case 'attribute': {
        const o = field(n, 'object');
        const a = field(n, 'attribute');
        body(o);
        const full = x.text(o);
        const t = o.t === 'identifier' ? x.typeOf(full) : undefined;
        if (t?.use && !t.use.q) return x.want(a, { ns: t.use.name });
        // A module, a class or a variable of the file: which one is known once all files are read.
        if (o.t === 'identifier' ? t === undefined : x.f.bind.has(full)) return x.want(a, { ns: full });
        const type = valueType(o);
        return x.want(a, type ? { type } : { any: true });
      }
      case 'function_definition':
        x.scope.set(x.text(field(n, 'name')));
        inner(n, null);
        return undefined;
      case 'class_definition':
        x.scope.set(x.text(field(n, 'name')));
        return each(n, (c) => c.f !== 'name' && body(c));
      case 'return_statement':
        if (n.k.length) returned.push(valueType(n.k[0]));
        return each(n, body);
      case 'lambda':
        return x.scoped(() => {
          params(field(n, 'parameters'));
          body(field(n, 'body'));
        });
      case 'list_comprehension':
      case 'set_comprehension':
      case 'dictionary_comprehension':
      case 'generator_expression':
        return x.scoped(() => {
          for (const c of n.k) {
            if (c.t !== 'for_in_clause') continue;
            body(field(c, 'right'));
            targets(field(c, 'left'), null);
          }
          for (const c of n.k) if (c.t !== 'for_in_clause') body(c);
        });
      case 'assignment': {
        const r = field(n, 'right');
        const ty = field(n, 'type');
        body(ty);
        body(r);
        return targets(field(n, 'left'), typeOf(ty) || valueType(r));
      }
      case 'named_expression':
        body(field(n, 'value'));
        return x.scope.set(x.text(field(n, 'name')), valueType(field(n, 'value')));
      case 'for_statement':
        body(field(n, 'right'));
        targets(field(n, 'left'), null);
        return each(n, (c) => c.f !== 'left' && c.f !== 'right' && body(c));
      case 'as_pattern':
        body(n.k[0]);
        if (n.k[1]) each(n.k[1].t === 'as_pattern_target' ? n.k[1] : NOTHING, (c) => targets(c, valueType(n.k[0])));
        return undefined;
      case 'case_clause':
        return x.scoped(() => {
          for (const c of n.k) if (c.t === 'case_pattern') capture(c);
          for (const c of n.k) if (c.t !== 'case_pattern') body(c);
        });
      case 'keyword_argument':
        return body(field(n, 'value'));
      case 'import_statement':
      case 'import_from_statement':
        return imp(n, x.from !== -1);
      case 'global_statement':
      case 'nonlocal_statement':
        return undefined;
      default:
        return each(n, body);
    }
  };
  each(root, top);
}
