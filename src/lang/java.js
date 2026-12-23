// Java: packages, classes, fields.
import { field, fields, child } from '../parse.js';
import { SKIP, each } from './walk.js';

export function walkJava(root, x) {
  let cls = null;
  const ty = (n) => {
    if (!n) return null;
    if (n.t === 'type_identifier') return x.text(n);
    if (n.t === 'generic_type' || n.t === 'array_type') return ty(n.k[0]);
    if (n.t === 'scoped_type_identifier') return ty(n.k[n.k.length - 1]);
    return null;
  };
  const decl = (n) => {
    const t = field(n, 'type');
    body(t);
    for (const d of fields(n, 'declarator')) {
      const v = field(d, 'value');
      if (v) body(v);
      const vt = x.text(t) === 'var' && v?.t === 'object_creation_expression' ? ty(field(v, 'type')) : ty(t);
      x.scope.set(x.text(field(d, 'name')), vt);
    }
  };
  const klass = (n) => {
    const id = field(n, 'name'),
      name = x.text(id),
      outer = cls;
    const s = x.def(name, n.t === 'interface_declaration' ? 'interface' : 'class', n, id);
    const bases = [];
    for (const c of n.k)
      if (/^(superclass|super_interfaces|extends_interfaces)$/.test(c.t))
        (function go(q) {
          for (const k of q.k)
            if (k.t === 'type_identifier') bases.push(x.text(k));
            else go(k);
        })(c);
    x.f.bases.set(name, bases);
    x.within(s, () => {
      cls = name;
      for (const c of n.k) if (c.f !== 'body' && c !== id) body(c);
      const members = (field(n, 'body')?.k || []).flatMap((m) => (m.t === 'enum_body_declarations' ? m.k : [m]));
      for (const m of members)
        if (m.t === 'field_declaration')
          for (const d of fields(m, 'declarator'))
            x.f.fieldTypes.set(`${name}.${x.text(field(d, 'name'))}`, ty(field(m, 'type')));
      for (const m of members) {
        if (/^(class|interface|enum|record)_declaration$/.test(m.t)) {
          klass(m);
          cls = name;
        } else if (m.t === 'method_declaration' || m.t === 'constructor_declaration') {
          const mi = field(m, 'name'),
            ms = x.def(x.text(mi), 'method', m, mi, name);
          x.within(ms, () =>
            x.scoped(() => {
              const r = field(m, 'type');
              if (r) body(r);
              for (const p of field(m, 'parameters')?.k || []) {
                body(field(p, 'type'));
                const pn = field(p, 'name');
                if (pn) x.scope.set(x.text(pn), ty(field(p, 'type')));
              }
              body(field(m, 'body'));
            }),
          );
        } else if (m.t === 'enum_constant') {
          const mi = field(m, 'name');
          x.member(name, x.text(mi), x.table.def(x.f, x.text(mi), 'const', m, mi, s));
          each(m, (c) => {
            if (c !== mi) body(c);
          });
        } else if (m.t === 'field_declaration') {
          body(field(m, 'type'));
          for (const d of fields(m, 'declarator')) {
            const v = field(d, 'value');
            if (v) body(v);
          }
        } else body(m);
      }
      cls = outer;
    });
  };
  const body = (n) => {
    if (!n || SKIP.has(n.t)) return;
    switch (n.t) {
      case 'type_identifier':
        return x.want(n);
      case 'identifier':
        return x.use(n);
      case 'method_invocation': {
        const o = field(n, 'object'),
          m = field(n, 'name');
        if (!o) x.want(m, { type: cls });
        else {
          const nm = o.t === 'identifier' ? x.text(o) : null;
          if (o.t !== 'this') body(o);
          let t = o.t === 'this' ? cls : nm ? x.typeOf(nm) : o.t === 'object_creation_expression' ? ty(field(o, 'type')) : null;
          if (nm && t === undefined) t = x.f.fieldTypes.get(`${cls}.${nm}`) ?? (/^[A-Z]/.test(nm) ? nm : null);
          if (o.t === 'field_access' && field(o, 'object').t === 'this')
            t = x.f.fieldTypes.get(`${cls}.${x.text(field(o, 'field'))}`);
          x.want(m, t ? { type: t } : { any: true });
        }
        return body(field(n, 'arguments'));
      }
      case 'field_access': {
        const o = field(n, 'object');
        body(o);
        if (o.t === 'identifier' && /^[A-Z]/.test(x.text(o))) x.want(field(n, 'field'), { type: x.text(o) });
        return;
      }
      case 'local_variable_declaration':
        return decl(n);
      case 'block':
      case 'for_statement':
      case 'switch_block':
        return x.scoped(() => each(n, body));
      case 'enhanced_for_statement':
        return x.scoped(() => {
          body(field(n, 'type'));
          body(field(n, 'value'));
          x.scope.set(x.text(field(n, 'name')), ty(field(n, 'type')));
          body(field(n, 'body'));
        });
      case 'lambda_expression':
        return x.scoped(() => {
          const p = field(n, 'parameters');
          if (p?.t === 'identifier') x.scope.set(x.text(p));
          else for (const q of p?.k || []) x.scope.set(x.text(q.t === 'identifier' ? q : field(q, 'name')));
          body(field(n, 'body'));
        });
      case 'catch_clause':
        return x.scoped(() => {
          const p = child(n, 'catch_formal_parameter');
          if (p) x.scope.set(x.text(field(p, 'name')));
          each(n, body);
        });
      case 'method_reference':
      case 'annotation':
      case 'marker_annotation':
        return each(n, (c) => c.t !== 'identifier' && body(c));
      default:
        each(n, body);
    }
  };
  for (const n of root.k) {
    if (n.t === 'import_declaration') {
      const p = child(n, 'scoped_identifier');
      if (!p) continue;
      const spec = x.text(p),
        nm = spec.split('.').pop();
      if (!child(n, 'asterisk')) x.f.bind.set(nm, { spec, name: nm, node: p });
      continue;
    }
    if (/^(class|interface|enum|record|annotation_type)_declaration$/.test(n.t)) klass(n);
    else if (n.t !== 'package_declaration') body(n);
  }
}
