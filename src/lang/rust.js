// Rust: modules, impls, traits, and the types that signatures and constructors tell.
import { field, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true }; // a type known not to be one of the repository
const POINTER = /^(Box|Rc|Arc|Cell|RefCell|Mutex|RwLock|Pin|Cow|MutexGuard|RwLockReadGuard|RwLockWriteGuard|Ref|RefMut)$/;
const UNWRAPS = /^(unwrap|expect|unwrap_or|unwrap_or_else|unwrap_or_default)$/;
// Traits of the standard library say nothing about where a method is written.
const LIBRARY =
  /^(Clone|Copy|Debug|Display|Default|Drop|Eq|PartialEq|Ord|PartialOrd|Hash|Hasher|BuildHasher|Send|Sync|Sized|Unpin|Fn|FnMut|FnOnce|Iterator|IntoIterator|DoubleEndedIterator|ExactSizeIterator|From|Into|TryFrom|TryInto|AsRef|AsMut|Borrow|BorrowMut|ToOwned|ToString|Deref|DerefMut|Error|Read|Write|BufRead|Seek|Future|Any)$/;
const SAME = /^(clone|as_ref|as_mut|borrow|borrow_mut|to_owned|by_ref|lock|read|write|get_mut|into_inner|deref|deref_mut)$/;

export function walkRust(root, x) {
  let owner = null; // the type of the impl or trait being read
  let block = null; // the impl being read
  let via = null; // in `impl Trait for Type`: the trait
  const [OPEN, CLOSE] = '<>'; // type parameters live in the same scopes as variables, under <T>
  const isParam = (name) => x.typeOf(OPEN + name + CLOSE) !== undefined;
  /** The trait that a type parameter has to have, if one of them can be of this repository. */
  const boundOf = (n) => (field(n, 'bounds') || NOTHING).k.map(last).find((t) => t && !LIBRARY.test(t)) || null;
  const typeParams = (n) => {
    for (const p of (field(n, 'type_parameters') || NOTHING).k) {
      const id = field(p, 'name') || (p.t === 'type_identifier' ? p : null);
      if (id) x.scope.set(OPEN + x.text(id) + CLOSE, boundOf(p));
    }
    for (const w of (child(n, 'where_clause') || NOTHING).k) {
      const of = x.text(field(w, 'left'));
      const bound = isParam(of) && boundOf(w);
      if (bound) x.scope.set(OPEN + of + CLOSE, bound);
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
        return name === 'Self' ? { self: true } : isParam(name) ? x.typeOf(OPEN + name + CLOSE) : name;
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
  const typeAt = (written) => (written === 'Self' ? owner : written);
  /** Within an impl, Self is the type itself. */
  const own = (t) => (t?.self ? owner : t?.promise?.self ? { promise: owner } : t);
  const valueType = (v) => {
    if (!v) return null;
    switch (v.t) {
      case 'self':
        return owner;
      case 'identifier': {
        const t = x.typeOf(x.text(v));
        return t === undefined ? { var: x.text(v) } : t?.use ? { var: t.use.name } : t; // a constant of the block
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
        const called = field(v, 'function');
        const fn = called.t === 'generic_function' ? field(called, 'function') : called; // f::<T>()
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
  /** The enums whose variants go by their bare names here. */
  const VARIANTS = '*';
  const variants = () => x.scope.get(VARIANTS) || [];
  const wantVariant = (n) =>
    variants().length && /^[A-Z]/.test(x.text(n)) && x.scope.get(x.text(n)) === undefined
      ? x.want(n, { types: variants() })
      : x.use(n);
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
      if (/(^|::)[A-Z]\w*$/.test(rest)) x.scope.set(VARIANTS, [...variants(), rest]); // use Kind::*
    } else if (n.t === 'self') {
      if (pre.length) bind(pre.at(-1), { spec: pre.join('::'), name: null, node });
    } else if (/identifier$|crate|super/.test(n.t)) add(x.text(n));
  };

  // ---- items -----------------------------------------------------------------------------------------
  const isUnnamed = (n) => !owner && n.p.p?.t === 'impl_item';
  const func = (n, isMethod = Boolean(owner)) => {
    const id = field(n, 'name');
    const name = x.text(id);
    // Several From<...> for one type: which `from` a call means depends on types that are not known here.
    if (isMethod && via && x.f.members.get(owner)?.has(name)) x.f.unclear.add(`${owner}.${name}`);
    // Methods of a type that has no name, such as [T], are nobody's: nothing leads to them by name.
    const s = isUnnamed(n)
      ? x.table.def(x.f, name, 'method', n, id)
      : x.def(name, isMethod ? 'method' : 'func', n, id, isMethod ? owner : null);
    if (isMethod && block) {
      const key = `${owner}.${name}`;
      x.f.impls.set(key, [...(x.f.impls.get(key) || []), { id: s, type: x.text(field(block, 'type')), s: block.s, e: block.e }]);
    }
    x.within(s, () =>
      x.scoped(() => {
        typeParams(n);
        const t = typeOf(field(n, 'return_type'));
        const isAsync = /\basync\b/.test(x.text(child(n, 'function_modifiers')));
        if (t) x.f.returns.set(`${(isMethod && owner) || ''}.${name}`, isAsync ? { promise: t } : t);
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
      if (/^[A-Z]/.test(x.text(p))) wantVariant(p);
      else x.scope.set(x.text(p), ty ?? null);
    } else if (p.t === 'tuple_struct_pattern' || p.t === 'struct_pattern') {
      const t = field(p, 'type');
      if (t?.t === 'type_identifier') wantVariant(t);
      else if (t) body(t);
      const written = t ? path(t) : '';
      let inner = null;
      if (/^(Some|Ok)$/.test(written)) inner = ty && { await: ty };
      else if (p.t === 'tuple_struct_pattern' && t?.t === 'scoped_identifier')
        inner = { in: typeAt(path(field(t, 'path') || NOTHING_AT)), field: x.text(field(t, 'name')) }; // Kind::Group(g)
      for (const c of p.k) {
        if (c === t) continue;
        const name = c.t === 'field_pattern' && field(c, 'name');
        if (name) pattern(field(c, 'pattern') || name, { in: typeAt(written), field: x.text(name) });
        else pattern(c, inner);
      }
    } else if (p.t === 'shorthand_field_identifier') x.scope.set(x.text(p), ty ?? null);
    else if (p.t === 'scoped_identifier') body(p);
    else if (/^(ref|mut|reference|captured)_pattern$/.test(p.t)) p.k.forEach((c) => pattern(c, ty));
    else if (/pattern$/.test(p.t)) each(p, (c) => pattern(c));
  };
  /** A constant of one block: two functions may well have a LIMIT each. */
  const inBlock = (n, id) => {
    const s = x.table.def(x.f, x.text(id), 'const', n, id, x.from);
    x.f.top.set(keyIn(id), s);
    x.table.syms[s].key = keyIn(id);
    const t = own(typeOf(field(n, 'type')));
    if (t) x.f.fieldTypes.set(`.${keyIn(id)}`, t);
    x.within(s, () => each(n, (c) => c !== id && body(c)));
  };
  const keyIn = (id) => `${x.text(id)}#${id.s}`;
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
        if (n.t === 'type_item' && /^(impl|trait)_item$/.test(n.p.p?.t)) return each(n, (c) => c !== id && body(c)); // an associated type
        const s = x.def(name, n.t === 'trait_item' ? 'interface' : 'type', n, id);
        if (n.t === 'type_item') x.f.sameAs.set(name, typeOf(field(n, 'type')));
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
                const held = child(v, 'ordered_field_declaration_list')?.k.filter((c) => c.f === 'type') || [];
                if (held.length === 1) x.f.fieldTypes.set(`${name}.${x.text(vid)}`, typeOf(held[0]));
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
          const old = [owner, via, block];
          const type = field(n, 'type');
          const trait = field(n, 'trait');
          owner = last(type);
          block = n;
          via = trait ? last(trait) : null;
          each(field(n, 'type_parameters') || NOTHING, body);
          body(trait);
          body(type);
          body(child(n, 'where_clause'));
          if (trait && owner && last(trait)) x.f.bases.set(owner, [...(x.f.bases.get(owner) || []), last(trait)]);
          each(field(n, 'body') || NOTHING, top);
          [owner, via, block] = old;
        });
      case 'const_item':
      case 'static_item': {
        const id = field(n, 'name');
        if (n.p.t === 'block' || isUnnamed(n)) return inBlock(n, id);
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
        return wantVariant(n);
      case 'enum_variant':
      case 'associated_type':
        return each(n, (c) => c.f !== 'name' && body(c)); // its name is not a use of whatever is called the same
      case 'struct_expression': {
        const name = field(n, 'name');
        if (name?.t === 'type_identifier' && x.text(name) !== 'Self') wantVariant(name);
        else body(name);
        return each(n, (c) => c !== name && body(c));
      }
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
        if (p.t === 'bracketed_type') {
          // <T as Trait>::name, <T>::name. What is called a type there is one of T's own.
          each(p, body);
          const of = p.k[0]?.t === 'qualified_type' ? field(p.k[0], 'alias') : p.k[0];
          const t = own(typeOf(of));
          return t && m.t === 'identifier' ? x.want(m, { type: t }) : undefined;
        }
        const written = path(p);
        if (written === 'Self') return x.want(m, { type: owner });
        if (isParam(written)) {
          const t = x.typeOf(OPEN + written + CLOSE);
          return t ? x.want(m, { type: t }) : undefined;
        }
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
        const whole = n.p.t === 'generic_function' ? n.p : n; // a.f::<T>()
        if (whole.p.t !== 'call_expression' || whole.p.k[0] !== whole) return undefined;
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
            const of = valueType(field(n.p?.p || NOTHING, 'value'));
            for (const c of p?.k || [])
              if (c.f === 'condition') body(c);
              else pattern(c, of);
            n.k.forEach((c) => c !== p && body(c));
          } else if (n.t === 'for_expression') {
            body(field(n, 'value'));
            pattern(field(n, 'pattern'));
            body(field(n, 'body'));
          } else {
            for (const c of n.k) {
              const id = field(c, 'name');
              if (c.t === 'function_item') x.scope.set(x.text(id));
              else if (/^(const|static)_item$/.test(c.t)) x.scope.set(x.text(id), { use: { name: keyIn(id) } });
            }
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
