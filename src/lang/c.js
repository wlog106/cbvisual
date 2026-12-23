// C and C++ share one grammar and one walker.
import { field, fields, child } from '../parse.js';

import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true }; // a type known not to be a class of the repository
const SMART = /^(unique_ptr|shared_ptr|weak_ptr|optional|reference_wrapper|atomic)$/; // reached through with -> or *

export function walkC(root, x) {
  const cpp = x.f.lang === 'cpp';
  const levelOf = (n) => x.world.branches.level(x.f, x.f.ix.pos(n.s)[0]);
  const nameType = (name, id) => {
    const { syms } = x.table;
    if (!(syms[x.f.types.get(name)]?.live > syms[id].live)) x.f.types.set(name, id);
  };
  /** Define a name. Of several definitions, the one in the #if branch that is compiled counts. */
  const define = (name, kind, node, nameNode, owner = null) => {
    const { syms } = x.table;
    const old = owner ? undefined : syms[x.f.top.get(name)];
    const id = x.def(name, kind, node, nameNode, owner);
    const sym = syms[id];
    sym.live = levelOf(node);
    sym.lost = isLost(node);
    if (owner) return id;
    if (kind !== 'proto') x.f.defs.set(name, [...(x.f.defs.get(name) || []), id]);
    const isType = kind === 'type' || kind === 'class';
    if (isType) nameType(name, id);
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
  const isNamedByMacro = (name) => /^[A-Z_\d]+$/.test(name) && x.world.defined.names.has(name);
  const NAMES = /^(identifier|field_identifier|type_identifier|qualified_identifier|destructor_name|operator_name)$/;
  const declName = (n) => {
    while (n && !NAMES.test(n.t)) n = field(n, 'declarator') || n.k.find((c) => /declarator$|identifier$/.test(c.t)) || null;
    return (n && wrapped(n)) || n;
  };
  /**
   * The name inside `int PRIV(name)(int a)`, `typedef int GIT_CALLBACK(name)(void)` or
   * `extern int (name)(void)`, which the grammar takes for a function that returns a function.
   */
  const wrapped = (n) => {
    const p = n.p;
    if (p?.t !== 'function_declarator' || (p.p.t !== 'function_declarator' && !isNamedByMacro(x.text(n)))) return null;
    const list = field(p, 'parameters')?.k || [];
    if (list.length !== 1 || list[0].k.length !== 1 || list[0].k[0].t !== 'type_identifier') return null;
    if (isNamedByMacro(x.text(n)) && !wrappers.has(n.s)) {
      wrappers.add(n.s);
      x.want(n);
    }
    return list[0].k[0];
  };
  const wrappers = new Set(); // where macros such as PRIV were noted already
  const isFunc = (n) => {
    while (n) {
      if (n.t === 'function_declarator') {
        const inner = field(n, 'declarator');
        return n.p.t !== 'function_declarator' && inner && NAMES.test(inner.t) && wrapped(inner) ? null : n;
      }
      n = field(n, 'declarator') || (/declarator$/.test(n.t) ? n.k.find((c) => /declarator$/.test(c.t)) : null);
    }
    return null;
  };
  /** `int (*f)(void)` is a variable, `int (f)(void)` a function that no macro may replace. */
  const isPointer = (fd) => {
    const d = field(fd, 'declarator');
    return d?.t === 'parenthesized_declarator' && d.k[0]?.t !== 'identifier';
  };
  const isStatic = (n) => n.k.some((c) => c.t === 'storage_class_specifier' && x.text(c) === 'static');
  // ---- types, in the form of World.typeOf (C++ only: C has no methods to find) ----
  const typeOf = (t) => {
    if (!t) return null;
    switch (t.t) {
      case 'type_identifier':
        return x.text(t);
      case 'struct_specifier':
      case 'union_specifier':
      case 'class_specifier':
        return x.text(field(t, 'name')) || null;
      case 'type_descriptor':
        return typeOf(field(t, 'type'));
      case 'template_type': {
        const first = field(t, 'arguments')?.k[0];
        return SMART.test(x.text(field(t, 'name'))) ? typeOf(first) : x.text(field(t, 'name'));
      }
      case 'qualified_identifier': {
        const inner = field(t, 'name');
        const scope = x.text(field(t, 'scope'));
        if (inner?.t === 'template_type' && SMART.test(x.text(field(inner, 'name')))) return typeOf(inner);
        return scope === 'std' ? OTHER : `${scope}::${x.text(inner).replace(/<[\s\S]*$/, '')}`;
      }
      case 'primitive_type':
      case 'sized_type_specifier':
        return OTHER;
      default:
        return null; // auto
    }
  };
  const typeName = (n) => typeOf(field(n, 'type'));
  const valueType = (v) => {
    if (!v || !cpp) return null;
    switch (v.t) {
      case 'this':
        return clsOf(x.scope);
      case 'identifier': {
        const t = x.typeOf(x.text(v));
        if (t !== undefined) return t;
        const cls = clsOf(x.scope);
        return cls ? { in: cls, field: x.text(v) } : { var: x.text(v) };
      }
      case 'field_expression': {
        const t = valueType(field(v, 'argument'));
        return t && { in: t, field: x.text(field(v, 'field')) };
      }
      case 'pointer_expression':
      case 'parenthesized_expression':
        return valueType(v.k.at(-1));
      case 'new_expression':
      case 'cast_expression':
      case 'compound_literal_expression':
        return typeOf(field(v, 'type'));
      case 'call_expression': {
        const fn = field(v, 'function');
        const cls = clsOf(x.scope);
        const name = x.text(fn);
        if (fn.t === 'identifier') return cls ? { call: { in: cls, field: name }, or: { call: name } } : { call: name };
        if (fn.t === 'template_function')
          return /_cast$|^make_(unique|shared)$/.test(x.text(field(fn, 'name'))) ? typeOf(field(fn, 'arguments')?.k[0]) : null;
        if (fn.t === 'qualified_identifier') {
          const f = field(fn, 'name');
          if (f?.t === 'template_function' && /^make_(unique|shared)$/.test(x.text(field(f, 'name'))))
            return typeOf(field(f, 'arguments')?.k[0]);
          return { call: { in: x.text(field(fn, 'scope')), field: x.text(f) }, or: { call: name } };
        }
        if (fn.t !== 'field_expression') return null;
        const t = valueType(field(fn, 'argument'));
        return t && { call: { in: t, field: x.text(field(fn, 'field')) } };
      }
      case 'string_literal':
      case 'number_literal':
      case 'lambda_expression':
        return OTHER;
      default:
        return null;
    }
  };
  /** How many arguments a call gives, when this node is what is called. */
  const argsOf = (n) => {
    let top = n;
    while (/^(qualified_identifier|template_function|field_expression)$/.test(top.p?.t) && top.p.k.at(-1) === top) top = top.p;
    return cpp && top.p?.t === 'call_expression' && top.p.k[0] === top
      ? field(top.p, 'arguments')?.k.filter((c) => c.t !== 'comment').length
      : undefined;
  };
  const noteArity = (id, owner, name, fd) => {
    const list = (field(fd, 'parameters')?.k || []).filter((p) => /parameter/.test(p.t) && x.text(p) !== 'void');
    const open = /\.\.\./.test(x.text(field(fd, 'parameters')));
    x.overload(owner, name, id, list.filter((p) => p.t === 'parameter_declaration').length, open ? Infinity : list.length);
  };
  const locals = (n) => {
    for (const d of fields(n, 'declarator')) {
      const id = declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
      const v = d.t === 'init_declarator' ? field(d, 'value') : null;
      if (id) x.scope.set(x.text(id), typeName(n) || valueType(v));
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

    const ext = n.p.t === 'template_declaration' ? n.p : n;
    const sym = define(name, own ? 'method' : 'func', ext, at, own);
    if (cpp) {
      noteArity(sym, own, name, fd);
      x.f.returns.set(`${own || ''}.${name}`, typeName(n));
    }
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
          if (d) x.scope.set(x.text(d), typeName(p) || OTHER);
        }
        const b = field(n, 'body');
        if (b) body(b);
        for (const c of n.k) if (c.t === 'field_initializer_list') body(c);
      }),
    );
  };
  /** A method that a class declares. Its body, if it has one, is somewhere else. */
  const announce = (m, d, id, owner) => {
    const s = x.def(x.text(id), /=\s*0\s*;?\s*$/.test(x.text(m)) ? 'method' : 'proto', m, id, owner);
    noteArity(s, owner, x.text(id), isFunc(d));
    x.f.returns.set(`${owner}.${x.text(id)}`, typeName(m));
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
      nameType(x.text(alias), id);
    }
    const base = child(n, 'base_class_clause');
    if (base)
      x.f.bases.set(
        name,
        base.k.filter((c) => /identifier|template_type/.test(c.t)).map((c) => x.text(c).replace(/<[\s\S]*$/, '')),
      );
    x.within(id, () =>
      x.scoped(() => {
        x.scope.cls = name;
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
              // In C these are fields that point to functions.
              if (cpp && d.t === 'function_declarator' && !isPointer(d)) announce(m, d, i, name);
              else x.f.fieldTypes.set(`${name}.${x.text(i)}`, ty || OTHER);
            }
            const t = field(m, 'type');
            if (t) {
              if (/_specifier$/.test(t.t) && field(t, 'body')) {
                const inner = typeBody(t, t);
                if (inner >= 0) x.member(name, x.text(field(t, 'name')), inner);
              } else body(t);
            }
            for (const d of fields(m, 'declarator')) body(d);
          } else body(m);
        }
      }),
    );
    return id;
  };
  const macro = (n) => {
    const id = field(n, 'name');
    if (/^(const|inline|static|extern|volatile|register|restrict|signed|void|int|bool|true|false)$/.test(x.text(id))) return; // for old compilers
    const v = field(n, 'value');
    const first = x.f.src.slice(n.p.s, n.p.s + 200);
    const guard =
      !v && n.p.e - n.p.s > x.f.src.length / 2 && /^\s*#\s*(?:ifndef\s+|if\s+!\s*defined\s*\(?\s*)(\w+)/.exec(first)?.[1];
    if (v || n.t === 'preproc_function_def' || guard !== x.text(id)) define(x.text(id), 'macro', n, id);
  };
  const top = (n) => {
    switch (n.t) {
      case 'preproc_include': {
        const p = field(n, 'path');
        if (!p) return;
        const spec = x.text(p).replace(/^["<]|[">]$/g, '');
        return void x.f.star.push({ spec, node: p, live: levelOf(n) });
      }
      case 'preproc_def':
      case 'preproc_function_def':
        return macro(n);
      case 'function_definition':
        return func(n, null);
      case 'namespace_definition': {
        const i = field(n, 'name');
        const names = i ? x.text(i).split('::') : [];
        for (const s of names) x.world.namespaces.add(s);
        return x.inSpace(names.at(-1) || '', () => each(n, top));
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
            naming = i;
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
          if (fd && !isPointer(fd)) {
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
      case 'expression_statement': {
        // `int (name) (State *s);` looks like a call of a call
        const outer = n.k[0]?.t === 'call_expression' ? field(n.k[0], 'function') : null;
        const id = outer?.t === 'call_expression' ? field(outer, 'arguments').k : [];
        if (id.length === 1 && id[0].t === 'identifier' && field(outer, 'function').t === 'primitive_type') {
          const s = x.def(x.text(id[0]), 'proto', n, id[0]);
          return x.within(s, () => body(field(n.k[0], 'arguments')));
        }
        return body(n);
      }
      default:
        if (!SKIP.has(n.t)) body(n);
    }
  };
  const body = (n) => {
    if (!n || SKIP.has(n.t)) return;
    switch (n.t) {
      case 'identifier': {
        if (n === naming) return undefined;
        const cls = cpp && clsOf(x.scope);
        if (!cls) return x.scope.get(x.text(n)) === undefined ? x.want(n, undefined, undefined, argsOf(n)) : undefined;
        // In a method, a bare name is first of all a member of the class.
        return x.scope.get(x.text(n)) === undefined ? x.want(n, { types: [cls] }, undefined, argsOf(n)) : undefined;
      }
      case 'type_identifier':
        return n === naming ? undefined : x.want(n, { tag: true, cls: cpp ? clsOf(x.scope) : null });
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
          const ps = n.t === 'lambda_expression' && field(field(n, 'declarator') || NOTHING, 'parameters');
          for (const p of (ps || NOTHING).k) {
            const d = declName(field(p, 'declarator'));
            if (d) x.scope.set(x.text(d), typeName(p) || OTHER);
          }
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
        const d = field(n, 'declarator');
        if (d) declSizes(d);
        return;
      }
      case 'qualified_identifier': {
        const s = field(n, 'scope'),
          m = field(n, 'name');
        if (m.t === 'qualified_identifier') return body(m);
        if (n === naming) return s?.t === 'namespace_identifier' ? x.want(s, { tag: true }) : body(s);
        if (s) {
          x.want(m.t === 'template_function' ? m.k[0] : m, { ns: x.text(s).replace(/<[\s\S]*$/, '') }, undefined, argsOf(m));
          if (/^[A-Z]/.test(x.text(s))) x.want(s, { tag: true });
        }
        return;
      }
      case 'field_expression': {
        const o = field(n, 'argument'),
          m = field(n, 'field');
        body(o);
        if (n.p.t !== 'call_expression' || n.p.k[0] !== n || !m) return;
        const t = valueType(o);
        if (t) x.want(m, { type: t }, undefined, argsOf(m));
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
      if (c.f === 'size' || c.t === 'parameter_list') body(c);
      else if (/declarator$/.test(c.t)) declSizes(c);
  };
  const clsOf = (s) => {
    for (; s; s = s.up) if (s.cls) return s.cls;
    return null;
  };
  top(root);
}
