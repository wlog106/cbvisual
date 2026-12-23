// Rust: modules, impls, traits.
import { field } from '../parse.js';
import { SKIP, each } from './walk.js';

export function walkRust(root, x) {
  let owner = null;
  const last = (n) => {
    if (!n) return null;
    if (n.t === 'type_identifier' || n.t === 'identifier') return x.text(n);
    const t = field(n, 'type') || field(n, 'name');
    if (t) return last(t);
    for (const c of n.k) {
      const r = last(c);
      if (r) return r;
    }
    return null;
  };
  const uses = (n, pre, node) => {
    const add = (p, alias) => {
      const seg = [...pre, ...p.split('::')].filter(Boolean);
      const nm = seg.pop();
      x.f.bind.set(alias || nm, { spec: seg.join('::') || nm, name: nm, node, full: [...seg, nm].join('::') });
    };
    if (n.t === 'use_as_clause') return add(x.text(field(n, 'path')), x.text(field(n, 'alias')));
    if (n.t === 'use_list') return each(n, (c) => uses(c, pre, node));
    if (n.t === 'scoped_use_list') {
      const p = field(n, 'path');
      return uses(field(n, 'list'), [...pre, ...(p ? x.text(p).split('::') : [])], node);
    }
    if (n.t === 'use_wildcard')
      return void x.f.star.push({ spec: [...pre, ...x.text(n).replace(/::\*$/, '').split('::')].join('::'), node });
    if (n.t === 'self') return void (pre.length && x.f.bind.set(pre[pre.length - 1], { spec: pre.join('::'), name: null, node }));
    if (/identifier$|crate|super/.test(n.t)) add(x.text(n));
  };
  const func = (n) => {
    const id = field(n, 'name'),
      s = x.def(x.text(id), owner ? 'method' : 'func', n, id, owner);
    x.within(s, () =>
      x.scoped(() => {
        for (const p of field(n, 'parameters')?.k || []) {
          if (p.t === 'self_parameter') {
            x.scope.set('self', owner);
            continue;
          }
          const ty = field(p, 'type');
          if (ty) body(ty);
          pat(field(p, 'pattern'), last(ty));
        }
        const r = field(n, 'return_type');
        if (r) body(r);
        const b = field(n, 'body');
        if (b) body(b);
      }),
    );
  };
  const pat = (p, ty) => {
    if (!p) return;
    if (p.t === 'identifier') return x.scope.set(x.text(p), ty ?? null);
    if (p.t === 'tuple_struct_pattern' || p.t === 'struct_pattern') {
      const t = field(p, 'type');
      if (t) body(t);
      return p.k.forEach((c) => c !== t && pat(c));
    }
    if (p.t === 'field_pattern') return pat(field(p, 'pattern') || field(p, 'name'));
    if (p.t === 'shorthand_field_identifier') return x.scope.set(x.text(p));
    if (p.t === 'scoped_identifier') return body(p);
    if (/pattern$/.test(p.t)) each(p, (c) => pat(c));
  };
  const ctor = (v) => {
    if (v?.t === 'call_expression') {
      const fn = field(v, 'function');
      if (fn.t === 'scoped_identifier') {
        const t = x.text(field(fn, 'path')).split('::').pop();
        if (/^[A-Z]/.test(t)) return t === 'Self' ? owner : t;
      }
    }
    if (v?.t === 'struct_expression') return last(field(v, 'name'));
    if (v?.t === 'try_expression' || v?.t === 'reference_expression') return ctor(v.k[v.k.length - 1]);
    return null;
  };
  const top = (n) => {
    switch (n.t) {
      case 'function_item':
        return func(n);
      case 'function_signature_item': {
        const id = field(n, 'name');
        return void x.def(x.text(id), 'method', n, id, owner);
      }
      case 'struct_item':
      case 'enum_item':
      case 'union_item':
      case 'type_item':
      case 'trait_item': {
        const id = field(n, 'name'),
          name = x.text(id),
          s = x.def(name, n.t === 'trait_item' ? 'interface' : 'type', n, id);
        return x.within(s, () => {
          if (n.t === 'trait_item') {
            const o = owner;
            owner = name;
            each(field(n, 'body'), top);
            owner = o;
            return;
          }
          const b = field(n, 'body');
          if (n.t === 'enum_item')
            for (const v of b?.k || [])
              if (v.t === 'enum_variant')
                x.member(
                  name,
                  x.text(field(v, 'name')),
                  x.table.def(x.f, x.text(field(v, 'name')), 'const', v, field(v, 'name'), s),
                );
          for (const f of b?.k || [])
            if (f.t === 'field_declaration') x.f.fieldTypes.set(`${name}.${x.text(field(f, 'name'))}`, last(field(f, 'type')));
          each(n, (c) => {
            if (c !== id) body(c);
          });
        });
      }
      case 'impl_item': {
        const o = owner;
        owner = last(field(n, 'type'));
        const tr = field(n, 'trait');
        if (tr) {
          body(tr);
          const l = x.f.bases.get(owner) || [];
          l.push(last(tr));
          x.f.bases.set(owner, l);
        }
        body(field(n, 'type'));
        each(field(n, 'body') || { k: [] }, top);
        owner = o;
        return;
      }
      case 'const_item':
      case 'static_item': {
        const id = field(n, 'name'),
          s = x.def(x.text(id), 'const', n, id, owner);
        return x.within(s, () =>
          each(n, (c) => {
            if (c !== id) body(c);
          }),
        );
      }
      case 'macro_definition': {
        const id = field(n, 'name');
        const s = x.def(x.text(id), 'macro', n, id);
        x.f.top.set(`${x.text(id)}!`, s);
        return;
      }
      case 'mod_item': {
        const b = field(n, 'body'),
          id = field(n, 'name');
        if (b) return each(b, top);
        return void x.f.bind.set(x.text(id), { spec: `self::${x.text(id)}`, name: null, node: id });
      }
      case 'use_declaration':
        return uses(field(n, 'argument'), [], field(n, 'argument'));
      case 'attribute_item':
      case 'inner_attribute_item':
        return;
      default:
        body(n);
    }
  };
  const body = (n) => {
    if (!n || SKIP.has(n.t) || n.t === 'attribute_item') return;
    switch (n.t) {
      case 'identifier':
        return x.use(n);
      case 'type_identifier':
        return x.text(n) === 'Self' ? undefined : x.want(n);
      case 'field_identifier':
      case 'shorthand_field_identifier':
      case 'lifetime':
        return;
      case 'scoped_identifier':
      case 'scoped_type_identifier': {
        const p = field(n, 'path'),
          m = field(n, 'name');
        if (!p) return x.want(m);
        const pt = x.text(p);
        if (pt === 'Self') return x.want(m, { type: owner });
        x.want(m, { ns: pt });
        if (p.t === 'identifier' && /^[A-Z]/.test(pt)) x.want(p);
        else if (p.t.startsWith('scoped')) body(p);
        return;
      }
      case 'field_expression': {
        const v = field(n, 'value'),
          m = field(n, 'field');
        body(v);
        if (n.p.t !== 'call_expression' || n.p.k[0] !== n) return;
        let t = v.t === 'self' ? owner : v.t === 'identifier' ? x.typeOf(x.text(v)) : null;
        if (v.t === 'field_expression' && field(v, 'value').t === 'self')
          t = x.f.fieldTypes.get(`${owner}.${x.text(field(v, 'field'))}`);
        return x.want(m, t ? { type: t } : { any: true });
      }
      case 'macro_invocation': {
        const m = field(n, 'macro');
        if (m?.t === 'identifier') x.want(m, undefined, `${x.text(m)}!`);
        return each(n, (c) => {
          if (c !== m) body(c);
        });
      }
      case 'token_tree':
        for (let i = 0; i < n.k.length; i++) {
          const c = n.k[i],
            prev = x.f.src[c.s - 1];
          if (c.t === 'identifier' && prev !== '.' && prev !== ':') x.use(c);
          else if (c.t === 'token_tree') body(c);
        }
        return;
      case 'block':
      case 'match_arm':
      case 'for_expression':
        return x.scoped(() => {
          if (n.t === 'match_arm') {
            const p = field(n, 'pattern');
            if (p) each(p, (c) => pat(c));
            return n.k.forEach((c) => c !== p && body(c));
          }
          if (n.t === 'for_expression') {
            body(field(n, 'value'));
            pat(field(n, 'pattern'));
            return body(field(n, 'body'));
          }
          each(n, (c) => (/_item$|use_declaration/.test(c.t) && c.t !== 'function_item' ? top(c) : body(c)));
        });
      case 'let_declaration': {
        const ty = field(n, 'type'),
          v = field(n, 'value');
        if (ty) body(ty);
        if (v) body(v);
        const e = field(n, 'alternative');
        if (e) body(e);
        return pat(field(n, 'pattern'), ty ? last(ty) : ctor(v));
      }
      case 'let_condition':
        body(field(n, 'value'));
        return pat(field(n, 'pattern'));
      case 'closure_expression':
        return x.scoped(() => {
          for (const p of field(n, 'parameters')?.k || [])
            pat(p.t === 'parameter' ? field(p, 'pattern') : p, last(field(p, 'type')));
          body(field(n, 'body'));
        });
      case 'function_item':
        x.scope.set(x.text(field(n, 'name')));
        return body(field(n, 'body'));
      default:
        each(n, body);
    }
  };
  each(root, top);
}
