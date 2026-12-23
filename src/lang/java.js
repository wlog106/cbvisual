// Java: packages, classes, and the types of fields, locals and calls.
import { field, fields, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true }; // a type known not to be a class of the repository

export function walkJava(root, x) {
  let within = []; // the class being read, then the ones around it
  const [OPEN, CLOSE] = '<>'; // type parameters live in the same scopes as variables, under <T>
  const param = (name) => OPEN + name + CLOSE;

  const typeOf = (n) => {
    if (!n) return null;
    switch (n.t) {
      case 'type_identifier':
        return x.text(n) === 'var' || x.typeOf(param(x.text(n))) !== undefined ? null : x.text(n);
      case 'scoped_type_identifier':
        return x.text(n);
      case 'generic_type':
      case 'annotated_type':
        return typeOf(n.k.find((c) => /type/.test(c.t) && c.t !== 'type_arguments'));
      default:
        return OTHER;
    }
  };
  const valueType = (v) => {
    if (!v) return null;
    switch (v.t) {
      case 'this':
        return within[0];
      case 'super':
        return (x.f.bases.get(within[0]) || [])[0] || OTHER;
      case 'identifier': {
        const name = x.text(v);
        const t = x.typeOf(name);
        if (t !== undefined) return t;
        const own = within.find((c) => x.f.fieldTypes.has(`${c}.${name}`));
        return own
          ? x.f.fieldTypes.get(`${own}.${name}`)
          : /^[A-Z]/.test(name)
            ? name
            : within.length
              ? { in: within[0], field: name }
              : null;
      }
      case 'object_creation_expression':
      case 'cast_expression':
        return typeOf(field(v, 'type'));
      case 'method_invocation': {
        const o = field(v, 'object');
        const t = o ? valueType(o) : within[0];
        return t && { call: { in: t, field: x.text(field(v, 'name')) } };
      }
      case 'field_access': {
        const t = valueType(field(v, 'object'));
        return t && { in: t, field: x.text(field(v, 'field')) };
      }
      case 'parenthesized_expression':
        return valueType(v.k[0]);
      case 'string_literal':
      case 'lambda_expression':
      case 'array_creation_expression':
        return OTHER;
      default:
        return null;
    }
  };
  const typeParams = (n) =>
    each(field(n, 'type_parameters') || NOTHING, (p) => x.scope.set(param(x.text(p.k.find((c) => c.t === 'type_identifier')))));

  const klass = (n) => {
    const id = field(n, 'name');
    const name = x.text(id);
    const outer = within[0] || null;
    const s = x.def(name, /^(interface|annotation_type)_declaration$/.test(n.t) ? 'interface' : 'class', n, id, outer);
    if (outer && !x.f.top.has(name)) x.f.top.set(name, s);
    const bases = [];
    const collect = (q) => {
      for (const k of q.k) {
        if (/^(type|scoped_type)_identifier$/.test(k.t)) bases.push(x.text(k));
        else if (k.t === 'generic_type') bases.push(x.text(k.k[0]));
        else collect(k);
      }
    };
    for (const c of n.k) if (/^(superclass|super_interfaces|extends_interfaces)$/.test(c.t)) collect(c);
    x.f.bases.set(name, bases);
    const old = within;
    x.within(s, () =>
      x.scoped(() => {
        typeParams(n);
        within = [name, ...old];
        for (const c of n.k) if (c.f !== 'body' && c !== id) body(c);
        const members = (field(n, 'body') || NOTHING).k.flatMap((m) => (m.t === 'enum_body_declarations' ? m.k : [m]));
        for (const m of members) {
          if (m.t === 'field_declaration')
            for (const d of fields(m, 'declarator'))
              x.f.fieldTypes.set(`${name}.${x.text(field(d, 'name'))}`, typeOf(field(m, 'type')));
          if (m.t === 'method_declaration') x.f.returns.set(`${name}.${x.text(field(m, 'name'))}`, typeOf(field(m, 'type')));
        }
        for (const m of members) member(m, name, s);
      }),
    );
    within = old;
  };
  const constant = (m, id, owner, s) => x.member(owner, x.text(id), x.table.def(x.f, x.text(id), 'const', m, id, s));
  const member = (m, owner, s) => {
    if (/^(class|interface|enum|record|annotation_type)_declaration$/.test(m.t)) klass(m);
    else if (/^(method|constructor|compact_constructor)_declaration$/.test(m.t)) method(m, owner);
    else if (m.t === 'enum_constant') {
      const id = field(m, 'name');
      constant(m, id, owner, s);
      each(m, (c) => c !== id && body(c));
    } else if (m.t === 'field_declaration') {
      body(field(m, 'type'));
      const fixed = /\bstatic\b/.test(x.text(child(m, 'modifiers'))) && /\bfinal\b/.test(x.text(child(m, 'modifiers')));
      for (const d of fields(m, 'declarator')) {
        if (fixed) constant(m, field(d, 'name'), owner, s);
        body(field(d, 'value'));
      }
    } else body(m);
  };
  const method = (m, owner) => {
    const id = field(m, 'name');
    const s = x.def(x.text(id), 'method', m, id, owner);
    const list = field(m, 'parameters')?.k || [];
    const open = list.some((p) => p.t === 'spread_parameter');
    x.overload(owner, x.text(id), s, open ? list.length - 1 : list.length, open ? Infinity : list.length);
    x.within(s, () =>
      x.scoped(() => {
        typeParams(m);
        body(field(m, 'type'));
        for (const p of list) {
          const spread = p.t === 'spread_parameter';
          const ty = field(p, 'type') || p.k.find((c) => /type/.test(c.t));
          body(ty);
          const name = field(p, 'name') || field(child(p, 'variable_declarator') || NOTHING, 'name');
          if (name) x.scope.set(x.text(name), spread ? OTHER : typeOf(ty));
        }
        body(child(m, 'throws'));
        body(field(m, 'body'));
      }),
    );
  };

  const body = (n) => {
    if (!n || SKIP.has(n.t)) return undefined;
    switch (n.t) {
      case 'type_identifier':
        return x.text(n) === 'var' || x.typeOf(param(x.text(n))) !== undefined ? undefined : x.want(n);
      case 'scoped_type_identifier': {
        const [head, ...rest] = n.k;
        body(head);
        const last = rest.at(-1);
        return (
          last &&
          x.want(last, {
            ns: x
              .text(n)
              .slice(0, last.s - n.s)
              .replace(/\.\s*$/, ''),
          })
        );
      }
      case 'identifier': {
        const name = x.text(n);
        if (x.typeOf(name) !== undefined) return undefined;
        return /^[A-Z][a-z]/.test(name) || !within.length ? x.want(n) : x.want(n, { types: within });
      }
      case 'method_invocation': {
        const o = field(n, 'object');
        const m = field(n, 'name');
        const args = (field(n, 'arguments') || NOTHING).k.filter((c) => !SKIP.has(c.t) || /literal/.test(c.t)).length;
        if (!o) x.want(m, { types: within }, undefined, args);
        else {
          body(o);
          const t = valueType(o);
          x.want(m, t ? { type: t } : { any: true }, undefined, args);
        }
        return body(field(n, 'arguments'));
      }
      case 'field_access': {
        const o = field(n, 'object');
        body(o);
        const t = valueType(o);
        return t ? x.want(field(n, 'field'), { type: t }) : undefined;
      }
      case 'method_reference': {
        const [o, m] = n.k;
        body(o);
        const t = m && (o.t === 'identifier' ? valueType(o) : typeOf(o));
        return t && m.t === 'identifier' ? x.want(m, { type: t }) : undefined;
      }
      case 'local_variable_declaration': {
        const ty = field(n, 'type');
        body(ty);
        for (const d of fields(n, 'declarator')) {
          const v = field(d, 'value');
          body(v);
          x.scope.set(x.text(field(d, 'name')), typeOf(ty) || valueType(v));
        }
        return undefined;
      }
      case 'block':
      case 'for_statement':
      case 'switch_block':
      case 'switch_block_statement_group':
      case 'switch_rule':
        return x.scoped(() => each(n, body));
      case 'enhanced_for_statement':
        return x.scoped(() => {
          body(field(n, 'type'));
          body(field(n, 'value'));
          x.scope.set(x.text(field(n, 'name')), typeOf(field(n, 'type')));
          body(field(n, 'body'));
        });
      case 'instanceof_expression':
      case 'type_pattern':
      case 'record_pattern_component': {
        // x instanceof Foo foo
        each(n, (c) => c.f !== 'name' && body(c));
        const name = field(n, 'name') || (n.t !== 'instanceof_expression' && n.k.find((c) => c.t === 'identifier'));
        if (name) x.scope.set(x.text(name), typeOf(field(n, 'right') || n.k.find((c) => /type/.test(c.t))));
        return undefined;
      }
      case 'resource': {
        const name = field(n, 'name');
        body(field(n, 'type'));
        body(field(n, 'value'));
        if (name) x.scope.set(x.text(name), typeOf(field(n, 'type')) || valueType(field(n, 'value')));
        return undefined;
      }
      case 'try_with_resources_statement':
        return x.scoped(() => each(n, body));
      case 'lambda_expression':
        return x.scoped(() => {
          const p = field(n, 'parameters');
          if (p?.t === 'identifier') x.scope.set(x.text(p));
          for (const q of (p || NOTHING).k) {
            body(field(q, 'type'));
            x.scope.set(x.text(q.t === 'identifier' ? q : field(q, 'name')), typeOf(field(q, 'type')));
          }
          body(field(n, 'body'));
        });
      case 'catch_clause':
        return x.scoped(() => {
          const p = child(n, 'catch_formal_parameter');
          if (p) x.scope.set(x.text(field(p, 'name')));
          each(n, (c) => (c === p ? each(c, (d) => d.f !== 'name' && body(d)) : body(c)));
        });
      case 'labeled_statement':
        return each({ k: n.k.slice(1) }, body);
      case 'break_statement':
      case 'continue_statement':
        return undefined;
      case 'element_value_pair':
        return body(field(n, 'value'));
      case 'annotation':
      case 'marker_annotation':
        if (field(n, 'name')?.t === 'identifier') x.want(field(n, 'name'));
        return each(n, (c) => c.f !== 'name' && body(c));
      case 'class_declaration':
      case 'record_declaration':
      case 'interface_declaration':
      case 'enum_declaration':
        x.scope.set(x.text(field(n, 'name')));
        return each(n, (c) => c.f !== 'name' && body(c));
      case 'method_declaration': // of an anonymous class
        return x.scoped(() => {
          typeParams(n);
          for (const p of field(n, 'parameters')?.k || [])
            if (field(p, 'name')) x.scope.set(x.text(field(p, 'name')), typeOf(field(p, 'type')));
          each(n, (c) => c.f !== 'name' && body(c));
        });
      case 'formal_parameter':
        return body(field(n, 'type'));
      default:
        return each(n, body);
    }
  };
  for (const n of root.k) {
    if (n.t === 'import_declaration') {
      const p = n.k.find((c) => /identifier$/.test(c.t));
      const spec = x.text(p);
      if (child(n, 'asterisk')) x.f.star.push({ spec, node: p, all: true });
      else x.f.bind.set(spec.split('.').pop(), { spec, name: spec.split('.').pop(), node: p });
    } else if (/^(class|interface|enum|record|annotation_type)_declaration$/.test(n.t)) klass(n);
    else if (n.t !== 'package_declaration') body(n);
  }
}
