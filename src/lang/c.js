// C and C++ share one grammar and one walker.
import { field, fields, child } from '../parse.js';

import { SKIP, each, found } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true }; // a type known not to be a class of the repository
const INNER = /^(detail|internal|impl)$/; // namespaces, though a class may be called that
const SMART =
  /^(unique_ptr|shared_ptr|weak_ptr|optional|reference_wrapper|atomic)$/; /** What the code of one file says, one kind of thing at a time. `x` keeps what it finds. */
class CWalk {
  constructor(x) {
    this.x = x;

    this.cpp = this.x.f.lang === 'cpp';
    this.NAMES = /^(identifier|field_identifier|type_identifier|qualified_identifier|destructor_name|operator_name)$/;
    this.wrappers = new Set();

    this.naming = null;
    this.oldStyle = false;
    this.path = ''; // of a::b::c, what was read already
    this.isRooted = false;
  }
  run(root) {
    this.top(root);
  }

  levelOf(n) {
    return this.x.world.branches.level(this.x.f, this.x.f.ix.pos(n.s)[0]);
  }

  nameType(name, id) {
    const { syms } = this.x.table;
    if (!(syms[this.x.f.types.get(name)]?.live > syms[id].live)) this.x.f.types.set(name, id);
  }

  /** Define a name. Of several definitions, the one in the #if branch that is compiled counts. */
  define(name, kind, node, nameNode, owner = null, { special = false, ahead = false } = {}) {
    const { syms } = this.x.table;
    const tops = owner ? [] : [this.x.f.top, this.x.space?.top].filter(Boolean);
    const before = tops.map((top) => syms[top.get(name)]);
    const id = this.x.def(name, kind, node, nameNode, owner);
    const sym = syms[id];
    sym.special = special;
    sym.ahead = ahead;
    sym.live = this.levelOf(node);
    sym.lost = this.isLost(node);
    sym.nested = Boolean(this.clsOf(this.x.scope));
    if (owner) return id;
    if (kind !== 'proto') {
      if (!this.x.f.defs.has(name)) this.x.f.defs.set(name, []);
      this.x.f.defs.get(name).push(id);
    }
    const isType = kind === 'type' || kind === 'class';
    if (isType) this.nameType(name, id);
    // A function and a struct of the same name are two things; the bare name means the function.
    // Nor does `template <> struct hash<Foo>` stand for hash.
    const stays = (old) =>
      old &&
      old.kind !== 'proto' &&
      (old.live > sym.live || (isType && old.kind === 'func') || (special && !old.special) || (ahead && !old.ahead));
    tops.forEach((top, i) => stays(before[i]) && top.set(name, before[i].id));
    // Namespaces mean nothing to macros. Other names stay with the file, unless that one is not compiled.
    const first = syms[this.x.f.top.get(name)];
    if (
      this.x.space &&
      first !== sym &&
      !stays(first) &&
      (kind === 'macro' ? first.kind === 'macro' : first.live === 0 && sym.live > 0)
    )
      this.x.f.top.set(name, id);
    return id;
  }

  constants(list, owner, scoped = false) {
    const outer = this.clsOf(this.x.scope.up);
    const type = found(owner) ? this.x.table.syms[owner] : null;
    // Reader::Status and Writer::Status are two
    if (type && outer && list.k.some((m) => m.t === 'enumerator')) type.key = `${outer}::${type.name}`;
    const name = type && (type.key || type.name);
    for (const m of list.k) {
      if (m.t !== 'enumerator') continue;
      const id = field(m, 'name');
      const c = this.x.table.def(this.x.f, this.x.text(id), 'const', m, id, owner);
      if (!scoped) this.x.f.top.set(this.x.text(id), c);
      if (!scoped && !outer) this.x.space?.top.set(this.x.text(id), c);
      if (name) this.x.member(name, this.x.text(id), c);
      if (!scoped && outer) this.x.member(outer, this.x.text(id), c);
      if (field(m, 'value')) this.body(field(m, 'value'));
    }
  }

  /** The body of a function that did not parse: what looks like a global there is a local. */
  isLost(n) {
    for (let q = n.p; q; q = q.p) if (q.t === 'ERROR') return true;
    return false;
  }

  isNamedByMacro(name) {
    return /^[A-Z_\d]+$/.test(name) && this.x.world.defined.names.has(name);
  }

  declName(n) {
    while (n && !this.NAMES.test(n.t)) n = field(n, 'declarator') || n.k.find((c) => /declarator$|identifier$/.test(c.t)) || null;
    return (n && this.wrapped(n)) || n;
  }

  /**
   * The name inside `int PRIV(name)(int a)`, `typedef int GIT_CALLBACK(name)(void)` or
   * `extern int (name)(void)`, which the grammar takes for a function that returns a function.
   */
  wrapped(n) {
    const p = n.p;
    if (p?.t !== 'function_declarator' || (p.p.t !== 'function_declarator' && !this.isNamedByMacro(this.x.text(n)))) return null;
    const list = field(p, 'parameters')?.k || [];
    if (list.length !== 1 || list[0].k.length !== 1 || list[0].k[0].t !== 'type_identifier') return null;
    if (this.isNamedByMacro(this.x.text(n)) && !this.wrappers.has(n.s)) {
      this.wrappers.add(n.s);
      this.x.want(n);
    }
    return list[0].k[0];
  }
  // where macros such as PRIV were noted already
  isFunc(n) {
    while (n) {
      if (n.t === 'function_declarator') {
        const inner = field(n, 'declarator');
        return n.p.t !== 'function_declarator' && inner && this.NAMES.test(inner.t) && this.wrapped(inner) ? null : n;
      }
      n = field(n, 'declarator') || (/declarator$/.test(n.t) ? n.k.find((c) => /declarator$/.test(c.t)) : null);
    }
    return null;
  }

  /** `int (*f)(void)` is a variable, `int (f)(void)` a function that no macro may replace. */
  isPointer(fd) {
    const d = field(fd, 'declarator');
    return d?.t === 'parenthesized_declarator' && d.k[0]?.t !== 'identifier';
  }

  isStatic(n) {
    return n.k.some((c) => c.t === 'storage_class_specifier' && this.x.text(c) === 'static');
  }

  // ---- types, in the form of World.typeOf (C++ only: C has no methods to find) ----
  typeOf(t) {
    if (!t) return null;
    switch (t.t) {
      case 'type_identifier': {
        const own = this.x.scope.get(`<${this.x.text(t)}>`); // a type parameter, or a type of this function
        return own === undefined ? this.x.text(t) : own;
      }
      case 'struct_specifier':
      case 'union_specifier':
      case 'class_specifier':
        return this.x.text(field(t, 'name')) || null;
      case 'type_descriptor':
        return this.typeOf(field(t, 'type'));
      case 'template_type': {
        const first = field(t, 'arguments')?.k[0];
        return SMART.test(this.x.text(field(t, 'name'))) ? this.typeOf(first) : this.x.text(field(t, 'name'));
      }
      case 'qualified_identifier': {
        const inner = field(t, 'name');
        const scope = this.x.text(field(t, 'scope'));
        if (inner?.t === 'template_type' && SMART.test(this.x.text(field(inner, 'name')))) return this.typeOf(inner);
        return scope === 'std' ? OTHER : `${scope}::${this.x.text(inner).replace(/<[\s\S]*$/, '')}`;
      }
      case 'primitive_type':
      case 'sized_type_specifier':
        return OTHER;
      default:
        return null; // auto
    }
  }

  typeName(n) {
    return this.typeOf(field(n, 'type'));
  }

  valueType(v) {
    if (!v || !this.cpp) return null;
    switch (v.t) {
      case 'this':
        return this.clsOf(this.x.scope);
      case 'identifier': {
        const t = this.x.typeOf(this.x.text(v));
        if (t !== undefined) return t;
        const cls = this.clsOf(this.x.scope);
        return cls ? { in: cls, field: this.x.text(v) } : { var: this.x.text(v) };
      }
      case 'field_expression': {
        const t = this.valueType(field(v, 'argument'));
        return t && { in: t, field: this.x.text(field(v, 'field')) };
      }
      case 'pointer_expression':
      case 'parenthesized_expression':
        return this.valueType(v.k.at(-1));
      case 'new_expression':
      case 'cast_expression':
      case 'compound_literal_expression':
        return this.typeOf(field(v, 'type'));
      case 'call_expression': {
        const fn = field(v, 'function');
        const cls = this.clsOf(this.x.scope);
        const name = this.x.text(fn);
        if (fn.t === 'identifier') return cls ? { call: { in: cls, field: name }, or: { call: name } } : { call: name };
        if (fn.t === 'template_function')
          return /_cast$|^make_(unique|shared)$/.test(this.x.text(field(fn, 'name')))
            ? this.typeOf(field(fn, 'arguments')?.k[0])
            : null;
        if (fn.t === 'qualified_identifier') {
          const f = field(fn, 'name');
          if (f?.t === 'template_function' && /^make_(unique|shared)$/.test(this.x.text(field(f, 'name'))))
            return this.typeOf(field(f, 'arguments')?.k[0]);
          return { call: { in: this.x.text(field(fn, 'scope')), field: this.x.text(f) }, or: { call: name } };
        }
        if (fn.t !== 'field_expression') return null;
        const t = this.valueType(field(fn, 'argument'));
        return t && { call: { in: t, field: this.x.text(field(fn, 'field')) } };
      }
      case 'string_literal':
      case 'number_literal':
      case 'lambda_expression':
        return OTHER;
      default:
        return null;
    }
  }

  /** How many arguments a call gives, when this node is what is called. */
  argsOf(n) {
    let top = n;
    while (/^(qualified_identifier|template_function|field_expression)$/.test(top.p?.t) && top.p.k.at(-1) === top) top = top.p;
    return this.cpp && top.p?.t === 'call_expression' && top.p.k[0] === top ? field(top.p, 'arguments')?.k.length : undefined;
  }

  noteArity(id, owner, name, fd) {
    const list = (field(fd, 'parameters')?.k || []).filter((p) => /parameter/.test(p.t) && this.x.text(p) !== 'void');
    const open = /\.\.\./.test(this.x.text(field(fd, 'parameters')));
    this.x.overload(owner, name, id, list.filter((p) => p.t === 'parameter_declaration').length, open ? Infinity : list.length);
  }

  /** The names in auto& [key, value] */
  bound(d) {
    while (d && d.t !== 'structured_binding_declarator') d = d.k.find((c) => /declarator$/.test(c.t));
    return (d || NOTHING).k.filter((c) => c.t === 'identifier');
  }

  parameters(list) {
    for (const p of (list || NOTHING).k) {
      const d = this.declName(field(p, 'declarator'));
      if (d) this.x.scope.set(this.x.text(d), this.typeName(p) || OTHER);
    }
  }

  locals(n) {
    for (const d of fields(n, 'declarator')) {
      const several = this.bound(d);
      for (const id of several) this.x.scope.set(this.x.text(id), null);
      if (several.length) continue;
      const id = this.declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
      const v = d.t === 'init_declarator' ? field(d, 'value') : null;
      if (id) this.x.scope.set(this.x.text(id), this.typeName(n) || this.valueType(v));
    }
  }

  /** TEST_F(Fixture, Name) { }: the two names, unless a file really has a function called that. */
  gtest(fd, id) {
    const list = field(fd, 'parameters')?.k || [];
    return this.cpp && /^(TYPED_)?TEST(_F|_P)?$/.test(this.x.text(id)) && list.length === 2 && list.every((p) => p.k.length === 1)
      ? [id, ...list]
      : null;
  }

  testBody(n, word, fixture, test) {
    const macro = this.x.text(word);
    if (this.x.world.defined.names.has(macro)) this.x.want(word);
    const sym = this.define(`${this.x.text(fixture)}.${this.x.text(test)}`, 'func', n, fixture);
    // Some repositories have a TEST of their own, whose first name is the class.
    const own = this.x.f.top.get(this.x.text(fixture));
    const isClass = macro !== 'TEST' || (own !== undefined && /^(class|type)$/.test(this.x.table.syms[own].kind)); // the body is a method of a class made from the fixture
    this.x.within(sym, () =>
      this.x.scoped(() => {
        if (isClass) {
          this.x.want(fixture, { tag: true });
          this.x.scope.cls = this.x.text(fixture);
        }
        this.body(field(n, 'body'));
      }),
    );
  }
  // the name being defined is not a use of it
  func(n, owner) {
    const fd = this.isFunc(field(n, 'declarator')),
      id = fd && this.declName(fd);
    if (!id) return each(n, (c) => this.body(c));
    const test = this.gtest(fd, id);
    if (test) return this.testBody(n, ...test);
    let name = this.x.text(id),
      own = owner,
      at = id;
    if (id.t === 'qualified_identifier') {
      let q = id;
      const scope = [];
      while (q.t === 'qualified_identifier') {
        const s = field(q, 'scope');
        if (s) scope.push(this.x.text(s).replace(/<[\s\S]*$/, '')); // void List<T>::push(T t)
        q = field(q, 'name');
      }
      own = (this.cpp && scope.pop()) || owner; // C has no A::b; an unknown word before the type looks like one
      name = this.x.text(q);
      at = q;
    }

    const ext = n.p.t === 'template_declaration' ? n.p : n;
    const sym = this.define(name, own ? 'method' : 'func', ext, at, own, { special: at.p?.t === 'template_function' });

    if (this.cpp) {
      this.noteArity(sym, own, name, fd);
      this.x.f.returns.set(`${own || ''}.${name}`, this.typeName(n));
    }
    this.naming = id;
    if (this.isStatic(n) && !own) this.x.f.priv.add(name);
    this.x.within(sym, () =>
      this.x.scoped(() => {
        this.x.scope.cls = own;
        for (const c of n.k)
          if (c.f !== 'body' && c.t !== 'field_initializer_list') {
            if (c.t !== 'storage_class_specifier') this.body(c);
          }
        this.parameters(field(fd, 'parameters'));
        const b = field(n, 'body');
        if (b) this.body(b);
        for (const c of n.k) if (c.t === 'field_initializer_list') this.body(c);
      }),
    );
  }

  /** friend void swap(Buffer& a, Buffer& b) { }: found by what it is given, not by its name alone. */
  befriend(n, id) {
    const at = this.declName(this.isFunc(field(n, 'declarator')));
    if (at?.t !== 'identifier') return each(n, (c) => this.body(c));
    const sym = this.x.table.def(this.x.f, this.x.text(at), 'func', n, at, id);
    this.x.table.syms[sym].space = this.x.space?.path || '';
    this.x.f.friends.push({ id: sym, name: this.x.text(at), cls: id, s: n.p.p.s, e: n.p.p.e });
    this.naming = at;
    return this.x.within(sym, () =>
      this.x.scoped(() => {
        for (const c of n.k) if (c.f !== 'body' && c.t !== 'storage_class_specifier') this.body(c);
        this.parameters(field(this.isFunc(field(n, 'declarator')), 'parameters'));
        this.body(field(n, 'body'));
      }),
    );
  }

  /** A method that a class declares. Its body, if it has one, is somewhere else. */
  announce(m, d, id, owner) {
    const s = this.x.def(this.x.text(id), /=\s*0\s*;?\s*$/.test(this.x.text(m)) ? 'method' : 'proto', m, id, owner);
    this.noteArity(s, owner, this.x.text(id), this.isFunc(d));
    this.x.f.returns.set(`${owner}.${this.x.text(id)}`, this.typeName(m));
  }

  nestedType(t, extent, owner) {
    const inner = this.typeBody(t, extent);
    if (found(inner)) this.x.member(owner, this.x.table.syms[inner].name, inner);
  }

  typeBody(n, extent, alias) {
    let nm = field(n, 'name') || alias;
    const b = field(n, 'body');
    let outer = null; // struct Store::Writer { }, which the class Store only announced
    while (nm?.t === 'qualified_identifier' && field(nm, 'name')) {
      const s = field(nm, 'scope');
      if (s) outer = this.x.text(s);
      nm = field(nm, 'name');
    }
    if (!b && nm && extent.t === 'template_declaration' && !this.x.scope.cls) {
      // Its only body may be that of special cases: template <class T> struct hash;
      this.define(this.x.text(nm), n.t === 'class_specifier' ? 'class' : 'type', extent, nm, null, { ahead: true });
      return -1;
    }
    if (b && !nm && n.t === 'enum_specifier') this.constants(b, -1);
    if (!b || !nm) return -1;
    const name = this.x.text(nm.t === 'template_type' ? nm.k[0] : nm);
    const isSpecial = nm.t === 'template_type'; // template <> struct hash<Foo>
    const id = this.define(name, n.t === 'class_specifier' ? 'class' : 'type', extent, nm, null, { special: isSpecial });
    if (isSpecial) this.x.within(id, () => this.typeArguments(nm));
    if (outer) {
      this.x.member(outer, name, id);
      this.x.table.syms[id].recv = outer;
    }
    if (alias) {
      this.x.f.top.set(this.x.text(alias), id);
      this.nameType(this.x.text(alias), id);
    }
    const base = child(n, 'base_class_clause');
    if (base && !(isSpecial && this.x.f.bases.has(name)))
      this.x.f.bases.set(
        name,
        base.k.filter((c) => /identifier|template_type/.test(c.t)).map((c) => this.x.text(c).replace(/<[\s\S]*$/, '')),
      );
    this.x.within(id, () =>
      this.x.scoped(() => {
        this.x.scope.cls = name;
        if (base) each(base, (c) => this.body(c));
        this.constants(b, id, /^enum\s+(class|struct)\b/.test(this.x.text(n)));
        for (const m of b.k) {
          if (m.t === 'enumerator') continue;
          const friend = m.t === 'friend_declaration' && child(m, 'function_definition');
          if (friend) this.befriend(friend, id);
          else if (m.t === 'function_definition') this.func(m, name);
          else if (/^(alias_declaration|type_definition)$/.test(m.t)) this.top(m, name);
          else if (m.t === 'template_declaration') {
            const inner = m.k.find((c) =>
              /^(function_definition|alias_declaration|(field_)?declaration|(class|struct|union)_specifier)$/.test(c.t),
            );
            this.x.scoped(() => {
              this.typeParams(m);
              each(field(m, 'parameters') || NOTHING, (c) => this.body(c));
              if (inner?.t === 'function_definition') this.func(inner, name);
              else if (inner?.t === 'alias_declaration') this.top(inner, name);
              else if (/declaration$/.test(inner?.t)) {
                for (const d of fields(inner, 'declarator'))
                  if (this.isFunc(d) && this.declName(d)) this.announce(inner, d, this.declName(d), name);
              } else if (inner) this.nestedType(inner, m, name);
            });
          } else if (m.t === 'field_declaration') {
            const ty = this.typeName(m);
            // static const int kMax = 3; is a constant that every object shares, not a field of each.
            const isShared = this.cpp && /^(?=[^=;({]*\bstatic\b)[^=;({]*\bconst(expr)?\b/.test(this.x.text(m));
            for (const d of fields(m, 'declarator')) {
              const i = this.declName(d);
              if (!i) continue;
              // In C these are fields that point to functions.
              const fd = this.isFunc(d);
              if (this.cpp && fd && !this.isPointer(fd)) this.announce(m, d, i, name);
              else {
                this.x.f.fieldTypes.set(`${name}.${this.x.text(i)}`, ty || OTHER);
                if (isShared && !fd && i.t === 'field_identifier')
                  this.x.member(name, this.x.text(i), this.x.table.def(this.x.f, this.x.text(i), 'const', m, i, id));
              }
            }
            const t = field(m, 'type');
            if (t) {
              if (/_specifier$/.test(t.t) && field(t, 'body')) this.nestedType(t, t, name);
              else this.body(t);
            }
            for (const d of fields(m, 'declarator')) this.body(d);
            for (const v of fields(m, 'default_value')) this.body(v);
          } else this.body(m);
        }
      }),
    );
    return id;
  }

  macro(n) {
    // Read from the text: in a macro of many lines the parser may take another word for the name.
    const [head, word] = /^\s*#\s*define\s+(\w+)/.exec(this.x.f.src.slice(n.s, n.s + 300)) || [];
    if (!word) return;
    const id = { s: n.s + head.length - word.length, e: n.s + head.length };
    if (/^(const|inline|static|extern|volatile|register|restrict|signed|void|int|bool|true|false)$/.test(this.x.text(id))) return; // for old compilers
    const v = field(n, 'value');
    const first = this.x.f.src.slice(n.p.s, n.p.s + 200);
    const guard =
      !v && n.p.e - n.p.s > this.x.f.src.length / 2 && /^\s*#\s*(?:ifndef\s+|if\s+!\s*defined\s*\(?\s*)(\w+)/.exec(first)?.[1];
    if (v || n.t === 'preproc_function_def' || guard !== this.x.text(id)) this.define(this.x.text(id), 'macro', n, id);
  }

  typeParams(n) {
    for (const list of (field(n, 'parameters') || NOTHING).k)
      if (list.t === 'template_template_parameter_declaration')
        for (const p of list.k) if (p.t.includes('type_parameter')) this.x.scope.set(`<${this.x.text(p.k.at(-1))}>`, OTHER);
    for (const p of (field(n, 'parameters') || NOTHING).k) {
      const isType = p.t.includes('type_parameter');
      const id = isType
        ? p.k.find((c) => c.t === 'type_identifier' && c.f !== 'default_type')
        : this.declName(field(p, 'declarator'));
      if (id) this.x.scope.set(isType ? `<${this.x.text(id)}>` : this.x.text(id), OTHER);
    }
    // Conditions were hidden from the parser. Here it is known what their names mean.
    const { s, e } = field(n, 'parameters') || n;
    for (const h of this.x.f.hidden || []) {
      if (h.s < s || h.s >= e || this.x.scope.get(`<${h.name}>`) !== undefined || this.x.scope.get(h.name) !== undefined)
        continue;
      this.x.want({ s: h.s, e: h.s + h.name.length }, h.ns ? { ns: h.ns } : { tag: true, within: this.classes() }, h.name);
    }
  }

  /** Another name for a type. In a class it is a member: several may have an `iterator`. */
  alias(name, kind, n, id, owner, type) {
    const s = this.define(name, kind, n, id, owner);
    if (owner) this.x.table.syms[s].key = `${owner}::${name}`;
    if (this.cpp && type) this.x.f.sameAs.set(owner ? `${owner}::${name}` : name, type);
    return s;
  }
  // reading the parameters of int f(a, b) int a; char *b; { }
  top(n, owner = null) {
    if (this.oldStyle && n.t === 'declaration') return each(n, (c) => c.f === 'type' && this.body(c));
    this.oldStyle = false;
    switch (n.t) {
      case 'preproc_include': {
        const p = field(n, 'path');
        if (!p) return;
        const spec = this.x.text(p).replace(/^["<]|[">]$/g, '');
        return void this.x.f.star.push({ spec, node: p, live: this.levelOf(n) });
      }
      case 'preproc_def':
      case 'preproc_function_def':
        return this.macro(n);
      case 'function_definition':
        return this.func(n, null);
      case 'using_declaration': {
        const q = n.k.find((c) => c.t === 'qualified_identifier');
        if (q && this.x.text(field(q, 'scope')) === 'std')
          this.x.f.library.add(this.x.text(field(q, 'name'))); // using std::swap
        else if (q) {
          this.x.f.used.set(this.x.text(field(q, 'name')), this.x.text(field(q, 'scope')));
          this.body(q);
        }
        return;
      }
      case 'namespace_alias_definition': {
        const [i, to] = n.k; // namespace fs = std::filesystem;
        if (i && to) this.x.f.spaceAlias.set(this.x.text(i), this.x.text(to));
        return;
      }
      case 'namespace_definition': {
        const i = field(n, 'name');
        const names = i ? this.x.text(i).split('::') : [];
        for (const s of names) this.x.world.namespaces.add(s);
        return this.x.inSpace(names.at(-1) || '', () => each(n, (c) => this.top(c)));
      }
      case 'template_declaration':
        return this.x.scoped(() => {
          this.typeParams(n);
          each(n, (c) => this.top(c));
        });
      case 'linkage_specification':
      case 'declaration_list':
      case 'preproc_ifdef':
      case 'preproc_if':
      case 'preproc_else':
      case 'preproc_elif':
      case 'translation_unit':
      case 'ERROR':
        return each(n, (c) => this.top(c));
      case 'type_definition': {
        const t = field(n, 'type'),
          names = fields(n, 'declarator');
        if (t && /_specifier$/.test(t.t) && field(t, 'body')) {
          const a = names.find((d) => d.t === 'type_identifier');
          const s = this.typeBody(t, n, a);
          if (owner && found(s) && a) this.x.member(owner, this.x.text(a), s);
          return;
        }
        // `typedef struct x x;` only announces a type whose body is elsewhere.
        const ahead =
          t && /_specifier$/.test(t.t) && names.length === 1 && this.x.text(field(t, 'name')) === this.x.text(names[0]);
        for (const d of names) {
          const i = this.declName(d);
          if (i) {
            const s = ahead
              ? this.define(this.x.text(i), 'proto', n, i)
              : this.alias(this.x.text(i), 'type', n, i, owner, this.isFunc(d) ? null : this.typeOf(t));
            this.naming = i;
            this.x.within(s, () => {
              if (t) this.body(t);
              this.body(d);
            });
          }
        }
        return;
      }
      case 'struct_specifier':
      case 'union_specifier':
      case 'enum_specifier':
      case 'class_specifier':
        return void this.typeBody(n, n.p.t === 'declaration' || n.p.t === 'template_declaration' ? n.p : n);
      case 'alias_declaration': {
        const i = field(n, 'name');
        const s = this.alias(this.x.text(i), 'type', n, i, owner, this.typeOf(field(n, 'type')));
        this.x.within(s, () => this.body(field(n, 'type')));
        return;
      }
      case 'declaration': {
        const t = field(n, 'type');
        if (t && /_specifier$/.test(t.t) && field(t, 'body')) this.typeBody(t, t);
        else if (t) this.body(t);
        const ext = n.k.some((c) => c.t === 'storage_class_specifier' && this.x.text(c) === 'extern');
        for (const d of fields(n, 'declarator')) {
          const i = this.declName(d.t === 'init_declarator' ? field(d, 'declarator') : d);
          if (!i) continue;
          const fd = d.t !== 'init_declarator' && this.isFunc(d);
          if (fd && !this.isPointer(fd)) {
            const name = this.x.text(i.t === 'qualified_identifier' ? i.k[i.k.length - 1] : i);
            const s = this.x.def(name, 'proto', n, i);
            const { syms } = this.x.table;
            syms[s].live = this.levelOf(n);
            for (const all of [this.x.f.top, this.x.space?.top]) {
              const first = syms[all?.get(name)];
              if (first?.kind === 'proto' && first.live < syms[s].live) all.set(name, s);
            }
            if (this.cpp && i.t === 'identifier') this.noteArity(s, null, name, fd);
            this.x.within(s, () => this.body(field(fd, 'parameters')));
            continue;
          }
          if (ext || this.isNamedByMacro(this.x.text(i))) continue;
          if (this.isLost(n) && !this.isStatic(n)) {
            if (d.t === 'init_declarator') this.body(field(d, 'value'));
            continue;
          }

          const v = d.t === 'init_declarator' && field(d, 'value');
          this.oldStyle = !this.cpp && v?.t === 'argument_list' && !this.x.text(n).endsWith(';');
          const s = this.define(this.x.text(i), this.oldStyle ? 'func' : 'var', n, i);
          if (this.isStatic(n)) this.x.f.priv.add(this.x.text(i));
          if (this.oldStyle) continue;
          if (v) this.x.within(s, () => this.body(v));
        }
        return;
      }
      case 'expression_statement': {
        // `int (name) (State *s);` looks like a call of a call
        const outer = n.k[0]?.t === 'call_expression' ? field(n.k[0], 'function') : null;
        const id = outer?.t === 'call_expression' ? field(outer, 'arguments').k : [];
        if (id.length === 1 && id[0].t === 'identifier' && field(outer, 'function').t === 'primitive_type') {
          const s = this.x.def(this.x.text(id[0]), 'proto', n, id[0]);
          return this.x.within(s, () => this.body(field(n.k[0], 'arguments')));
        }
        return this.body(n);
      }
      default:
        if (!SKIP.has(n.t)) this.body(n);
    }
  }
  // the next name counts from the top
  body(n) {
    if (!n || SKIP.has(n.t)) return;
    switch (n.t) {
      case 'identifier': {
        if (n === this.naming) return undefined;
        if (this.x.scope.get(this.x.text(n)) !== undefined) return undefined;
        const cls = this.cpp && this.clsOf(this.x.scope);
        const args = this.argsOf(n);
        this.x.want(n, cls ? { types: [cls] } : undefined, undefined, args); // in a method first of all a member of the class
        if (args) this.x.f.wants.at(-1).given = field(n.p, 'arguments').k.map((c) => this.valueType(c));
        return undefined;
      }
      case 'type_identifier':
        return n === this.naming || this.x.scope.get(`<${this.x.text(n)}>`) !== undefined
          ? undefined
          : this.x.want(n, { tag: true, within: this.classes() });
      case 'namespace_identifier':
        return;
      case 'type_definition': // of a function
        this.body(field(n, 'type'));
        for (const d of fields(n, 'declarator'))
          if (this.declName(d))
            this.x.scope.set(`<${this.x.text(this.declName(d))}>`, (!this.isFunc(d) && this.typeOf(field(n, 'type'))) || OTHER);
        return undefined;
      case 'alias_declaration':
        this.body(field(n, 'type'));
        return this.x.scope.set(`<${this.x.text(field(n, 'name'))}>`, this.typeOf(field(n, 'type')) || OTHER);
      case 'preproc_def':
      case 'preproc_function_def':
        return this.macro(n);
      case 'true':
      case 'false':
      case 'null': // TRUE and NULL are macros, which the grammar takes for words of the language
        return /^[A-Z]/.test(this.x.text(n)) ? this.x.want(n) : undefined;
      case 'compound_statement':
      case 'for_statement':
      case 'for_range_loop':
      case 'lambda_expression':
      case 'catch_clause':
        return this.x.scoped(() => {
          if (n.t === 'for_range_loop') this.locals(n);
          if (n.t === 'catch_clause') this.parameters(field(n, 'parameters'));
          if (n.t === 'lambda_expression') {
            for (const c of (field(n, 'captures') || NOTHING).k)
              // [count = 0]
              if (c.t === 'lambda_capture_initializer')
                this.x.scope.set(this.x.text(field(c, 'left')), this.valueType(field(c, 'right')));
            this.parameters(field(field(n, 'declarator') || NOTHING, 'parameters'));
          }
          each(n, (c) => this.body(c));
        });
      case 'declaration': {
        const t = field(n, 'type');
        if (t) this.body(t);
        for (const d of fields(n, 'declarator')) {
          if (d.t === 'init_declarator') {
            const v = field(d, 'value');
            if (v) this.body(v);
          } else this.declSizes(d);
        }
        return this.locals(n);
      }
      case 'parameter_declaration':
      case 'optional_parameter_declaration': {
        const t = field(n, 'type');
        if (t) this.body(t);
        const d = field(n, 'declarator');
        if (d) this.declSizes(d);
        return this.body(field(n, 'default_value'));
      }
      case 'qualified_identifier': {
        const s = field(n, 'scope'),
          m = field(n, 'name');
        if (m.t === 'qualified_identifier') {
          if (this.x.text(s) === 'std') return this.typeArguments(m); // std::char_traits<Foo>::int_type
          if (!s && n !== this.naming) {
            this.isRooted = true; // ::a::b
            return this.body(m);
          }
          if (n === this.naming) {
            if (s?.t === 'template_type') this.body(s);
            this.naming = m; // void a::B::c() { }
            return this.body(m);
          }
          const before = this.path;
          if (s?.t === 'template_type' || (s && this.x.scope.get(`<${this.x.text(s)}>`) !== undefined)) this.body(s);
          else if (s) {
            if (!INNER.test(this.x.text(s))) this.x.want(s, before ? { ns: before, isScope: true } : this.tagOf());
            this.path = `${before && `${before}::`}${this.x.text(s)}`;
          }
          this.body(m);
          this.path = before;
          return undefined;
        }
        const around = this.path && `${this.path}::`;
        this.path = '';
        if (n === this.naming) return s?.t === 'namespace_identifier' ? this.x.want(s, { tag: true }) : this.body(s);
        const local = s && this.x.scope.get(`<${this.x.text(s)}>`); // a type parameter, or a type of this function
        this.typeArguments(m);
        if (local !== undefined && s) return this.x.want(this.plain(m), { type: local }, undefined, this.argsOf(m));
        if (s) {
          this.x.want(this.plain(m), { ns: around + this.x.text(s).replace(/<[\s\S]*$/, '') }, undefined, this.argsOf(m));
          if (this.x.text(s) === 'std') return undefined;
          if (s.t === 'template_type') this.body(s);
          else if (!INNER.test(this.x.text(s)))
            this.x.want(s, around ? { ns: around.slice(0, -2), isScope: true } : this.tagOf());
        }
        return;
      }
      case 'field_expression': {
        const o = field(n, 'argument'),
          m = field(n, 'field');
        this.body(o);
        if (n.p.t !== 'call_expression' || n.p.k[0] !== n || !m) return;
        const t = this.valueType(o);
        this.typeArguments(m);
        if (t) this.x.want(this.plain(m), { type: t }, undefined, this.argsOf(m));
        return;
      }
      case 'field_initializer': {
        // : Base(1), field(2)
        const cls = this.clsOf(this.x.scope);
        if (cls && n.k[0]) this.x.want(this.plain(n.k[0]), { baseOf: cls });
        return each(n, (c) => this.body(c));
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
        if (i && field(n, 'body')) return this.x.scope.set(`<${this.x.text(i)}>`, OTHER); // known in this function only
        if (i) this.x.want(i.t === 'template_type' ? i.k[0] : i, { tag: true });
        return;
      }
      default:
        each(n, (c) => this.body(c));
    }
  }

  tagOf() {
    const wasRooted = this.isRooted;
    this.isRooted = false;
    return wasRooted ? { tag: true, top: true } : { tag: true, within: this.classes() };
  }

  /** make<Foo> without what is in the angle brackets. */
  plain(n) {
    return /^template_/.test(n.t) ? n.k[0] : n;
  }

  typeArguments(n) {
    return each(n, (c) => (c.t === 'template_argument_list' ? this.body(c) : this.typeArguments(c)));
  }

  declSizes(d) {
    for (const c of d.k)
      if (c.f === 'size' || c.t === 'parameter_list') this.body(c);
      else if (/declarator$/.test(c.t)) this.declSizes(c);
  }

  /** The classes around, from the inside out. */
  classes() {
    const list = [];
    for (let s = this.cpp ? this.x.scope : null; s; s = s.up) if (s.cls) list.push(s.cls);
    return list;
  }

  clsOf(s) {
    for (; s; s = s.up) if (s.cls) return s.cls;
    return null;
  }
}

// reached through with -> or *

export function walkC(root, x) {
  return new CWalk(x).run(root);
}
