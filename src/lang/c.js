// C and C++ share one grammar and one walker.
import { field, fields, child } from '../parse.js';

import { SKIP, each, found } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true }; // a type known not to be a class of the repository
const INNER = /^(detail|internal|impl)$/; // namespaces, though a class may be called that
const SMART = /^(unique_ptr|shared_ptr|weak_ptr|optional|reference_wrapper|atomic)$/; // reached through with -> or *

export function walkC(root, x) {
  const cpp = x.f.lang === 'cpp';
  const levelOf = (n) => x.world.branches.level(x.f, x.f.ix.pos(n.s)[0]);
  const nameType = (name, id) => {
    const { syms } = x.table;
    if (!(syms[x.f.types.get(name)]?.live > syms[id].live)) x.f.types.set(name, id);
  };
  /** Define a name. Of several definitions, the one in the #if branch that is compiled counts. */
  const define = (name, kind, node, nameNode, owner = null, { special = false, ahead = false } = {}) => {
    const { syms } = x.table;
    const tops = owner ? [] : [x.f.top, x.space?.top].filter(Boolean);
    const before = tops.map((top) => syms[top.get(name)]);
    const id = x.def(name, kind, node, nameNode, owner);
    const sym = syms[id];
    sym.special = special;
    sym.ahead = ahead;
    sym.live = levelOf(node);
    sym.lost = isLost(node);
    sym.nested = Boolean(clsOf(x.scope));
    if (owner) return id;
    if (kind !== 'proto') {
      if (!x.f.defs.has(name)) x.f.defs.set(name, []);
      x.f.defs.get(name).push(id);
    }
    const isType = kind === 'type' || kind === 'class';
    if (isType) nameType(name, id);
    // A function and a struct of the same name are two things; the bare name means the function.
    // Nor does `template <> struct hash<Foo>` stand for hash.
    const stays = (old) =>
      old &&
      old.kind !== 'proto' &&
      (old.live > sym.live || (isType && old.kind === 'func') || (special && !old.special) || (ahead && !old.ahead));
    tops.forEach((top, i) => stays(before[i]) && top.set(name, before[i].id));
    // Namespaces mean nothing to macros. Other names stay with the file, unless that one is not compiled.
    const first = syms[x.f.top.get(name)];
    if (
      x.space &&
      first !== sym &&
      !stays(first) &&
      (kind === 'macro' ? first.kind === 'macro' : first.live === 0 && sym.live > 0)
    )
      x.f.top.set(name, id);
    return id;
  };

  const constants = (list, owner, scoped = false) => {
    const outer = clsOf(x.scope.up);
    const type = found(owner) ? x.table.syms[owner] : null;
    // Reader::Status and Writer::Status are two
    if (type && outer && list.k.some((m) => m.t === 'enumerator')) type.key = `${outer}::${type.name}`;
    const name = type && (type.key || type.name);
    for (const m of list.k) {
      if (m.t !== 'enumerator') continue;
      const id = field(m, 'name');
      const c = x.table.def(x.f, x.text(id), 'const', m, id, owner);
      if (!scoped) x.f.top.set(x.text(id), c);
      if (!scoped && !outer) x.space?.top.set(x.text(id), c);
      if (name) x.member(name, x.text(id), c);
      if (!scoped && outer) x.member(outer, x.text(id), c);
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
      case 'type_identifier': {
        const own = x.scope.get(`<${x.text(t)}>`); // a type parameter, or a type of this function
        return own === undefined ? x.text(t) : own;
      }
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
  /** The names in auto& [key, value] */
  const bound = (d) => {
    while (d && d.t !== 'structured_binding_declarator') d = d.k.find((c) => /declarator$/.test(c.t));
    return (d || NOTHING).k.filter((c) => c.t === 'identifier');
  };
  const parameters = (list) => {
    for (const p of (list || NOTHING).k) {
      const d = declName(field(p, 'declarator'));
      if (d) x.scope.set(x.text(d), typeName(p) || OTHER);
    }
  };
  const locals = (n) => {
    for (const d of fields(n, 'declarator')) {
      const several = bound(d);
      for (const id of several) x.scope.set(x.text(id), null);
      if (several.length) continue;
      const id = declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
      const v = d.t === 'init_declarator' ? field(d, 'value') : null;
      if (id) x.scope.set(x.text(id), typeName(n) || valueType(v));
    }
  };

  /** TEST_F(Fixture, Name) { }: the two names, unless a file really has a function called that. */
  const gtest = (fd, id) => {
    const list = field(fd, 'parameters')?.k || [];
    return cpp && /^(TYPED_)?TEST(_F|_P)?$/.test(x.text(id)) && list.length === 2 && list.every((p) => p.k.length === 1)
      ? [id, ...list]
      : null;
  };
  const testBody = (n, word, fixture, test) => {
    const macro = x.text(word);
    if (x.world.defined.names.has(macro)) x.want(word);
    const sym = define(`${x.text(fixture)}.${x.text(test)}`, 'func', n, fixture);
    // Some repositories have a TEST of their own, whose first name is the class.
    const own = x.f.top.get(x.text(fixture));
    const isClass = macro !== 'TEST' || (own !== undefined && /^(class|type)$/.test(x.table.syms[own].kind)); // the body is a method of a class made from the fixture
    x.within(sym, () =>
      x.scoped(() => {
        if (isClass) {
          x.want(fixture, { tag: true });
          x.scope.cls = x.text(fixture);
        }
        body(field(n, 'body'));
      }),
    );
  };

  let naming = null; // the name being defined is not a use of it
  const func = (n, owner) => {
    const fd = isFunc(field(n, 'declarator')),
      id = fd && declName(fd);
    if (!id) return each(n, body);
    const test = gtest(fd, id);
    if (test) return testBody(n, ...test);
    let name = x.text(id),
      own = owner,
      at = id;
    if (id.t === 'qualified_identifier') {
      let q = id;
      const scope = [];
      while (q.t === 'qualified_identifier') {
        const s = field(q, 'scope');
        if (s) scope.push(x.text(s).replace(/<[\s\S]*$/, '')); // void List<T>::push(T t)
        q = field(q, 'name');
      }
      own = (cpp && scope.pop()) || owner; // C has no A::b; an unknown word before the type looks like one
      name = x.text(q);
      at = q;
    }

    const ext = n.p.t === 'template_declaration' ? n.p : n;
    const sym = define(name, own ? 'method' : 'func', ext, at, own, { special: at.p?.t === 'template_function' });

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
          if (c.f !== 'body' && c.t !== 'field_initializer_list') {
            if (c.t !== 'storage_class_specifier') body(c);
          }
        parameters(field(fd, 'parameters'));
        const b = field(n, 'body');
        if (b) body(b);
        for (const c of n.k) if (c.t === 'field_initializer_list') body(c);
      }),
    );
  };
  /** friend void swap(Buffer& a, Buffer& b) { }: found by what it is given, not by its name alone. */
  const befriend = (n, id) => {
    const at = declName(isFunc(field(n, 'declarator')));
    if (at?.t !== 'identifier') return each(n, body);
    const sym = x.table.def(x.f, x.text(at), 'func', n, at, id);
    x.table.syms[sym].space = x.space?.path || '';
    x.f.friends.push({ id: sym, name: x.text(at), cls: id, s: n.p.p.s, e: n.p.p.e });
    naming = at;
    return x.within(sym, () =>
      x.scoped(() => {
        for (const c of n.k) if (c.f !== 'body' && c.t !== 'storage_class_specifier') body(c);
        parameters(field(isFunc(field(n, 'declarator')), 'parameters'));
        body(field(n, 'body'));
      }),
    );
  };
  /** A method that a class declares. Its body, if it has one, is somewhere else. */
  const announce = (m, d, id, owner) => {
    const s = x.def(x.text(id), /=\s*0\s*;?\s*$/.test(x.text(m)) ? 'method' : 'proto', m, id, owner);
    noteArity(s, owner, x.text(id), isFunc(d));
    x.f.returns.set(`${owner}.${x.text(id)}`, typeName(m));
  };
  const nestedType = (t, extent, owner) => {
    const inner = typeBody(t, extent);
    if (found(inner)) x.member(owner, x.table.syms[inner].name, inner);
  };
  const typeBody = (n, extent, alias) => {
    let nm = field(n, 'name') || alias;
    const b = field(n, 'body');
    let outer = null; // struct Store::Writer { }, which the class Store only announced
    while (nm?.t === 'qualified_identifier' && field(nm, 'name')) {
      const s = field(nm, 'scope');
      if (s) outer = x.text(s);
      nm = field(nm, 'name');
    }
    if (!b && nm && extent.t === 'template_declaration' && !x.scope.cls) {
      // Its only body may be that of special cases: template <class T> struct hash;
      define(x.text(nm), n.t === 'class_specifier' ? 'class' : 'type', extent, nm, null, { ahead: true });
      return -1;
    }
    if (b && !nm && n.t === 'enum_specifier') constants(b, -1);
    if (!b || !nm) return -1;
    const name = x.text(nm.t === 'template_type' ? nm.k[0] : nm);
    const isSpecial = nm.t === 'template_type'; // template <> struct hash<Foo>
    const id = define(name, n.t === 'class_specifier' ? 'class' : 'type', extent, nm, null, { special: isSpecial });
    if (isSpecial) x.within(id, () => typeArguments(nm));
    if (outer) {
      x.member(outer, name, id);
      x.table.syms[id].recv = outer;
    }
    if (alias) {
      x.f.top.set(x.text(alias), id);
      nameType(x.text(alias), id);
    }
    const base = child(n, 'base_class_clause');
    if (base && !(isSpecial && x.f.bases.has(name)))
      x.f.bases.set(
        name,
        base.k.filter((c) => /identifier|template_type/.test(c.t)).map((c) => x.text(c).replace(/<[\s\S]*$/, '')),
      );
    x.within(id, () =>
      x.scoped(() => {
        x.scope.cls = name;
        if (base) each(base, body);
        constants(b, id, /^enum\s+(class|struct)\b/.test(x.text(n)));
        for (const m of b.k) {
          if (m.t === 'enumerator') continue;
          const friend = m.t === 'friend_declaration' && child(m, 'function_definition');
          if (friend) befriend(friend, id);
          else if (m.t === 'function_definition') func(m, name);
          else if (/^(alias_declaration|type_definition)$/.test(m.t)) top(m, name);
          else if (m.t === 'template_declaration') {
            const inner = m.k.find((c) =>
              /^(function_definition|alias_declaration|(field_)?declaration|(class|struct|union)_specifier)$/.test(c.t),
            );
            x.scoped(() => {
              typeParams(m);
              each(field(m, 'parameters') || NOTHING, body);
              if (inner?.t === 'function_definition') func(inner, name);
              else if (inner?.t === 'alias_declaration') top(inner, name);
              else if (/declaration$/.test(inner?.t)) {
                for (const d of fields(inner, 'declarator')) if (isFunc(d) && declName(d)) announce(inner, d, declName(d), name);
              } else if (inner) nestedType(inner, m, name);
            });
          } else if (m.t === 'field_declaration') {
            const ty = typeName(m);
            // static const int kMax = 3; is a constant that every object shares, not a field of each.
            const isShared = cpp && /^(?=[^=;({]*\bstatic\b)[^=;({]*\bconst(expr)?\b/.test(x.text(m));
            for (const d of fields(m, 'declarator')) {
              const i = declName(d);
              if (!i) continue;
              // In C these are fields that point to functions.
              const fd = isFunc(d);
              if (cpp && fd && !isPointer(fd)) announce(m, d, i, name);
              else {
                x.f.fieldTypes.set(`${name}.${x.text(i)}`, ty || OTHER);
                if (isShared && !fd && i.t === 'field_identifier')
                  x.member(name, x.text(i), x.table.def(x.f, x.text(i), 'const', m, i, id));
              }
            }
            const t = field(m, 'type');
            if (t) {
              if (/_specifier$/.test(t.t) && field(t, 'body')) nestedType(t, t, name);
              else body(t);
            }
            for (const d of fields(m, 'declarator')) body(d);
            for (const v of fields(m, 'default_value')) body(v);
          } else body(m);
        }
      }),
    );
    return id;
  };
  const macro = (n) => {
    // Read from the text: in a macro of many lines the parser may take another word for the name.
    const [head, word] = /^\s*#\s*define\s+(\w+)/.exec(x.f.src.slice(n.s, n.s + 300)) || [];
    if (!word) return;
    const id = { s: n.s + head.length - word.length, e: n.s + head.length };
    if (/^(const|inline|static|extern|volatile|register|restrict|signed|void|int|bool|true|false)$/.test(x.text(id))) return; // for old compilers
    const v = field(n, 'value');
    const first = x.f.src.slice(n.p.s, n.p.s + 200);
    const guard =
      !v && n.p.e - n.p.s > x.f.src.length / 2 && /^\s*#\s*(?:ifndef\s+|if\s+!\s*defined\s*\(?\s*)(\w+)/.exec(first)?.[1];
    if (v || n.t === 'preproc_function_def' || guard !== x.text(id)) define(x.text(id), 'macro', n, id);
  };
  const typeParams = (n) => {
    for (const list of (field(n, 'parameters') || NOTHING).k)
      if (list.t === 'template_template_parameter_declaration')
        for (const p of list.k) if (p.t.includes('type_parameter')) x.scope.set(`<${x.text(p.k.at(-1))}>`, OTHER);
    for (const p of (field(n, 'parameters') || NOTHING).k) {
      const isType = p.t.includes('type_parameter');
      const id = isType ? p.k.find((c) => c.t === 'type_identifier' && c.f !== 'default_type') : declName(field(p, 'declarator'));
      if (id) x.scope.set(isType ? `<${x.text(id)}>` : x.text(id), OTHER);
    }
    // Conditions were hidden from the parser. Here it is known what their names mean.
    const { s, e } = field(n, 'parameters') || n;
    for (const h of x.f.hidden || []) {
      if (h.s < s || h.s >= e || x.scope.get(`<${h.name}>`) !== undefined || x.scope.get(h.name) !== undefined) continue;
      x.want({ s: h.s, e: h.s + h.name.length }, h.ns ? { ns: h.ns } : { tag: true, within: classes() }, h.name);
    }
  };
  /** Another name for a type. In a class it is a member: several may have an `iterator`. */
  const alias = (name, kind, n, id, owner, type) => {
    const s = define(name, kind, n, id, owner);
    if (owner) x.table.syms[s].key = `${owner}::${name}`;
    if (cpp && type) x.f.sameAs.set(owner ? `${owner}::${name}` : name, type);
    return s;
  };
  let oldStyle = false; // reading the parameters of int f(a, b) int a; char *b; { }
  const top = (n, owner = null) => {
    if (oldStyle && n.t === 'declaration') return each(n, (c) => c.f === 'type' && body(c));
    oldStyle = false;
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
      case 'using_declaration': {
        const q = n.k.find((c) => c.t === 'qualified_identifier');
        if (q && x.text(field(q, 'scope')) === 'std')
          x.f.library.add(x.text(field(q, 'name'))); // using std::swap
        else if (q) {
          x.f.used.set(x.text(field(q, 'name')), x.text(field(q, 'scope')));
          body(q);
        }
        return;
      }
      case 'namespace_alias_definition': {
        const [i, to] = n.k; // namespace fs = std::filesystem;
        if (i && to) x.f.spaceAlias.set(x.text(i), x.text(to));
        return;
      }
      case 'namespace_definition': {
        const i = field(n, 'name');
        const names = i ? x.text(i).split('::') : [];
        for (const s of names) x.world.namespaces.add(s);
        return x.inSpace(names.at(-1) || '', () => each(n, (c) => top(c)));
      }
      case 'template_declaration':
        return x.scoped(() => {
          typeParams(n);
          each(n, (c) => top(c));
        });
      case 'linkage_specification':
      case 'declaration_list':
      case 'preproc_ifdef':
      case 'preproc_if':
      case 'preproc_else':
      case 'preproc_elif':
      case 'translation_unit':
      case 'ERROR':
        return each(n, (c) => top(c));
      case 'type_definition': {
        const t = field(n, 'type'),
          names = fields(n, 'declarator');
        if (t && /_specifier$/.test(t.t) && field(t, 'body')) {
          const a = names.find((d) => d.t === 'type_identifier');
          const s = typeBody(t, n, a);
          if (owner && found(s) && a) x.member(owner, x.text(a), s);
          return;
        }
        // `typedef struct x x;` only announces a type whose body is elsewhere.
        const ahead = t && /_specifier$/.test(t.t) && names.length === 1 && x.text(field(t, 'name')) === x.text(names[0]);
        for (const d of names) {
          const i = declName(d);
          if (i) {
            const s = ahead
              ? define(x.text(i), 'proto', n, i)
              : alias(x.text(i), 'type', n, i, owner, isFunc(d) ? null : typeOf(t));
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
        const s = alias(x.text(i), 'type', n, i, owner, typeOf(field(n, 'type')));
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
            const name = x.text(i.t === 'qualified_identifier' ? i.k[i.k.length - 1] : i);
            const s = x.def(name, 'proto', n, i);
            const { syms } = x.table;
            syms[s].live = levelOf(n);
            for (const all of [x.f.top, x.space?.top]) {
              const first = syms[all?.get(name)];
              if (first?.kind === 'proto' && first.live < syms[s].live) all.set(name, s);
            }
            if (cpp && i.t === 'identifier') noteArity(s, null, name, fd);
            x.within(s, () => body(field(fd, 'parameters')));
            continue;
          }
          if (ext || isNamedByMacro(x.text(i))) continue;
          if (isLost(n) && !isStatic(n)) {
            if (d.t === 'init_declarator') body(field(d, 'value'));
            continue;
          }

          const v = d.t === 'init_declarator' && field(d, 'value');
          oldStyle = !cpp && v?.t === 'argument_list' && !x.text(n).endsWith(';');
          const s = define(x.text(i), oldStyle ? 'func' : 'var', n, i);
          if (isStatic(n)) x.f.priv.add(x.text(i));
          if (oldStyle) continue;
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
  let path = ''; // of a::b::c, what was read already
  let isRooted = false; // the next name counts from the top
  const body = (n) => {
    if (!n || SKIP.has(n.t)) return;
    switch (n.t) {
      case 'identifier': {
        if (n === naming) return undefined;
        if (x.scope.get(x.text(n)) !== undefined) return undefined;
        const cls = cpp && clsOf(x.scope);
        const args = argsOf(n);
        x.want(n, cls ? { types: [cls] } : undefined, undefined, args); // in a method first of all a member of the class
        if (args)
          x.f.wants.at(-1).given = field(n.p, 'arguments')
            .k.filter((c) => c.t !== 'comment')
            .map(valueType);
        return undefined;
      }
      case 'type_identifier':
        return n === naming || x.scope.get(`<${x.text(n)}>`) !== undefined
          ? undefined
          : x.want(n, { tag: true, within: classes() });
      case 'namespace_identifier':
        return;
      case 'type_definition': // of a function
        body(field(n, 'type'));
        for (const d of fields(n, 'declarator'))
          if (declName(d)) x.scope.set(`<${x.text(declName(d))}>`, (!isFunc(d) && typeOf(field(n, 'type'))) || OTHER);
        return undefined;
      case 'alias_declaration':
        body(field(n, 'type'));
        return x.scope.set(`<${x.text(field(n, 'name'))}>`, typeOf(field(n, 'type')) || OTHER);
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
      case 'catch_clause':
        return x.scoped(() => {
          if (n.t === 'for_range_loop') locals(n);
          if (n.t === 'catch_clause') parameters(field(n, 'parameters'));
          if (n.t === 'lambda_expression') {
            for (const c of (field(n, 'captures') || NOTHING).k)
              // [count = 0]
              if (c.t === 'lambda_capture_initializer') x.scope.set(x.text(field(c, 'left')), valueType(field(c, 'right')));
            parameters(field(field(n, 'declarator') || NOTHING, 'parameters'));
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
        return body(field(n, 'default_value'));
      }
      case 'qualified_identifier': {
        const s = field(n, 'scope'),
          m = field(n, 'name');
        if (m.t === 'qualified_identifier') {
          if (x.text(s) === 'std') return typeArguments(m); // std::char_traits<Foo>::int_type
          if (!s && n !== naming) {
            isRooted = true; // ::a::b
            return body(m);
          }
          if (n === naming) {
            if (s?.t === 'template_type') body(s);
            naming = m; // void a::B::c() { }
            return body(m);
          }
          const before = path;
          if (s?.t === 'template_type' || (s && x.scope.get(`<${x.text(s)}>`) !== undefined)) body(s);
          else if (s) {
            if (!INNER.test(x.text(s))) x.want(s, before ? { ns: before, isScope: true } : tagOf());
            path = `${before && `${before}::`}${x.text(s)}`;
          }
          body(m);
          path = before;
          return undefined;
        }
        const around = path && `${path}::`;
        path = '';
        if (n === naming) return s?.t === 'namespace_identifier' ? x.want(s, { tag: true }) : body(s);
        const local = s && x.scope.get(`<${x.text(s)}>`); // a type parameter, or a type of this function
        typeArguments(m);
        if (local !== undefined && s) return x.want(plain(m), { type: local }, undefined, argsOf(m));
        if (s) {
          x.want(plain(m), { ns: around + x.text(s).replace(/<[\s\S]*$/, '') }, undefined, argsOf(m));
          if (x.text(s) === 'std') return undefined;
          if (s.t === 'template_type') body(s);
          else if (!INNER.test(x.text(s))) x.want(s, around ? { ns: around.slice(0, -2), isScope: true } : tagOf());
        }
        return;
      }
      case 'field_expression': {
        const o = field(n, 'argument'),
          m = field(n, 'field');
        body(o);
        if (n.p.t !== 'call_expression' || n.p.k[0] !== n || !m) return;
        const t = valueType(o);
        typeArguments(m);
        if (t) x.want(plain(m), { type: t }, undefined, argsOf(m));
        return;
      }
      case 'field_initializer': {
        // : Base(1), field(2)
        const cls = clsOf(x.scope);
        if (cls && n.k[0]) x.want(plain(n.k[0]), { baseOf: cls });
        return each(n, body);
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
        if (i && field(n, 'body')) return x.scope.set(`<${x.text(i)}>`, OTHER); // known in this function only
        if (i) x.want(i.t === 'template_type' ? i.k[0] : i, { tag: true });
        return;
      }
      default:
        each(n, body);
    }
  };
  const tagOf = () => {
    const wasRooted = isRooted;
    isRooted = false;
    return wasRooted ? { tag: true, top: true } : { tag: true, within: classes() };
  };
  /** make<Foo> without what is in the angle brackets. */
  const plain = (n) => (/^template_/.test(n.t) ? n.k[0] : n);
  const typeArguments = (n) => each(n, (c) => (c.t === 'template_argument_list' ? body(c) : typeArguments(c)));
  const declSizes = (d) => {
    for (const c of d.k)
      if (c.f === 'size' || c.t === 'parameter_list') body(c);
      else if (/declarator$/.test(c.t)) declSizes(c);
  };
  /** The classes around, from the inside out. */
  const classes = () => {
    const list = [];
    for (let s = cpp ? x.scope : null; s; s = s.up) if (s.cls) list.push(s.cls);
    return list;
  };
  const clsOf = (s) => {
    for (; s; s = s.up) if (s.cls) return s.cls;
    return null;
  };
  top(root);
}
