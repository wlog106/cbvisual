// JavaScript, TypeScript and JSX.
import { field, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
/** `x ? a : b` and `a || b`: the type both have, or the one that is known. */
const either = (a, b) => (!a || !b || JSON.stringify(a) === JSON.stringify(b) ? a || b : null);
const OTHER = { other: true };
const FUNCTION =
  /^(arrow_function|function_expression|generator_function|method_definition|function_declaration|generator_function_declaration)$/;

export function walkJavascript(root, x) {
  /** A written type, in the form of World.typeOf. OTHER: something known not to be a class of ours. */
  const typeOf = (n) => {
    if (!n) return null;
    switch (n.t) {
      case 'type_annotation':
      case 'parenthesized_type':
      case 'readonly_type':
      case 'asserts_annotation':
        return typeOf(n.k[0]);
      case 'type_identifier':
      case 'nested_type_identifier':
        return x.scope.get(x.text(n)) === undefined ? x.text(n) : OTHER;
      case 'generic_type': {
        const name = x.text(field(n, 'name'));
        const inner = typeOf(field(n, 'type_arguments')?.k[0]);
        if (name === 'Promise' || name === 'PromiseLike') return { promise: inner };
        return /^(Readonly|Partial|Required|NonNullable)$/.test(name) ? inner : typeOf(field(n, 'name'));
      }
      case 'union_type': {
        const all = n.k
          .flatMap((c) => (c.t === 'union_type' ? c.k : [c]))
          .filter((c) => !/^(null|undefined|void)$/.test(x.text(c)));
        return all.length === 1 ? typeOf(all[0]) : null;
      }
      case 'this_type':
        return { self: true };
      case 'predefined_type':
        return /any|unknown|object/.test(x.text(n)) ? null : OTHER;
      case 'intersection_type':
      case 'type_query':
      case 'lookup_type':
        return null;
      default:
        return OTHER;
    }
  };
  /** The type of an expression, as far as its form tells. */
  const valueType = (v) => {
    if (!v) return null;
    switch (v.t) {
      case 'this':
        return cls;
      case 'super':
        return (x.f.bases.get(cls) || [])[0];
      case 'identifier': {
        const t = x.typeOf(x.text(v));
        return t === undefined ? { var: x.text(v) } : t;
      }
      case 'new_expression': {
        const c = field(v, 'constructor');
        return /^(identifier|member_expression)$/.test(c?.t) ? x.text(c) : null;
      }
      case 'await_expression': {
        const t = valueType(v.k[0]);
        return t && { await: t };
      }
      case 'parenthesized_expression':
      case 'non_null_expression':
        return valueType(v.k[0]);
      case 'ternary_expression':
        return either(valueType(v.k[1]), valueType(v.k[2]));
      case 'binary_expression':
        return /\|\||\?\?/.test(x.f.src.slice(v.k[0].e, v.k[1].s)) ? either(valueType(v.k[0]), valueType(v.k[1])) : null;
      case 'as_expression':
      case 'satisfies_expression':
        return typeOf(v.k[1]);
      case 'member_expression': {
        const t = valueType(field(v, 'object'));
        return t && { in: t, field: x.text(field(v, 'property')) };
      }
      case 'call_expression': {
        const fn = field(v, 'function');
        if (fn.t === 'identifier') return x.typeOf(x.text(fn)) === undefined ? { call: x.text(fn) } : null;
        if (fn.t !== 'member_expression') return null;
        const o = field(fn, 'object');
        const isModule = o.t === 'identifier' && x.typeOf(x.text(o)) === undefined && x.f.bind.has(x.text(o));
        if (isModule) return { call: x.text(fn) };
        const t = valueType(o);
        return t && { call: { in: t, field: x.text(field(fn, 'property')) } };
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
  };
  /** Names after `extends` and `implements`, without their type arguments. */
  const baseNames = (n) =>
    n.k.flatMap((c) => {
      if (/^(extends_clause|implements_clause|extends_type_clause)$/.test(c.t)) return baseNames(c);
      if (c.t === 'generic_type') return [x.text(field(c, 'name'))];
      return /^(identifier|type_identifier|member_expression|nested_type_identifier)$/.test(c.t) ? [x.text(c)] : [];
    });
  const pattern = (p, type) => {
    if (!p) return;
    if (p.t === 'identifier' || p.t === 'shorthand_property_identifier_pattern')
      return x.scope.set(x.text(p), type ?? said?.get(x.text(p)) ?? null);
    if (p.t === 'required_parameter' || p.t === 'optional_parameter') {
      const ty = field(p, 'type');
      if (ty) body(ty);
      const v = field(p, 'value');
      if (v) body(v);
      const t = typeOf(field(p, 'type')) || said?.get(x.text(field(p, 'pattern'))) || valueType(v);
      if (cls && child(p, 'accessibility_modifier')) x.f.fieldTypes.set(`${cls}.${x.text(field(p, 'pattern'))}`, t);
      return pattern(field(p, 'pattern'), t);
    }
    if (p.t === 'assignment_pattern' || p.t === 'object_assignment_pattern') {
      body(field(p, 'right'));
      return pattern(field(p, 'left'));
    }
    if (p.t === 'pair_pattern') return pattern(field(p, 'value'));
    if (/pattern$/.test(p.t)) each(p, (c) => pattern(c));
  };
  /** Type parameters are names of what they belong to: <T extends Options = Defaults>. */
  const typeParams = (n) => {
    const list = field(n, 'type_parameters') || NOTHING;
    for (const t of list.k) x.scope.set(x.text(field(t, 'name') || t.k[0]));
    for (const t of list.k) each(t, (c) => c.f !== 'name' && body(c));
  };
  let said = null; // parameter types that a JSDoc comment gives
  let returned = []; // the types of what the current function returns
  /** `key` is where to note the type of what it returns, when it does not say so itself. */
  const fnInner = (n, key = null) =>
    x.scoped(() => {
      const outer = said;
      said = jsdocOf(n);
      if (n.t === 'function_expression' && field(n, 'name')) x.scope.set(x.text(field(n, 'name')));
      typeParams(n);
      const ps = field(n, 'parameters'),
        one = field(n, 'parameter');
      if (one) pattern(one);
      if (ps) each(ps, (p) => pattern(p));
      said = outer;
      const r = field(n, 'return_type');
      if (r) body(r);
      const b = field(n, 'body');
      if (b) {
        const around = returned;
        returned = [];
        hoistVars(b);
        hoist(b);
        body(b);
        if (b.t !== 'statement_block') returned.push(valueType(b));
        const [first] = returned;
        if (key && first && !x.f.returns.has(key) && returned.every((t) => JSON.stringify(t) === JSON.stringify(first)))
          x.f.returns.set(key, /^async\b/.test(x.text(n)) ? { promise: first } : first);
        returned = around;
      }
    });
  /** Types in the comment above a function: @param {Parser} parser. */
  const jsdocOf = (n) => {
    if (!isScript) return null;
    let top = n;
    while (top.p && !/^(program|statement_block|class_body|object)$/.test(top.p.t)) top = top.p;
    const comment = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/.exec(x.f.src.slice(Math.max(0, top.s - 3000), top.s))?.[1];
    if (!comment) return null;
    const out = new Map();
    for (const [, type, name] of comment.matchAll(/@param\s*\{([^{}]+)\}\s*\[?(\w+)/g)) out.set(name, commentType(type));
    const back = /@returns?\s*\{([^{}]+)\}/.exec(comment);
    if (back) out.set('return', commentType(back[1]));
    return out;
  };
  const isScript = x.f.lang === 'javascript';
  const commentType = (text) => {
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
      x.f.bind.set(key, { spec: far[1], name: far[2], node: null });
      return key;
    }
    return /^[A-Z][\w.]*$/.test(t) ? t : /^(any|\*|object|Object|unknown)$/.test(t) ? null : OTHER;
  };
  /** Types that comments bring in: @import { A, B } from './x' and @typedef {import('./x').A} A. */
  const commentImports = () => {
    for (const [, names, spec] of x.f.src.matchAll(/@import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      for (const part of names.split(',')) {
        const [name, alias = name] = part.trim().split(/\s+as\s+/);
        if (/^\w+$/.test(alias) && !x.f.bind.has(alias)) x.f.bind.set(alias, { spec, name, node: null });
      }
    }
    for (const [, spec, name, alias] of x.f.src.matchAll(/@typedef\s*\{import\(\s*['"]([^'"]+)['"]\s*\)\.(\w+)[^}]*\}\s*(\w+)/g))
      if (!x.f.bind.has(alias)) x.f.bind.set(alias, { spec, name, node: null });
  };
  /** Note what a function returns, as far as it says so. */
  const returns = (n, key) => {
    const t = typeOf(field(n, 'return_type')) || jsdocOf(n)?.get('return');
    if (t) x.f.returns.set(key, t);
  };
  /** A name declared anywhere in a block belongs to the whole block. */
  const hoist = (b) => {
    for (const c of b.k) {
      if (/^(function|generator_function|class|abstract_class|type_alias|interface|enum)_declaration$/.test(c.t))
        x.scope.set(x.text(field(c, 'name')));
      else if (c.t === 'lexical_declaration')
        each(c, (d) => field(d, 'name')?.t === 'identifier' && x.scope.set(x.text(field(d, 'name'))));
    }
  };
  /** And var, wherever it stands, to the whole function. */
  const hoistVars = (n) => {
    for (const c of n.k) {
      if (FUNCTION.test(c.t) || /class/.test(c.t)) continue;
      if (c.t === 'variable_declaration')
        each(c, (d) => field(d, 'name')?.t === 'identifier' && x.scope.set(x.text(field(d, 'name'))));
      hoistVars(c);
    }
  };
  const isFn = (v) => v && /^(arrow_function|function_expression|generator_function)$/.test(v.t);
  /** Functions in an object literal that is a module's interface, or a value of its own. */
  const objectMembers = (obj, owner) => {
    for (const p of obj.k) {
      const key = p.t === 'pair' ? field(p, 'key') : field(p, 'name');
      const v = p.t === 'pair' ? field(p, 'value') : null;
      if (key && (p.t === 'method_definition' || isFn(v))) {
        const s = x.def(plain(key), 'method', p, key, owner);
        x.within(s, () => fnInner(v || p));
      } else {
        if (p.t === 'shorthand_property_identifier') (x.f.parts ||= new Map()).set(x.text(p), x.text(p));
        else if (v?.t === 'identifier') (x.f.parts ||= new Map()).set(plain(key), x.text(v));
        body(p);
      }
    }
  };
  /** A property name without its quotes. */
  const plain = (n) => (n.t === 'string' ? str(n) : x.text(n));
  const req = (v) => {
    if (v?.t !== 'call_expression' || x.text(field(v, 'function')) !== 'require') return null;
    const a = field(v, 'arguments')?.k[0];
    return a?.t === 'string' ? a : null;
  };
  const str = (n) => x.text(n).slice(1, -1);
  let cls = null;
  const klass = (n, ext, nameNode) => {
    const id = nameNode || field(n, 'name');
    if (!id) return each(n, body);
    const name = x.text(id),
      s = x.def(name, 'class', ext, id);
    x.within(s, () =>
      x.scoped(() => {
        typeParams(n);
        const h = child(n, 'class_heritage');
        if (h) {
          x.f.bases.set(name, baseNames(h));
          body(h);
        }
        const old = cls;
        cls = name;
        for (const m of field(n, 'body').k) {
          const mid = field(m, 'name') || field(m, 'property'),
            v = field(m, 'value'),
            ty = field(m, 'type');
          if (m.t === 'method_definition') {
            const ms = x.def(x.text(mid), 'method', m, mid, name);
            returns(m, `${name}.${x.text(mid)}`);
            if (/^\s*(?:(?:static|public|protected|private|override)\s+)*get\s/.test(x.text(m)))
              x.f.fieldTypes.set(`${name}.${x.text(mid)}`, x.f.returns.get(`${name}.${x.text(mid)}`));
            x.within(ms, () => fnInner(m, `${name}.${x.text(mid)}`));
          } else if (/field_definition$/.test(m.t) && mid) {
            if (ty) body(ty);
            const t = typeOf(ty) || valueType(v);
            if (!isFn(v)) {
              x.f.fields.add(x.text(mid));
              x.f.ownFields.add(`${name}.${x.text(mid)}`);
            }
            if (t && !isFn(v)) x.f.fieldTypes.set(`${name}.${x.text(mid)}`, t);
            if (isFn(v)) {
              const ms = x.def(x.text(mid), 'method', m, mid, name);
              returns(v, `${name}.${x.text(mid)}`);
              x.within(ms, () => fnInner(v, `${name}.${x.text(mid)}`));
            } else if (v) body(v);
          } else body(m);
        }
        cls = old;
      }),
    );
  };
  /** What an interface or an object type promises: methods are things to point at, fields have types. */
  const shape = (list, owner) => {
    for (const m of list.k) {
      const id = field(m, 'name');
      const key = id && `${owner}.${x.text(id)}`;
      if (m.t === 'method_signature' && id?.t === 'property_identifier') {
        const known = x.f.members.get(owner)?.get(x.text(id)); // several signatures of one method
        returns(m, key);
        x.within(known ?? x.def(x.text(id), 'method', m, id, owner), () => body(m));
        continue;
      }
      const t = m.t === 'property_signature' && id && typeOf(field(m, 'type'));
      if (t) x.f.fieldTypes.set(key, t);
      if (m.t === 'property_signature' && id) x.f.ownFields.add(key);
      body(m);
    }
  };
  const imp = (n) => {
    const src = field(n, 'source');
    if (!src) return;
    const spec = str(src),
      c = child(n, 'import_clause');
    if (!c) return void x.f.star.push({ spec, node: src, reexport: false });
    for (const p of c.k) {
      if (p.t === 'identifier') {
        x.f.bind.set(x.text(p), { spec, name: 'default', node: src });
        x.want(p);
      } else if (p.t === 'namespace_import') x.f.bind.set(x.text(p.k[0]), { spec, name: null, node: src });
      else if (p.t === 'named_imports')
        for (const i of p.k) {
          const nm = field(i, 'name');
          if (!nm) continue;
          const a = field(i, 'alias') || nm;
          x.f.bind.set(x.text(a), { spec, name: x.text(nm), node: src });
          x.want(nm, undefined, x.text(a));
        }
    }
  };
  /** export default function () {}: it has no name, so it goes by `default`. */
  const anonymous = (v, ext) => {
    const word = { s: v.s, e: v.s + /^[a-z]*/.exec(x.text(v))[0].length };
    const isClass = /class/.test(v.t);
    const s = x.def(
      isFn(v) && field(v, 'name') ? x.text(field(v, 'name')) : 'default',
      isClass ? 'class' : 'func',
      ext,
      field(v, 'name') || word,
    );
    x.within(s, () => (isClass ? each(v, body) : fnInner(v)));
  };
  /** exports.go = function () {}, app.listen = function () {}, Queue.prototype.push = function () {}. */
  const assigned = (n) => {
    const l = field(n, 'left');
    const v = field(n, 'right');
    if (l?.t !== 'member_expression') return false;
    const o = field(l, 'object');
    const p = field(l, 'property');
    const on = x.text(o);
    const wholeModule = x.text(l) === 'module.exports';
    if (wholeModule && v.t === 'object') {
      objectMembers(v, 'default');
      return true;
    }
    if (wholeModule && v.t === 'identifier') x.f.dflt = x.text(v);
    if (!isFn(v) || !/^[\w$.]+$/.test(on)) return false;
    if (wholeModule) {
      anonymous(v, n.p.t === 'expression_statement' ? n.p : n);
      x.f.top.set('default', x.f.syms.at(-1).id);
      return true;
    }
    const isExport = on === 'exports' || on === 'module.exports';
    const owner = isExport ? null : on.replace(/\.prototype$/, '');
    if (owner && !x.f.top.has(owner) && !x.f.bind.has(owner)) return false;
    const s = x.def(x.text(p), owner ? 'method' : 'func', n.p.t === 'expression_statement' ? n.p : n, p, owner);
    if (owner) x.within(s, () => body(o));
    const old = cls;
    if (/\.prototype$/.test(on)) cls = owner;
    x.within(s, () => fnInner(v));
    cls = old;
    return true;
  };
  const top = (n, ext = n) => {
    if (n.t === 'expression_statement' && n.k[0]?.t === 'assignment_expression' && assigned(n.k[0])) return undefined;
    switch (n.t) {
      case 'import_statement':
        return imp(n);
      case 'export_statement': {
        const src = field(n, 'source'),
          d = field(n, 'declaration'),
          v = field(n, 'value');
        if (src) {
          const spec = str(src),
            c = child(n, 'export_clause'),
            whole = child(n, 'namespace_export');
          if (whole) x.f.bind.set(x.text(whole.k[0]), { spec, name: null, node: src });
          else if (!c) x.f.star.push({ spec, node: src });
          else
            for (const i of c.k) {
              const nm = field(i, 'name'),
                a = field(i, 'alias') || nm;
              if (!nm) continue;
              x.f.bind.set(x.text(a), { spec, name: x.text(nm), node: src });
              x.want(nm, undefined, x.text(a));
            }
          return;
        }
        const before = x.f.syms.length;
        if (d) top(d, n);
        else if (v) {
          if (v.t === 'identifier') {
            x.use(v);
            x.f.dflt = x.text(v);
          } else if (/class/.test(v.t) && field(v, 'name')) klass(v, n, field(v, 'name'));
          else if (/class/.test(v.t) || isFn(v)) anonymous(v, n);
          else if (v.t === 'object') objectMembers(v, 'default');
          else body(v);
        } else {
          const c = child(n, 'export_clause');
          if (c)
            for (const i of c.k) {
              const nm = field(i, 'name');
              if (!nm) continue;
              x.use(nm);
            }
          // From the text: the grammar does not know that a word like `true` may be an alias.
          for (const [, name, as] of x.text(c).matchAll(/(\w+)\s+as\s+(\w+)/g)) (x.f.alias ||= []).push([as, name]);
        }
        if (/^export\s+default\b/.test(x.f.src.slice(n.s, n.s + 30)) && x.f.syms[before])
          x.f.top.set('default', x.f.syms[before].id);
        return;
      }
      case 'function_declaration':
      case 'generator_function_declaration': {
        const id = field(n, 'name'),
          s = x.def(x.text(id), 'func', ext, id);
        returns(n, `.${x.text(id)}`);
        return x.within(s, () => fnInner(n, `.${x.text(id)}`));
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
        return klass(n, ext);
      case 'interface_declaration':
      case 'type_alias_declaration':
      case 'enum_declaration': {
        const id = field(n, 'name'),
          s = x.def(x.text(id), n.t === 'interface_declaration' ? 'interface' : 'type', ext, id);
        const bases = child(n, 'extends_type_clause');
        if (bases) x.f.bases.set(x.text(id), baseNames(bases));
        return x.within(s, () =>
          x.scoped(() => {
            typeParams(n);
            each(n, (c) => {
              if (c === id || c.f === 'type_parameters') return;
              if (/^(interface_body|object_type)$/.test(c.t)) shape(c, x.text(id));
              else body(c);
            });
          }),
        );
      }
      case 'module':
      case 'internal_module': {
        // namespace X { export type Y }: X.Y from outside, Y inside. It must not replace a Y of the file.
        const name = plain(field(n, 'name'));
        const outside = new Map(x.f.top);
        const from = x.f.syms.length;
        each(field(n, 'body') || NOTHING, (c) => top(c));
        for (const s of x.f.syms.slice(from)) if (s.parent < 0) x.member(name, s.name, s.id);
        for (const [k, id] of outside) x.f.top.set(k, id);
        return undefined;
      }
      case 'ambient_declaration':
      case 'statement_block':
      case 'ERROR':
        return each(n, (c) => top(c));
      case 'lexical_declaration':
      case 'variable_declaration':
        for (const d of n.k) {
          if (d.t !== 'variable_declarator') continue;
          const id = field(d, 'name'),
            v = field(d, 'value'),
            r = req(v),
            ty = field(d, 'type');
          if (r) {
            const spec = str(r);
            if (id.t === 'identifier') x.f.bind.set(x.text(id), { spec, name: null, node: r });
            else
              for (const p of id.k) {
                const a = p.t === 'pair_pattern' ? field(p, 'value') : p,
                  k = p.t === 'pair_pattern' ? field(p, 'key') : p;
                x.f.bind.set(x.text(a), { spec, name: x.text(k), node: r });
                x.want(k, undefined, x.text(a));
              }
            continue;
          }
          if (ty) body(ty);
          if (id.t !== 'identifier') {
            if (v) body(v);
            for (const p of id.k) {
              const q = p.t === 'pair_pattern' ? field(p, 'value') : p;
              if (/identifier/.test(q.t)) x.def(x.text(q), 'var', d, q);
            }
            continue;
          }
          const one = n.k.filter((c) => c.t === 'variable_declarator').length === 1;
          const s = x.def(x.text(id), isFn(v) ? 'func' : /^const/.test(x.text(n)) ? 'const' : 'var', one ? ext : d, id);
          const t = typeOf(ty) || valueType(v);
          if (t && t.var !== x.text(id)) x.f.fieldTypes.set(`.${x.text(id)}`, t);
          if (isFn(v)) returns(v, `.${x.text(id)}`);
          x.within(s, () =>
            isFn(v) ? fnInner(v, `.${x.text(id)}`) : v?.t === 'object' ? objectMembers(v, x.text(id)) : v && body(v),
          );
        }
        return;
      default:
        body(n);
    }
  };
  const inferred = (n, out = []) => {
    for (const c of n.k) {
      if (c.t === 'infer_type') out.push(x.text(c.k[0]));
      else inferred(c, out);
    }
    return out;
  };
  const body = (n) => {
    if (!n || SKIP.has(n.t) || n.t === 'string') return;
    if (
      /^(function_type|constructor_type|method_signature|call_signature|construct_signature|function_signature|abstract_method_signature)$/.test(
        n.t,
      )
    ) {
      if (field(n, 'name')) x.f.fields.add(x.text(field(n, 'name')));
      return fnInner(n);
    }
    switch (n.t) {
      case 'conditional_type': {
        // The names that `infer` introduces hold in the first branch only.
        const names = inferred({ k: [field(n, 'right')].filter(Boolean) });
        for (const c of n.k) {
          if (c.f !== 'consequence' && c.f !== 'right') body(c);
          else
            x.scoped(() => {
              for (const name of names) x.scope.set(name);
              body(c);
            });
        }
        return undefined;
      }
      case 'infer_type':
        return undefined;
      case 'return_statement':
        if (n.k.length) returned.push(valueType(n.k[0]));
        return each(n, body);
      case 'object_type':
      case 'mapped_type':
      case 'index_signature': {
        // { [key in Keys]: ... }: key is a name of its own
        const map = n.k.find((c) => c.t === 'mapped_type_clause');
        return x.scoped(() => {
          if (map) x.scope.set(x.text(field(map, 'name') || map.k[0]));
          each(n, body);
        });
      }
      case 'property_signature':
        x.f.fields.add(x.text(field(n, 'name')));
        return each(n, body);
      case 'assignment_expression': {
        const l = field(n, 'left');
        if (l.t === 'member_expression') {
          const name = x.text(field(l, 'property'));
          x.f.fields.add(name);
          const t = cls && field(l, 'object').t === 'this' && valueType(field(n, 'right'));
          if (t && !x.f.fieldTypes.has(`${cls}.${name}`)) x.f.fieldTypes.set(`${cls}.${name}`, t);
        }
        return each(n, body);
      }
      case 'identifier':
      case 'shorthand_property_identifier':
      case 'type_identifier':
        return x.use(n);
      case 'member_expression': {
        const o = field(n, 'object'),
          p = field(n, 'property');
        body(o);
        const called = n.p.t === 'call_expression' && n.p.k[0] === n;
        if (p.t === 'private_property_identifier') return x.want(p, { type: cls }); // #x is never anybody else's
        if (o.t === 'identifier' && x.typeOf(x.text(o)) === undefined) {
          // A module, a class, or a variable of the file: which one is known once all files are read.
          return x.want(p, { ns: x.text(o), called });
        }
        const t = valueType(o);
        if (t) return x.want(p, { type: t, called });
        return called ? x.want(p, { any: true }) : undefined;
      }
      case 'nested_type_identifier':
        if (field(n, 'module').t === 'identifier') x.use(field(n, 'module'));
        else body(field(n, 'module'));
        return x.want(field(n, 'name'), { ns: x.text(field(n, 'module')) });
      case 'function_declaration':
      case 'generator_function_declaration':
        x.scope.set(x.text(field(n, 'name')));
        return fnInner(n);
      case 'arrow_function':
      case 'function_expression':
      case 'generator_function':
      case 'method_definition':
        return fnInner(n);
      case 'statement_block':
      case 'for_statement':
      case 'for_in_statement':
      case 'switch_body':
        return x.scoped(() => {
          hoist(n);
          if (n.t === 'for_in_statement') {
            body(field(n, 'right'));
            pattern(field(n, 'left'));
            return body(field(n, 'body'));
          }
          each(n, body);
        });
      case 'catch_clause':
        return x.scoped(() => {
          pattern(field(n, 'parameter'));
          body(field(n, 'body'));
        });
      case 'variable_declarator': {
        const v = field(n, 'value'),
          ty = field(n, 'type');
        if (ty) body(ty);
        const id = field(n, 'name');
        const r = req(v);
        if (r && id.t === 'identifier') return void x.f.bind.set(x.text(id), { spec: str(r), name: null, node: r });
        if (isFn(v) && id.t === 'identifier') x.scope.set(x.text(id));
        if (v) body(v);
        return pattern(id, typeOf(ty) || valueType(v));
      }
      case 'class_declaration':
      case 'class':
        if (field(n, 'name')) x.scope.set(x.text(field(n, 'name')));
        return x.scoped(() => {
          typeParams(n);
          each(n, (c) => {
            if (c.f !== 'name' && c.f !== 'type_parameters') body(c);
          });
        });
      case 'type_alias_declaration':
      case 'interface_declaration':
      case 'enum_declaration':
        return x.scoped(() => {
          typeParams(n);
          each(n, (c) => {
            if (c.f !== 'name' && c.f !== 'type_parameters') body(c);
          });
        });
      case 'import_statement':
        return imp(n);
      case 'property_identifier':
      case 'private_property_identifier':
      case 'statement_identifier':
        return;
      case 'jsx_opening_element':
      case 'jsx_self_closing_element':
      case 'jsx_closing_element':
        return each(n, (c) => {
          if (c.f === 'name' && !/^[A-Z]/.test(x.text(c))) return;
          body(c);
        });
      case 'jsx_attribute':
        return n.k.slice(1).forEach(body);
      case 'jsx_text':
        return;
      default:
        each(n, body);
    }
  };
  if (isScript) commentImports();
  each(root, (n) => top(n));
  if (x.f.dflt && x.f.top.has(x.f.dflt)) x.f.top.set('default', x.f.top.get(x.f.dflt));
  for (const [a, n] of x.f.alias || []) if (x.f.top.has(n)) x.f.top.set(a, x.f.top.get(n));
}
