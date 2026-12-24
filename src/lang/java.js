// Java: packages, classes, and the types of fields, locals and calls.
import { field, fields, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true }; // a type known not to be a class of the repository

export function walkJava(root, x) {
  let within = []; // the class being read, then the ones around it, by their keys
  let nested = []; // for each of them: the classes written inside it, name -> key
  // Classes are known by their names. When a file has several nested ones called Builder, the later
  // ones get a key of their own: Builder#2.
  const taken = new Set();
  const keyFor = (name) => {
    let key = name;
    for (let i = 2; taken.has(key); i++) key = `${name}#${i}`;
    taken.add(key);
    return key;
  };
  const isClass = (n) => /^(class|interface|enum|record|annotation_type)_declaration$/.test(n.t);
  /** A class by its simple name: one written around here, one that a base class has, or one of another file. */
  const named = (name) => nested.find((m) => m.has(name))?.get(name) || (within.length ? { near: name, of: within } : name);
  /** Draw an arrow for the name of a class. */
  const wantClass = (n, isSure = true) => {
    const t = named(x.text(n));
    if (typeof t === 'string') x.want(n, undefined, t);
    else x.want(n, { types: within, isClass: isSure });
  };
  const [OPEN, CLOSE] = '<>'; // type parameters live in the same scopes as variables, under <T>
  const param = (name) => OPEN + name + CLOSE;

  /** Is this a type parameter, or a class that is written inside a method? */
  const isParam = (n) => x.typeOf(param(x.text(n))) !== undefined;

  const typeOf = (n) => {
    if (!n) return null;
    switch (n.t) {
      case 'type_identifier':
        return x.text(n) === 'var' ? null : (x.typeOf(param(x.text(n))) ?? (isParam(n) ? null : named(x.text(n))));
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
        return x.typeOf('this') ?? within[0];
      case 'super':
        return x.typeOf('super') ?? ((x.f.bases.get(within[0]) || [])[0] || OTHER);
      case 'identifier': {
        const name = x.text(v);
        const t = x.typeOf(name);
        if (t !== undefined) return t;
        const own = within.find((c) => x.f.fieldTypes.has(`${c}.${name}`));
        return own
          ? x.f.fieldTypes.get(`${own}.${name}`)
          : /^[A-Z]/.test(name)
            ? named(name)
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
        if (field(v, 'field')?.t === 'this') return t; // Outer.this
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
  const typeParams = (n) => {
    const all = field(n, 'type_parameters') || NOTHING;
    each(all, (p) => x.scope.set(param(x.text(p.k.find((c) => c.t === 'type_identifier')))));
    each(all, (p) => each(p, (c) => c.t === 'type_bound' && body(c))); // <T extends Closure<?>>
  };

  let inInterface = false;
  const klass = (n) => {
    const id = field(n, 'name');
    const name = nested.length ? nested[0].get(x.text(id)) : keyFor(x.text(id));
    const isInterface = /^(interface|annotation_type)_declaration$/.test(n.t);
    const s = x.def(x.text(id), isInterface ? 'interface' : 'class', n, id, within[0] || null);
    x.f.top.set(name, s);
    x.table.syms[s].key = name;
    const members = (field(n, 'body') || NOTHING).k.flatMap((m) => (m.t === 'enum_body_declarations' ? m.k : [m]));
    const inside = new Map(members.filter(isClass).map((m) => [x.text(field(m, 'name')), keyFor(x.text(field(m, 'name')))]));
    const bases = [];
    const collect = (q) => {
      for (const k of q.k) {
        const type = k.t === 'generic_type' ? k.k[0] : k;
        if (type.t === 'scoped_type_identifier') bases.push(x.text(type));
        else if (type.t === 'type_identifier')
          bases.push(nested.find((m) => m.has(x.text(type)))?.get(x.text(type)) || x.text(type));
        else collect(k);
      }
    };
    for (const c of n.k) if (/^(superclass|super_interfaces|extends_interfaces)$/.test(c.t)) collect(c);
    x.f.bases.set(name, bases);
    const old = [within, nested, inInterface];
    x.within(s, () =>
      x.scoped(() => {
        typeParams(n);
        within = [name, ...within];
        nested = [inside, ...nested];
        inInterface = isInterface;
        for (const c of n.k) if (c.f !== 'body' && c !== id) body(c);
        for (const p of n.t === 'record_declaration' ? field(n, 'parameters')?.k || [] : []) {
          x.f.fieldTypes.set(`${name}.${x.text(field(p, 'name'))}`, typeOf(field(p, 'type')));
          x.f.returns.set(`${name}.${x.text(field(p, 'name'))}`, typeOf(field(p, 'type')));
        }
        for (const m of members) {
          if (/^(field|constant)_declaration$/.test(m.t))
            for (const d of fields(m, 'declarator'))
              x.f.fieldTypes.set(`${name}.${x.text(field(d, 'name'))}`, typeOf(field(m, 'type')));
          if (m.t === 'method_declaration') x.f.returns.set(`${name}.${x.text(field(m, 'name'))}`, typeOf(field(m, 'type')));
        }
        for (const m of members) member(m, name, s);
      }),
    );
    [within, nested, inInterface] = old;
  };
  const constant = (m, id, owner, s) => {
    const made = x.table.def(x.f, x.text(id), 'const', m, id, s);
    x.member(owner, x.text(id), made);
    return made;
  };
  const member = (m, owner, s) => {
    if (isClass(m)) klass(m);
    else if (/^(method|constructor|compact_constructor)_declaration$/.test(m.t)) method(m, owner);
    else if (m.t === 'enum_constant') {
      const id = field(m, 'name');
      constant(m, id, owner, s);
      each(m, (c) => c !== id && body(c));
    } else if (/^(field|constant)_declaration$/.test(m.t)) {
      body(child(m, 'modifiers'));
      body(field(m, 'type'));
      const fixed =
        inInterface || (/\bstatic\b/.test(x.text(child(m, 'modifiers'))) && /\bfinal\b/.test(x.text(child(m, 'modifiers'))));
      for (const d of fields(m, 'declarator')) {
        if (fixed) {
          const made = constant(m, field(d, 'name'), owner, s);
          const type = field(m, 'type');
          if (!/^(integral|boolean|floating_point)_type$/.test(type.t) && x.text(type) !== 'String') x.f.objects.add(made);
        }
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
        body(child(m, 'modifiers'));
        body(field(m, 'type'));
        for (const p of list) {
          const spread = p.t === 'spread_parameter';
          const ty = field(p, 'type') || p.k.find((c) => /type/.test(c.t));
          body(child(p, 'modifiers'));
          body(ty);
          const name = field(p, 'name') || field(child(p, 'variable_declarator') || NOTHING, 'name');
          if (name) x.scope.set(x.text(name), spread ? OTHER : typeOf(ty));
        }
        body(child(m, 'throws'));
        body(field(m, 'body'));
      }),
    );
  };

  /**
   * The body of a class that is written inside a method, with a name or without one. It is not on the
   * map, but what it declares hides what the class around has under the same names.
   */
  const unlisted = (n, base) =>
    x.scoped(() => {
      x.scope.set('this', OTHER);
      x.scope.set('super', base || OTHER);
      for (const p of field(n.p, 'parameters')?.k || [])
        if (field(p, 'name')) x.scope.set(`${x.text(field(p, 'name'))}()`, OTHER);
      for (const m of n.k) {
        if (m.t === 'method_declaration') x.scope.set(`${x.text(field(m, 'name'))}()`, OTHER);
        else if (isClass(m)) x.scope.set(param(x.text(field(m, 'name'))), OTHER);
        for (const d of m.t === 'field_declaration' ? fields(m, 'declarator') : [])
          x.scope.set(x.text(field(d, 'name')), typeOf(field(m, 'type')));
      }
      each(n, body);
    });
  const body = (n) => {
    if (!n || SKIP.has(n.t)) return undefined;
    switch (n.t) {
      case 'type_identifier':
        return x.text(n) === 'var' || isParam(n) ? undefined : wantClass(n);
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
        if (!within.length) return x.want(n);
        return /^[A-Z][a-z]/.test(name) ? wantClass(n, false) : x.want(n, { types: within });
      }
      case 'method_invocation': {
        const o = field(n, 'object');
        const m = field(n, 'name');
        const args = (field(n, 'arguments') || NOTHING).k.filter((c) => !SKIP.has(c.t) || /literal/.test(c.t)).length;
        const call = `${x.text(m)}()`;
        body(field(n, 'type_arguments')); // Collections.<Foo>emptyList()
        if (!o && x.typeOf(call) !== undefined) return body(field(n, 'arguments')); // of an anonymous class
        const base = x.typeOf('super');
        if (!o) x.want(m, { types: base ? [base, ...within] : within }, call, args);
        else {
          body(o);
          const t = valueType(o);
          x.want(m, t ? { type: t } : { any: true }, call, args);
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
        return t && m.t === 'identifier' ? x.want(m, { type: t }, `${x.text(m)}()`) : undefined;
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
      case 'explicit_constructor_invocation': {
        const at = field(n, 'constructor');
        const args = (field(n, 'arguments') || NOTHING).k.filter((c) => !/comment/.test(c.t)).length;
        if (at && !field(n, 'object')) x.want(at, { made: valueType(at) }, x.text(at), args);
        return body(field(n, 'arguments'));
      }
      case 'switch_label': {
        // case RED: a constant of the type that is being switched on
        let s = n.p;
        while (s && s.t !== 'switch_expression') s = s.p;
        const of = valueType(field(s || NOTHING, 'condition'));
        return each(n, (c) =>
          c.t === 'identifier' ? x.want(c, { types: [...(of ? [of] : []), ...within], isLabel: true }) : body(c),
        );
      }
      case 'labeled_statement':
        return each({ k: n.k.slice(1) }, body);
      case 'break_statement':
      case 'continue_statement':
        return undefined;
      case 'element_value_pair':
        return body(field(n, 'value'));
      case 'annotation':
      case 'marker_annotation':
        if (field(n, 'name')?.t === 'identifier') wantClass(field(n, 'name'));
        return each(n, (c) => c.f !== 'name' && body(c));
      case 'class_declaration':
      case 'record_declaration':
      case 'interface_declaration':
      case 'enum_declaration':
        x.scope.set(x.text(field(n, 'name')));
        x.scope.set(param(x.text(field(n, 'name'))), OTHER);
        return x.scoped(() => {
          typeParams(n);
          each(n, (c) => c.f !== 'name' && (c.f === 'body' ? unlisted(c, typeOf(child(n, 'superclass')?.k[0])) : body(c)));
        });
      case 'object_creation_expression': {
        const own = child(n, 'class_body');
        return each(n, (c) => (c === own ? unlisted(c, typeOf(field(n, 'type'))) : body(c)));
      }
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
    } else if (isClass(n)) klass(n);
    else if (n.t !== 'package_declaration') body(n);
  }
}
