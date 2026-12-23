// C and C++ share one grammar and one walker.
import { field, fields, child } from '../parse.js';
import { isTaken } from './preprocessor.js';
import { SKIP, each } from './walk.js';

export function walkC(root, x) {
  const cpp = x.f.lang === 'cpp';
  /** Define a name. Of several definitions, the one in the #if branch that is compiled counts. */
  const define = (name, kind, node, nameNode, owner = null) => {
    const { syms } = x.table;
    const old = owner ? undefined : syms[x.f.top.get(name)];
    const id = x.def(name, kind, node, nameNode, owner);
    const sym = syms[id];
    sym.live = isTaken(node, x.f.src, x.world.defined, cpp);
    sym.lost = isLost(node);
    if (owner) return id;
    if (kind !== 'proto') x.f.defs.set(name, [...(x.f.defs.get(name) || []), id]);
    const isType = kind === 'type' || kind === 'class';
    if (isType && !(syms[x.f.types.get(name)]?.live > sym.live)) x.f.types.set(name, id);
    // A function and a struct of the same name are two things; the bare name means the function.
    if (old && old.kind !== 'proto' && (old.live > sym.live || (isType && old.kind === 'func'))) x.f.top.set(name, old.id);
    return id;
  };
  const constants = (list, owner) => {
    for (const m of list.k) {
      if (m.t !== 'enumerator') continue;
      const id = field(m, 'name');
      x.f.top.set(x.text(id), x.table.def(x.f, x.text(id), 'const', m, id, owner));
      if (field(m, 'value')) body(field(m, 'value'));
    }
  };
  /** The body of a function that did not parse: what looks like a global there is a local. */
  const isLost = (n) => {
    for (let q = n.p; q; q = q.p) if (q.t === 'ERROR') return true;
    return false;
  };
  const declName = (n) => {
    while (
      n &&
      !['identifier', 'field_identifier', 'type_identifier', 'qualified_identifier', 'destructor_name', 'operator_name'].includes(
        n.t,
      )
    ) {
      const d = field(n, 'declarator') || n.k.find((c) => /declarator$|identifier$/.test(c.t));
      if (!d) return null;
      n = d;
    }
    return n;
  };
  const isFunc = (n) => {
    while (n) {
      if (n.t === 'function_declarator') return n;
      n = field(n, 'declarator') || (/declarator$/.test(n.t) ? n.k.find((c) => /declarator$/.test(c.t)) : null);
    }
    return null;
  };
  const isStatic = (n) => n.k.some((c) => c.t === 'storage_class_specifier' && x.text(c) === 'static');
  const typeName = (n) => {
    const t = field(n, 'type');
    if (!t) return null;
    if (/_specifier$/.test(t.t)) return x.text(field(t, 'name')) || null;
    return t.t === 'type_identifier' ? x.text(t) : t.t === 'qualified_identifier' ? x.text(t.k[t.k.length - 1]) : null;
  };
  const locals = (n) => {
    for (const d of fields(n, 'declarator')) {
      const id = declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
      if (id) x.scope.set(x.text(id), typeName(n));
    }
  };

  let naming = null; // the name being defined is not a use of it
  const func = (n, owner) => {
    const fd = isFunc(field(n, 'declarator')),
      id = fd && declName(fd);
    if (!id) return each(n, body);
    let name = x.text(id),
      own = owner,
      at = id;
    if (id.t === 'qualified_identifier') {
      let q = id;
      const scope = [];
      while (q.t === 'qualified_identifier') {
        const s = field(q, 'scope');
        if (s) scope.push(x.text(s));
        q = field(q, 'name');
      }
      own = (cpp && scope.pop()) || owner; // C has no A::b; an unknown word before the type looks like one
      name = x.text(q);
      at = q;
    }
    if (/^[A-Z_\d]+$/.test(name) && x.world.defined.names.has(name)) return each(n, body); // PRIV(name)(…) {: named by a macro
    const ext = n.p.t === 'template_declaration' ? n.p : n;
    const sym = define(name, own ? 'method' : 'func', ext, at, own);
    naming = id;
    if (isStatic(n) && !own) x.f.priv.add(name);
    x.within(sym, () =>
      x.scoped(() => {
        x.scope.cls = own;
        for (const c of n.k)
          if (c.f !== 'body') {
            if (c.t !== 'storage_class_specifier') body(c);
          }
        const ps = field(fd, 'parameters');
        for (const p of ps?.k || []) {
          const d = declName(field(p, 'declarator'));
          if (d) x.scope.set(x.text(d), typeName(p));
        }
        const b = field(n, 'body');
        if (b) body(b);
        for (const c of n.k) if (c.t === 'field_initializer_list') body(c);
      }),
    );
  };
  const typeBody = (n, extent, alias) => {
    const nm = field(n, 'name') || alias,
      b = field(n, 'body');
    if (b && !nm && n.t === 'enum_specifier') constants(b, -1);
    if (!b || !nm) return -1;
    const name = x.text(nm.t === 'template_type' ? nm.k[0] : nm);
    const id = define(name, n.t === 'class_specifier' ? 'class' : 'type', extent, nm);
    if (alias) {
      x.f.top.set(x.text(alias), id);
      x.f.types.set(x.text(alias), id);
    }
    const base = child(n, 'base_class_clause');
    if (base)
      x.f.bases.set(
        name,
        base.k.filter((c) => /identifier|template_type/.test(c.t)).map((c) => x.text(c).replace(/<[\s\S]*$/, '')),
      );
    x.within(id, () => {
      if (base) each(base, body);
      constants(b, id);
      for (const m of b.k) {
        if (m.t === 'enumerator') continue;
        if (m.t === 'function_definition') func(m, name);
        else if (m.t === 'template_declaration') {
          const fd = child(m, 'function_definition');
          if (fd) func(fd, name);
        } else if (m.t === 'field_declaration') {
          const ty = typeName(m);
          for (const d of fields(m, 'declarator')) {
            const i = declName(d);
            if (!i) continue;
            if (
              isFunc(d) && d.t !== 'function_declarator'
                ? false
                : isFunc(d) && field(isFunc(d), 'declarator')?.t !== 'parenthesized_declarator'
            )
              x.def(x.text(i), 'method', m, i, name);
            else x.f.fieldTypes.set(`${name}.${x.text(i)}`, ty);
          }
          const t = field(m, 'type');
          if (t) {
            if (/_specifier$/.test(t.t) && field(t, 'body')) typeBody(t, t);
            else body(t);
          }
          for (const d of fields(m, 'declarator')) body(d);
        } else body(m);
      }
    });
    return id;
  };
  const macro = (n) => {
    const id = field(n, 'name');
    const v = field(n, 'value');
    const first = x.f.src.slice(n.p.s, n.p.s + 200);
    const guard = !v && /^\s*#\s*(?:ifndef\s+|if\s+!\s*defined\s*\(?\s*)(\w+)/.exec(first)?.[1];
    if (v || n.t === 'preproc_function_def' || guard !== x.text(id)) define(x.text(id), 'macro', n, id);
  };
  const top = (n) => {
    switch (n.t) {
      case 'preproc_include': {
        const p = field(n, 'path');
        if (!p) return;
        const spec = x.text(p).replace(/^["<]|[">]$/g, '');
        return void x.f.star.push({ spec, node: p, live: isTaken(n, x.f.src, x.world.defined, cpp) });
      }
      case 'preproc_def':
      case 'preproc_function_def':
        return macro(n);
      case 'function_definition':
        return func(n, null);
      case 'namespace_definition': {
        const i = field(n, 'name');
        if (i) for (const s of x.text(i).split('::')) x.world.namespaces.add(s);
        return each(n, top);
      }
      case 'template_declaration':
      case 'linkage_specification':
      case 'declaration_list':
      case 'preproc_ifdef':
      case 'preproc_if':
      case 'preproc_else':
      case 'preproc_elif':
      case 'translation_unit':
      case 'ERROR':
        return each(n, top);
      case 'type_definition': {
        const t = field(n, 'type'),
          names = fields(n, 'declarator');
        if (t && /_specifier$/.test(t.t) && field(t, 'body')) {
          const a = names.find((d) => d.t === 'type_identifier');
          typeBody(t, n, a);
          return;
        }
        // `typedef struct x x;` only announces a type whose body is elsewhere.
        const ahead = t && /_specifier$/.test(t.t) && names.length === 1 && x.text(field(t, 'name')) === x.text(names[0]);
        for (const d of names) {
          const i = declName(d);
          if (i) {
            const s = define(x.text(i), ahead ? 'proto' : 'type', n, i);
            x.within(s, () => {
              if (t) body(t);
              body(d);
            });
          }
        }
        return;
      }
      case 'struct_specifier':
      case 'union_specifier':
      case 'enum_specifier':
      case 'class_specifier':
        return void typeBody(n, n.p.t === 'declaration' || n.p.t === 'template_declaration' ? n.p : n);
      case 'alias_declaration': {
        const i = field(n, 'name');
        const s = define(x.text(i), 'type', n, i);
        x.within(s, () => body(field(n, 'type')));
        return;
      }
      case 'declaration': {
        const t = field(n, 'type');
        if (t && /_specifier$/.test(t.t) && field(t, 'body')) typeBody(t, t);
        else if (t) body(t);
        const ext = n.k.some((c) => c.t === 'storage_class_specifier' && x.text(c) === 'extern');
        for (const d of fields(n, 'declarator')) {
          const i = declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
          if (!i) continue;
          const fd = d.t !== 'init_declarator' && isFunc(d);
          if (fd && field(fd, 'declarator')?.t !== 'parenthesized_declarator') {
            const s = x.def(x.text(i.t === 'qualified_identifier' ? i.k[i.k.length - 1] : i), 'proto', n, i);
            x.within(s, () => body(field(fd, 'parameters')));
            continue;
          }
          if (ext) continue;
          if (isLost(n) && !isStatic(n)) {
            if (d.t === 'init_declarator') body(field(d, 'value'));
            continue;
          }
          const s = define(x.text(i), 'var', n, i);
          if (isStatic(n)) x.f.priv.add(x.text(i));
          const v = d.t === 'init_declarator' && field(d, 'value');
          if (v) x.within(s, () => body(v));
        }
        return;
      }
      default:
        if (!SKIP.has(n.t)) body(n);
    }
  };
  const body = (n) => {
    if (!n || SKIP.has(n.t)) return;
    switch (n.t) {
      case 'identifier':
        return n === naming ? undefined : x.use(n);
      case 'type_identifier':
        return n === naming ? undefined : x.want(n, { tag: true });
      case 'namespace_identifier':
        return;
      case 'preproc_def':
      case 'preproc_function_def':
        return macro(n);
      case 'true':
      case 'false':
      case 'null': // TRUE and NULL are macros, which the grammar takes for words of the language
        return /^[A-Z]/.test(x.text(n)) ? x.want(n) : undefined;
      case 'compound_statement':
      case 'for_statement':
      case 'for_range_loop':
      case 'lambda_expression':
        return x.scoped(() => {
          if (n.t === 'for_range_loop') locals(n);
          each(n, body);
        });
      case 'declaration': {
        const t = field(n, 'type');
        if (t) body(t);
        for (const d of fields(n, 'declarator')) {
          if (d.t === 'init_declarator') {
            const v = field(d, 'value');
            if (v) body(v);
          } else declSizes(d);
        }
        return locals(n);
      }
      case 'parameter_declaration':
      case 'optional_parameter_declaration': {
        const t = field(n, 'type');
        if (t) body(t);
        return;
      }
      case 'qualified_identifier': {
        const s = field(n, 'scope'),
          m = field(n, 'name');
        if (m.t === 'qualified_identifier') return body(m);
        if (s) {
          x.want(m.t === 'template_function' ? m.k[0] : m, { ns: x.text(s) });
          if (/^[A-Z]/.test(x.text(s))) x.want(s, { tag: true });
        }
        return;
      }
      case 'field_expression': {
        const o = field(n, 'argument'),
          m = field(n, 'field');
        body(o);
        if (n.p.t !== 'call_expression' || n.p.k[0] !== n || !m) return;
        const t = o.t === 'this' ? (x.scope.get('this') ?? clsOf(x.scope)) : o.t === 'identifier' ? x.typeOf(x.text(o)) : null;
        if (x.f.lang === 'cpp') x.want(m, t ? { type: t } : { any: true });
        return;
      }
      case 'field_identifier':
      case 'field_designator':
      case 'statement_identifier':
        return;
      case 'struct_specifier':
      case 'union_specifier':
      case 'enum_specifier':
      case 'class_specifier': {
        const i = field(n, 'name');
        if (i) x.want(i.t === 'template_type' ? i.k[0] : i, { tag: true });
        return;
      }
      default:
        each(n, body);
    }
  };
  const declSizes = (d) => {
    for (const c of d.k)
      if (c.f === 'size') body(c);
      else if (/declarator$/.test(c.t)) declSizes(c);
  };
  const clsOf = (s) => {
    for (; s; s = s.up) if (s.cls) return s.cls;
    return null;
  };
  top(root);
}
