// Rust: modules, impls, traits, and the types that signatures and constructors tell.
import { field, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true }; // a type known not to be one of the repository
const POINTER = /^(Box|Rc|Arc|Cell|RefCell|Mutex|RwLock|Pin|Cow|MutexGuard|RwLockReadGuard|RwLockWriteGuard|Ref|RefMut)$/;
const UNWRAPS = /^(unwrap|expect|unwrap_or|unwrap_or_else|unwrap_or_default)$/;
const SAME = /^(clone|as_ref|as_mut|borrow|borrow_mut|to_owned|by_ref|lock|read|write|get_mut|into_inner|deref|deref_mut)$/;

export function walkRust(root, x) {
  let owner = null; // the type of the impl or trait being read
  const [OPEN, CLOSE] = '<>'; // type parameters live in the same scopes as variables, under <T>
  const isParam = (name) => x.typeOf(OPEN + name + CLOSE) !== undefined;
  const typeParams = (n) => {
    for (const p of (field(n, 'type_parameters') || NOTHING).k) {
      const id = field(p, 'name') || (p.t === 'type_identifier' ? p : null);
      if (id) x.scope.set(OPEN + x.text(id) + CLOSE);
    }
  };
  /** A path without type arguments: Vec::<T>::new is Vec::new. */
  const path = (n) =>
    x
      .text(n)
      .replace(/::<[^<>]*(<[^<>]*>[^<>]*)*>|<[^<>]*(<[^<>]*>[^<>]*)*>/g, '')
      .replace(/\s+/g, '');

  const typeOf = (n) => {
    if (!n) return null;
    switch (n.t) {
      case 'type_identifier': {
        const name = x.text(n);
        return name === 'Self' ? { self: true } : isParam(name) ? null : name;
      }
      case 'scoped_type_identifier':
        return path(n);
      case 'reference_type':
      case 'pointer_type':
        return typeOf(field(n, 'type'));
      case 'generic_type': {
        const name = path(field(n, 'type')).split('::').pop();
        const first = (field(n, 'type_arguments') || NOTHING).k.find((c) => c.t !== 'lifetime');
        if (POINTER.test(name)) return typeOf(first);
        return name === 'Option' || name === 'Result' ? { promise: typeOf(first) } : typeOf(field(n, 'type'));
      }
      case 'dynamic_type':
      case 'abstract_type':
        return typeOf(field(n, 'trait'));
      default:
        return OTHER;
    }
  };
  /** Within an impl, Self is the type itself. */
  const own = (t) => (t?.self ? owner : t?.promise?.self ? { promise: owner } : t);
  const valueType = (v) => {
    if (!v) return null;
    switch (v.t) {
      case 'self':
        return owner;
      case 'identifier': {
        const t = x.typeOf(x.text(v));
        return t === undefined ? { var: x.text(v) } : t;
      }
      case 'field_expression': {
        const t = valueType(field(v, 'value'));
        return t && { in: t, field: x.text(field(v, 'field')) };
      }
      case 'struct_expression':
        return own(typeOf(field(v, 'name')));
      case 'reference_expression':
      case 'parenthesized_expression':
      case 'unary_expression':
        return valueType(v.k.at(-1));
      case 'try_expression':
      case 'await_expression': {
        const t = valueType(v.k[0]);
        return t && { await: t };
      }
      case 'type_cast_expression':
        return own(typeOf(field(v, 'type')));
      case 'call_expression': {
        const fn = field(v, 'function');
        if (fn.t === 'identifier') return x.typeOf(x.text(fn)) === undefined ? { call: x.text(fn) } : null;
        if (fn.t === 'scoped_identifier') {
          const type = path(field(fn, 'path') || NOTHING_AT);
          const name = x.text(field(fn, 'name'));
          if (/^(Some|Ok)$/.test(name)) return null;
          if (/(^|::)[A-Z]\w*$/.test(type)) return { call: { in: type === 'Self' ? owner : type, field: name } };
          return { call: path(fn) };
        }
        if (fn.t !== 'field_expression') return null;
        const t = valueType(field(fn, 'value'));
        const name = x.text(field(fn, 'field'));
        if (!t) return null;
        return UNWRAPS.test(name) ? { await: t } : { call: { in: t, field: name }, ...(SAME.test(name) ? { or: t } : {}) };
      }
      case 'string_literal':
      case 'integer_literal':
      case 'boolean_literal':
      case 'array_expression':
      case 'tuple_expression':
      case 'closure_expression':
        return OTHER;
      default:
        return null;
    }
  };
  const NOTHING_AT = { s: 0, e: 0 };
  const last = (n) => {
    const t = own(typeOf(n));
    return typeof t === 'string' ? t.split('::').pop() : null;
  };

  // ---- use -------------------------------------------------------------------------------------------
  /** Inside `mod x { }` a leading `super` leads to the file itself. Returns [module, rest of the path]. */
  const outward = (p) => {
    let { space } = x;
    while (space && /^(super|self)(::|$)/.test(p)) {
      if (p.startsWith('super')) space = space.up;
      p = p.replace(/^(super|self)(::)?/, '');
    }
    return [space, p];
  };
  const bind = (name, what) => {
    if (!x.space || !x.f.bind.has(name)) x.f.bind.set(name, what);
  };
  const uses = (n, pre, node) => {
    const add = (p, alias) => {
      const [, rest] = outward([...pre, ...p.split('::')].filter(Boolean).join('::'));
      const seg = rest.split('::').filter(Boolean);
      const name = seg.pop();
      if (!name || (!seg.length && x.space)) return; // use super::name: the file knows it already
      bind(alias || name, { spec: seg.join('::') || name, name, node });
    };
    if (n.t === 'use_as_clause') add(x.text(field(n, 'path')), x.text(field(n, 'alias')));
    else if (n.t === 'use_list') each(n, (c) => uses(c, pre, node));
    else if (n.t === 'scoped_use_list') {
      const p = field(n, 'path');
      uses(field(n, 'list'), [...pre, ...(p ? x.text(p).split('::') : [])], node);
    } else if (n.t === 'use_wildcard') {
      const [, rest] = outward([...pre, ...x.text(n).replace(/::\*$/, '').split('::')].join('::'));
      if (rest) x.f.star.push({ spec: rest, node });
    } else if (n.t === 'self') {
      if (pre.length) bind(pre.at(-1), { spec: pre.join('::'), name: null, node });
    } else if (/identifier$|crate|super/.test(n.t)) add(x.text(n));
  };

  // ---- items -----------------------------------------------------------------------------------------
  const func = (n, isMethod = Boolean(owner)) => {
    const id = field(n, 'name');
    const s = x.def(x.text(id), isMethod ? 'method' : 'func', n, id, isMethod ? owner : null);
    x.within(s, () =>
      x.scoped(() => {
        typeParams(n);
        const t = typeOf(field(n, 'return_type'));
        const isAsync = /\basync\b/.test(x.text(child(n, 'function_modifiers')));
        if (t) x.f.returns.set(`${(isMethod && owner) || ''}.${x.text(id)}`, isAsync ? { promise: t } : t);
        each(field(n, 'type_parameters') || NOTHING, body);
        for (const p of field(n, 'parameters')?.k || []) {
          if (p.t === 'self_parameter') {
            x.scope.set('self', owner);
            continue;
          }
          const ty = field(p, 'type');
          body(ty);
          pattern(field(p, 'pattern'), own(typeOf(ty)));
        }
        body(field(n, 'return_type'));
        body(child(n, 'where_clause'));
        body(field(n, 'body'));
      }),
    );
  };
  const pattern = (p, ty) => {
    if (!p) return;
    if (p.t === 'identifier') {
      // An uppercase name in a pattern is a constant or a variant, not a new variable.
      if (/^[A-Z]/.test(x.text(p))) x.want(p);
      else x.scope.set(x.text(p), ty ?? null);
    } else if (p.t === 'tuple_struct_pattern' || p.t === 'struct_pattern') {
      const t = field(p, 'type');
      if (t) body(t);
      const inner = /^(Some|Ok)$/.test(x.text(t)) ? ty && { await: ty } : null;
      p.k.forEach((c) => c !== t && pattern(c, inner));
    } else if (p.t === 'field_pattern') pattern(field(p, 'pattern') || field(p, 'name'));
    else if (p.t === 'shorthand_field_identifier') x.scope.set(x.text(p));
    else if (p.t === 'scoped_identifier') body(p);
    else if (/^(ref|mut|reference|captured)_pattern$/.test(p.t)) p.k.forEach((c) => pattern(c, ty));
    else if (/pattern$/.test(p.t)) each(p, (c) => pattern(c));
  };
  const top = (n) => {
    switch (n.t) {
      case 'function_item':
        return func(n);
      case 'function_signature_item': {
        const id = field(n, 'name');
        const s = x.def(x.text(id), 'method', n, id, owner);
        const t = typeOf(field(n, 'return_type'));
        if (t) x.f.returns.set(`${owner}.${x.text(id)}`, t);
        return x.within(s, () =>
          x.scoped(() => {
            typeParams(n);
            each(n, (c) => c !== id && c.f !== 'type_parameters' && body(c));
          }),
        );
      }
      case 'struct_item':
      case 'enum_item':
      case 'union_item':
      case 'type_item':
      case 'trait_item': {
        const id = field(n, 'name');
        const name = x.text(id);
        if (n.t === 'type_item' && owner) return each(n, (c) => c !== id && body(c)); // an associated type
        const s = x.def(name, n.t === 'trait_item' ? 'interface' : 'type', n, id);
        return x.within(s, () =>
          x.scoped(() => {
            typeParams(n);
            const b = field(n, 'body');
            if (n.t === 'trait_item') {
              const old = owner;
              owner = name;
              each(n, (c) => c !== id && c !== b && body(c));
              const bounds = child(n, 'trait_bounds');
              if (bounds) x.f.bases.set(name, bounds.k.map(last).filter(Boolean));
              each(b || NOTHING, top);
              owner = old;
              return;
            }
            for (const v of b?.k || []) {
              if (v.t === 'enum_variant') {
                const vid = field(v, 'name');
                x.member(name, x.text(vid), x.table.def(x.f, x.text(vid), 'const', v, vid, s));
              } else if (v.t === 'field_declaration')
                x.f.fieldTypes.set(`${name}.${x.text(field(v, 'name'))}`, typeOf(field(v, 'type')));
            }
            each(n, (c) => c !== id && body(c));
          }),
        );
      }
      case 'impl_item':
        return x.scoped(() => {
          typeParams(n);
          const old = owner;
          const type = field(n, 'type');
          const trait = field(n, 'trait');
          owner = last(type);
          each(field(n, 'type_parameters') || NOTHING, body);
          body(trait);
          body(type);
          if (trait && owner && last(trait)) x.f.bases.set(owner, [...(x.f.bases.get(owner) || []), last(trait)]);
          each(field(n, 'body') || NOTHING, top);
          owner = old;
        });
      case 'const_item':
      case 'static_item': {
        const id = field(n, 'name');
        const s = x.def(x.text(id), 'const', n, id, owner);
        const t = own(typeOf(field(n, 'type')));
        if (t) x.f.fieldTypes.set(`${owner || ''}.${x.text(id)}`, t);
        return x.within(s, () => each(n, (c) => c !== id && body(c)));
      }
      case 'macro_definition': {
        const id = field(n, 'name');
        x.f.top.set(`${x.text(id)}!`, x.def(x.text(id), 'macro', n, id));
        return undefined;
      }
      case 'mod_item': {
        const b = field(n, 'body');
        const id = field(n, 'name');
        if (!b) return void x.f.bind.set(x.text(id), { spec: `self::${x.text(id)}`, name: null, node: id });
        const old = owner;
        owner = null;
        x.inSpace(x.text(id), () => each(b, top));
        owner = old;
        return undefined;
      }
      case 'use_declaration':
        return uses(field(n, 'argument'), [], field(n, 'argument'));
      case 'attribute_item':
      case 'inner_attribute_item':
        return undefined;
      default:
        return body(n);
    }
  };
  const body = (n) => {
    if (!n || SKIP.has(n.t) || n.t === 'attribute_item') return undefined;
    switch (n.t) {
      case 'identifier':
        return x.use(n);
      case 'type_identifier':
        return x.text(n) === 'Self' || isParam(x.text(n)) ? undefined : x.want(n);
      case 'field_identifier':
      case 'shorthand_field_identifier':
      case 'lifetime':
      case 'type_parameters':
        return n.t === 'type_parameters' ? each(n, (p) => p.k.slice(1).forEach(body)) : undefined;
      case 'scoped_identifier':
      case 'scoped_type_identifier': {
        const p = field(n, 'path');
        const m = field(n, 'name');
        if (!p) return x.want(m);
        const written = path(p);
        if (written === 'Self') return x.want(m, { type: owner });
        const [space, rest] = outward(written);
        const here = x.space;
        x.space = space;
        if (rest) x.want(m, { ns: rest });
        else x.want(m);
        x.space = here;
        if (/^(identifier|type_identifier)$/.test(p.t) && /^[A-Z]/.test(written) && !isParam(written)) x.want(p);
        else if (/^(scoped|generic|bracketed)/.test(p.t)) body(p);
        return undefined;
      }
      case 'field_expression': {
        const v = field(n, 'value');
        const m = field(n, 'field');
        body(v);
        if (n.p.t !== 'call_expression' || n.p.k[0] !== n) return undefined;
        const t = valueType(v);
        return x.want(m, t ? { type: t } : { any: true });
      }
      case 'macro_invocation': {
        const m = field(n, 'macro');
        if (m?.t === 'identifier') x.want(m, undefined, `${x.text(m)}!`);
        return each(n, (c) => c !== m && body(c));
      }
      case 'token_tree':
        for (const c of n.k) {
          const before = x.f.src[c.s - 1];
          if (c.t === 'identifier' && before !== '.' && before !== ':') x.use(c);
          else if (c.t === 'token_tree') body(c);
        }
        return undefined;
      case 'block':
      case 'match_arm':
      case 'for_expression':
        return x.scoped(() => {
          if (n.t === 'match_arm') {
            const p = field(n, 'pattern');
            const of = valueType(field(n.p.p, 'value'));
            for (const c of p?.k || [])
              if (c.f === 'condition') body(c);
              else pattern(c, of);
            n.k.forEach((c) => c !== p && body(c));
          } else if (n.t === 'for_expression') {
            body(field(n, 'value'));
            pattern(field(n, 'pattern'));
            body(field(n, 'body'));
          } else {
            for (const c of n.k) if (c.t === 'function_item') x.scope.set(x.text(field(c, 'name')));
            each(n, (c) => (/_item$|use_declaration/.test(c.t) && !/^(function|mod)_item$/.test(c.t) ? top(c) : body(c)));
          }
        });
      case 'let_declaration': {
        const ty = field(n, 'type');
        const v = field(n, 'value');
        body(ty);
        body(v);
        body(field(n, 'alternative'));
        return pattern(field(n, 'pattern'), ty ? own(typeOf(ty)) : valueType(v));
      }
      case 'let_condition':
        body(field(n, 'value'));
        return pattern(field(n, 'pattern'), valueType(field(n, 'value')));
      case 'if_expression':
      case 'while_expression':
        return x.scoped(() => each(n, body));
      case 'closure_expression':
        return x.scoped(() => {
          for (const p of field(n, 'parameters')?.k || []) {
            body(field(p, 'type'));
            pattern(p.t === 'parameter' ? field(p, 'pattern') : p, own(typeOf(field(p, 'type'))));
          }
          body(field(n, 'body'));
        });
      case 'function_item':
        return x.scoped(() => {
          typeParams(n);
          for (const p of field(n, 'parameters')?.k || []) {
            body(field(p, 'type'));
            pattern(field(p, 'pattern'), own(typeOf(field(p, 'type'))));
          }
          body(field(n, 'return_type'));
          body(field(n, 'body'));
        });
      default:
        return each(n, body);
    }
  };
  each(root, top);
}
