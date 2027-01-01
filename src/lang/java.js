// Java: packages, classes, and the types of fields, locals and calls.
import { field, fields, child } from '../parse.js';
import { SKIP, each } from './walk.js';

const NOTHING = { k: [] };
const OTHER = { other: true };
const INT = { other: true, simple: 'int' };
/** What these give is the same in every library. */
const WELL_KNOWN =
  /^(size|length|hashCode|ordinal|indexOf|lastIndexOf|toString|substring|trim|toLowerCase|toUpperCase|getClass|(byte|short|int|long|float|double|boolean|char)Value)$/;

/** What the code of one file says, one kind of thing at a time. `x` keeps what it finds. */
class JavaWalk {
  constructor(x) {
    this.x = x;

    this.within = []; // the class being read, then the ones around it, by their keys
    this.nested = []; // for each of them: the classes written inside it, name -> key
    // Classes are known by their names. When a file has several nested ones called Builder, the later
    // ones get a key of their own: Builder#2.
    this.taken = new Set();
    [this.OPEN, this.CLOSE] = '<>';

    this.inInterface = false;
    this.unnamed = []; // what the nameless classes build on that one is in
    this.known = new WeakMap(); // node -> what it gives
    this.calls = new WeakMap();
  }
  run(root) {
    this.outermost = new Set(root.k.filter((n) => this.isClass(n)).map((n) => this.x.text(field(n, 'name'))));
    for (const n of root.k) {
      if (n.t === 'import_declaration') {
        const p = n.k.find((c) => /identifier$/.test(c.t));
        const spec = this.x.text(p);
        if (child(n, 'asterisk')) this.x.f.star.push({ spec, node: p, all: true });
        else this.x.f.bind.set(spec.split('.').pop(), { spec, name: spec.split('.').pop(), node: p });
      } else if (this.isClass(n)) this.klass(n);
      else if (n.t !== 'package_declaration') this.body(n);
    }
  }

  keyFor(name) {
    // The plain name is for a class that stands in no other one, wherever in the file that may be.
    let key = name;
    if (this.outermost.has(name)) this.taken.add(name);
    for (let i = 2; this.taken.has(key); i++) key = `${name}#${i}`;
    this.taken.add(key);
    return key;
  }

  isClass(n) {
    return /^(class|interface|enum|record|annotation_type)_declaration$/.test(n.t);
  }

  /** A class by its simple name: one written around here, one that a base class has, or one of another file. */
  named(name) {
    const own = this.nested.find((m) => m.has(name))?.get(name);
    if (own) return this.unnamed.length ? { near: name, of: this.unnamed, or: own } : own;
    return this.within.length ? { near: name, of: this.around() } : name;
  }
  /** The classes that one is in: the same list for as long as they are the same, for what is asked of it is kept by it. */
  around() {
    const [unnamed, within] = this.asked || [];
    if (unnamed !== this.unnamed || within !== this.within)
      this.asked = [this.unnamed, this.within, [...this.unnamed, ...this.within]];
    return this.asked[2];
  }

  /** private, public, protected, or '': for the package. Annotations may have such a word among their text. */
  seenBy(n) {
    const words = this.x.text(child(n, 'modifiers')).replace(/"[^"]*"/g, '');
    return /\b(private|public|protected)\b/.exec(words)?.[0] ?? '';
  }

  /** Draw an arrow for the name of a class. */
  wantClass(n, isSure = true) {
    const t = this.named(this.x.text(n));
    if (typeof t === 'string') this.x.want(n, undefined, t);
    else this.x.want(n, { types: this.around(), unnamed: this.unnamed, isClass: isSure });
  }
  // type parameters live in the same scopes as variables, under <T>
  param(name) {
    return this.OPEN + name + this.CLOSE;
  }

  /** Is this a type parameter, or a class that is written inside a method? */
  isParam(n) {
    return this.x.typeOf(this.param(this.x.text(n))) !== undefined;
  }

  typeOf(n) {
    if (!n) return null;
    switch (n.t) {
      case 'type_identifier':
        return this.x.text(n) === 'var'
          ? null
          : (this.x.typeOf(this.param(this.x.text(n))) ?? (this.isParam(n) ? null : this.named(this.x.text(n))));
      case 'scoped_type_identifier':
        return this.x.text(n);
      case 'generic_type':
      case 'annotated_type':
        return this.typeOf(n.k.find((c) => /type/.test(c.t) && c.t !== 'type_arguments'));
      case 'integral_type':
      case 'floating_point_type':
      case 'boolean_type':
        return { other: true, simple: this.x.text(n) };
      case 'array_type':
        return { other: true, array: this.x.text(n).replace(/\s|<.*>/g, '') };
      default:
        return OTHER;
    }
  }

  /** The types of what a call is given, to tell methods of one name apart. */
  given(list) {
    return (list || NOTHING).k.filter((c) => !SKIP.has(c.t) || /literal/.test(c.t)).map((v) => this.givenType(v));
  }
  givenType(v) {
    if (!this.known.has(v)) this.known.set(v, this.givenType1(v)); // long chains are asked for again and again
    return this.known.get(v);
  }
  givenType1(v) {
    const text = this.x.text(v);
    if (v.t === 'parenthesized_expression') return this.givenType(v.k[0]);
    if (v.t === 'string_literal' || v.t === 'text_block') return 'String';
    if (v.t === 'class_literal') return 'Class';
    if (/_integer_literal$/.test(v.t)) return { other: true, simple: /l$/i.test(text) ? 'long' : 'int' };
    if (/_floating_point_literal$/.test(v.t)) return { other: true, simple: /f$/i.test(text) ? 'float' : 'double' };
    if (/^(true|false|instanceof_expression)$/.test(v.t)) return { other: true, simple: 'boolean' };
    if (v.t === 'character_literal') return { other: true, simple: 'char' };
    if (/^(lambda_expression|method_reference)$/.test(v.t)) return { other: true, isFunction: true };
    if (v.t === 'array_creation_expression') {
      const made = this.x.text(field(v, 'type')).replace(/\s|<.*>/g, '');
      return { other: true, array: made + '[]'.repeat((/^[^{]*/.exec(text)[0].match(/\[/g) || []).length) };
    }
    if (v.t === 'null_literal') return OTHER;
    if (v.t === 'ternary_expression') return this.eitherOf(field(v, 'consequence'), field(v, 'alternative'));
    if (v.t === 'unary_expression' && text[0] === '!') return { other: true, simple: 'boolean' };
    if (v.t === 'binary_expression') return this.ofOperator(v, text);
    if (v.t === 'field_access' && /\.\s*length$/.test(text) && this.valueType(field(v, 'object'))?.array) return INT;
    // A name alone is a constant here and no class, be it one that a base has.
    if (v.t === 'identifier' && this.x.typeOf(text) === undefined && !this.ownField(text))
      return this.within.length ? { in: this.within[0], field: text } : null;
    const type = this.valueType(v);
    if (v.t !== 'method_invocation') return type;
    const name = this.x.text(field(v, 'name'));
    const on = field(v, 'object');
    return WELL_KNOWN.test(name) && (on || name === 'toString')
      ? { known: type, said: name, on: on && this.givenType(on) }
      : type;
  }
  /** `isOn ? a : b`, where null can be of any type. */
  eitherOf(a, b) {
    const both = [a, b].filter((v) => v.t !== 'null_literal').map((v) => this.givenType(v));
    return both.length < 2 ? (both[0] ? { orNull: both[0] } : OTHER) : { either: both };
  }
  ofOperator(v, text) {
    const sides = [this.givenType(field(v, 'left')), this.givenType(field(v, 'right'))];
    const between = text.slice(field(v, 'left').e - v.s, field(v, 'right').s - v.s).replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    if (/[<>=!]=|&&|\|\||^[^<>]*[<>][^<>]*$/.test(between)) return { other: true, simple: 'boolean' };
    if (/\+/.test(between) && sides.includes('String')) return 'String';
    return sides.every((t) => t?.simple === 'int') ? INT : null;
  }

  /** The class around here that has a field of this name. */
  ownField(name) {
    return this.within.find((c) => this.x.f.fieldTypes.has(`${c}.${name}`));
  }
  /** The type of a field of `own`, unless a class that one is in, inside of that, has one of this name from a base. */
  heldNearer(own, name) {
    const inner = this.within.slice(0, this.within.indexOf(own)).filter((c) => this.x.f.bases.get(c)?.length);
    const type = this.x.f.fieldTypes.get(`${own}.${name}`);
    const inInner = inner.reduceRight((or, c) => ({ in: c, field: name, or }), type);
    return this.unnamed.reduceRight((or, c) => ({ in: c, field: name, or, isAbove: true }), inInner);
  }
  /** int[] a, and int a[]: the type of what a declarator declares. */
  typeWith(type, d) {
    return field(d, 'dimensions') ? { other: true, array: `${this.x.text(type).replace(/\s|<.*>/g, '')}[]` } : this.typeOf(type);
  }

  valueType(v) {
    if (!v) return null;
    switch (v.t) {
      case 'this':
        return this.x.typeOf('this') ?? this.within[0];
      case 'super':
        return this.x.typeOf('super') ?? ((this.x.f.bases.get(this.within[0]) || [])[0] || OTHER);
      case 'identifier': {
        const name = this.x.text(v);
        const t = this.x.typeOf(name);
        if (t !== undefined) return t;
        const own = this.ownField(name);
        return own
          ? this.heldNearer(own, name)
          : /^[A-Z$]/.test(name)
            ? this.named(name)
            : this.within.length
              ? { in: this.within[0], field: name }
              : null;
      }
      case 'object_creation_expression':
      case 'cast_expression':
        return this.typeOf(field(v, 'type'));
      case 'method_invocation': {
        const o = field(v, 'object');
        if (this.calls.has(v)) return this.calls.get(v);
        const t = o ? this.valueType(o) : this.within[0];
        const call = t && { call: { in: t, field: this.x.text(field(v, 'name')), given: this.given(field(v, 'arguments')) } };
        this.calls.set(v, call);
        return call;
      }
      case 'field_access': {
        const t = this.valueType(field(v, 'object'));
        if (field(v, 'field')?.t === 'this') return t; // Outer.this
        return t && { in: t, field: this.x.text(field(v, 'field')) };
      }
      case 'parenthesized_expression':
        return this.valueType(v.k[0]);
      case 'string_literal':
      case 'lambda_expression':
      case 'array_creation_expression':
        return OTHER;
      default:
        return null;
    }
  }

  typeParams(n) {
    const all = field(n, 'type_parameters') || NOTHING;
    each(all, (p) => this.x.scope.set(this.param(this.x.text(p.k.find((c) => c.t === 'type_identifier')))));
    each(all, (p) => each(p, (c) => c.t === 'type_bound' && this.body(c))); // <T extends Closure<?>>
  }

  klass(n) {
    const id = field(n, 'name');
    const name = this.nested.length ? this.nested[0].get(this.x.text(id)) : this.x.text(id);
    const isInterface = /^(interface|annotation_type)_declaration$/.test(n.t);
    const s = this.x.def(this.x.text(id), isInterface ? 'interface' : 'class', n, id, this.within[0] || null);
    this.x.f.top.set(name, s);
    this.x.table.syms[s].key = name;
    const how = this.seenBy(n);
    if (how === 'private') this.x.f.privates.add(name);
    else if (!how && !this.inInterface) this.x.f.forPackage.add(name);
    const members = (field(n, 'body') || NOTHING).k.flatMap((m) => (m.t === 'enum_body_declarations' ? m.k : [m]));
    const inside = new Map(
      members
        .filter((c) => this.isClass(c))
        .map((m) => [this.x.text(field(m, 'name')), this.keyFor(this.x.text(field(m, 'name')))]),
    );
    const bases = [];
    const form = {
      enum_declaration: ['Enum', 'Comparable', 'Serializable', 'Constable'],
      record_declaration: ['Record'],
      annotation_type_declaration: ['Annotation'],
    }[n.t];
    if (form) this.x.f.forms.set(name, form);
    const outer = this.within;
    const collect = (q) => {
      for (const k of q.k) {
        const type = k.t === 'generic_type' ? k.k[0] : k;
        if (type.t === 'scoped_type_identifier') bases.push(this.x.text(type));
        else if (type.t === 'type_identifier') {
          bases.push(this.nested.find((m) => m.has(this.x.text(type)))?.get(this.x.text(type)) || this.x.text(type));
          this.x.f.baseIn.set(this.x.text(type), [...(this.x.f.baseIn.get(this.x.text(type)) || []), ...outer]);
        } else collect(k);
      }
    };
    for (const c of n.k) if (/^(superclass|super_interfaces|extends_interfaces)$/.test(c.t)) collect(c);
    this.x.f.bases.set(name, bases);
    const old = [this.within, this.nested, this.inInterface];
    this.x.within(s, () =>
      this.x.scoped(() => {
        this.typeParams(n);
        this.within = [name, ...this.within];
        this.nested = [inside, ...this.nested];
        this.inInterface = isInterface;
        for (const c of n.k) if (c.f !== 'body' && c !== id) this.body(c);
        for (const p of n.t === 'record_declaration' ? field(n, 'parameters')?.k || [] : []) {
          this.x.f.fieldTypes.set(`${name}.${this.x.text(field(p, 'name'))}`, this.typeOf(field(p, 'type')));
          this.x.f.returns.set(`${name}.${this.x.text(field(p, 'name'))}`, this.typeOf(field(p, 'type')));
        }
        for (const m of members) {
          if (/^(field|constant)_declaration$/.test(m.t))
            for (const d of fields(m, 'declarator'))
              this.x.f.fieldTypes.set(`${name}.${this.x.text(field(d, 'name'))}`, this.typeWith(field(m, 'type'), d));
          if (m.t === 'field_declaration' && this.seenBy(m) === 'private')
            for (const d of fields(m, 'declarator')) this.x.f.privates.add(`${name}.${this.x.text(field(d, 'name'))}`);
          if (m.t === 'enum_constant') this.x.f.fieldTypes.set(`${name}.${this.x.text(field(m, 'name'))}`, name);
          if (m.t === 'method_declaration') this.gives(m, name);
        }
        for (const m of members) this.member(m, name, s);
      }),
    );
    [this.within, this.nested, this.inInterface] = old;
  }

  /** What the methods of a name return: OTHER where they differ. */
  gives(m, owner) {
    const own = (field(m, 'type_parameters') || NOTHING).k.map((p) => this.x.text(p.k.find((c) => c.t === 'type_identifier')));
    const type = field(m, 'type');
    const made = own.includes(this.x.text(type)) ? null : this.typeOf(type);
    const { returns } = this.x.f;
    const key = `${owner}.${this.x.text(field(m, 'name'))}`;
    const isSame = !returns.has(key) || JSON.stringify(returns.get(key)) === JSON.stringify(made);
    returns.set(key, isSame ? made : OTHER);
  }

  constant(m, id, owner, s) {
    const made = this.x.table.def(this.x.f, this.x.text(id), 'const', m, id, s);
    this.x.member(owner, this.x.text(id), made);
    return made;
  }

  member(m, owner, s) {
    if (this.isClass(m)) this.klass(m);
    else if (/^(method|constructor|compact_constructor)_declaration$/.test(m.t)) this.method(m, owner);
    else if (m.t === 'enum_constant') {
      const id = field(m, 'name');
      this.constant(m, id, owner, s);
      each(m, (c) => c !== id && this.body(c));
    } else if (/^(field|constant)_declaration$/.test(m.t)) {
      this.body(child(m, 'modifiers'));
      this.body(field(m, 'type'));
      const fixed =
        this.inInterface ||
        (/\bstatic\b/.test(this.x.text(child(m, 'modifiers'))) && /\bfinal\b/.test(this.x.text(child(m, 'modifiers'))));
      for (const d of fields(m, 'declarator')) {
        if (fixed) {
          const made = this.constant(m, field(d, 'name'), owner, s);
          const type = field(m, 'type');
          if (!/^(integral|boolean|floating_point)_type$/.test(type.t) && this.x.text(type) !== 'String')
            this.x.f.objects.add(made);
        }
        this.body(field(d, 'value'));
      }
    } else this.body(m);
  }

  method(m, owner) {
    const id = field(m, 'name');
    const s = this.x.def(this.x.text(id), 'method', m, id, owner);
    const list = field(m, 'parameters')?.k || [];
    const open = list.some((p) => p.t === 'spread_parameter');
    const one = this.x.overload(owner, this.x.text(id), s, open ? list.length - 1 : list.length, open ? Infinity : list.length);
    one.types = [];
    one.bounds = []; // of parameters whose type is one of the method itself: <T extends Foo>
    const nameOf = (p) => p.k.find((c) => c.t === 'type_identifier');
    const own = new Map(
      (field(m, 'type_parameters') || NOTHING).k.map((p) => [this.x.text(nameOf(p)), `<${this.x.text(child(p, 'type_bound'))}>`]),
    );
    one.isPrivate = this.seenBy(m) === 'private';
    this.x.within(s, () =>
      this.x.scoped(() => {
        this.typeParams(m);
        this.body(child(m, 'modifiers'));
        this.body(field(m, 'type'));
        if (field(m, 'type')) this.x.f.gives.set(s, this.typeOf(field(m, 'type')));
        for (const p of list) {
          const spread = p.t === 'spread_parameter';
          const ty = field(p, 'type') || p.k.find((c) => /type/.test(c.t));
          this.body(child(p, 'modifiers'));
          this.body(ty);
          const name = field(p, 'name') || field(child(p, 'variable_declarator') || NOTHING, 'name');
          const type = this.typeWith(ty, p);
          one.types.push(type);
          one.bounds.push(own.get(this.x.text(ty)));
          if (name) this.x.scope.set(this.x.text(name), spread ? OTHER : type);
        }
        this.body(child(m, 'throws'));
        this.body(field(m, 'body'));
      }),
    );
  }

  /**
   * The body of a class that is written inside a method, with a name or without one. It is not on the
   * map, but what it declares hides what the class around has under the same names.
   */
  unlisted(n, base) {
    const old = this.unnamed;
    if (base && !base.other) this.unnamed = [base, ...old];
    this.x.scoped(() => {
      this.x.scope.set('this', OTHER);
      this.x.scope.set('super', base || OTHER);
      for (const p of field(n.p, 'parameters')?.k || [])
        if (field(p, 'name')) this.x.scope.set(`${this.x.text(field(p, 'name'))}()`, OTHER);
      for (const m of n.k) {
        if (m.t === 'method_declaration') this.x.scope.set(`${this.x.text(field(m, 'name'))}()`, OTHER);
        else if (this.isClass(m)) this.x.scope.set(this.param(this.x.text(field(m, 'name'))), OTHER);
        for (const d of m.t === 'field_declaration' ? fields(m, 'declarator') : [])
          this.x.scope.set(this.x.text(field(d, 'name')), this.typeWith(field(m, 'type'), d));
      }
      each(n, (c) => this.body(c));
    });
    this.unnamed = old;
  }

  body(n) {
    if (!n || SKIP.has(n.t)) return undefined;
    switch (n.t) {
      case 'type_identifier':
        return this.x.text(n) === 'var' || this.isParam(n) ? undefined : this.wantClass(n);
      case 'scoped_type_identifier': {
        const [head, ...rest] = n.k;
        this.body(head);
        const last = rest.at(-1);
        return (
          last &&
          this.x.want(last, {
            ns: this.x
              .text(n)
              .slice(0, last.s - n.s)
              .replace(/\.\s*$/, ''),
          })
        );
      }
      case 'identifier': {
        const name = this.x.text(n);
        if (this.x.typeOf(name) !== undefined) return undefined;
        if (!this.within.length) return this.x.want(n);
        return /^([A-Z][a-z]|\$)/.test(name) ? this.wantClass(n, false) : this.x.want(n, { types: this.within });
      }
      case 'method_invocation':
        return this.invocation(n);
      case 'field_access': {
        const o = field(n, 'object');
        this.body(o);
        const t = this.valueType(o);
        return t ? this.x.want(field(n, 'field'), { type: t }) : undefined;
      }
      case 'method_reference': {
        const [o, m] = n.k;
        this.body(o);
        const t = m && (o.t === 'identifier' ? this.valueType(o) : this.typeOf(o));
        return t && m.t === 'identifier' ? this.x.want(m, { type: t }, `${this.x.text(m)}()`) : undefined;
      }
      case 'local_variable_declaration': {
        const ty = field(n, 'type');
        this.body(ty);
        for (const d of fields(n, 'declarator')) {
          const v = field(d, 'value');
          this.body(v);
          this.x.scope.set(this.x.text(field(d, 'name')), this.typeWith(ty, d) || this.valueType(v));
        }
        return undefined;
      }
      case 'block':
      case 'for_statement':
      case 'switch_block':
      case 'switch_block_statement_group':
      case 'switch_rule':
        return this.x.scoped(() => each(n, (c) => this.body(c)));
      case 'enhanced_for_statement':
        return this.x.scoped(() => {
          this.body(field(n, 'type'));
          this.body(field(n, 'value'));
          this.x.scope.set(this.x.text(field(n, 'name')), this.typeOf(field(n, 'type')));
          this.body(field(n, 'body'));
        });
      case 'instanceof_expression':
      case 'type_pattern':
      case 'record_pattern_component':
        return this.componentOf(n);
      case 'resource': {
        const name = field(n, 'name');
        this.body(field(n, 'type'));
        this.body(field(n, 'value'));
        if (name) this.x.scope.set(this.x.text(name), this.typeOf(field(n, 'type')) || this.valueType(field(n, 'value')));
        return undefined;
      }
      case 'try_with_resources_statement':
        return this.x.scoped(() => each(n, (c) => this.body(c)));
      case 'lambda_expression':
        return this.x.scoped(() => {
          const p = field(n, 'parameters');
          if (p?.t === 'identifier') this.x.scope.set(this.x.text(p));
          for (const q of (p || NOTHING).k) {
            this.body(field(q, 'type'));
            this.x.scope.set(this.x.text(q.t === 'identifier' ? q : field(q, 'name')), this.typeOf(field(q, 'type')));
          }
          this.body(field(n, 'body'));
        });
      case 'catch_clause':
        return this.x.scoped(() => {
          const p = child(n, 'catch_formal_parameter');
          if (p) this.x.scope.set(this.x.text(field(p, 'name')));
          each(n, (c) => (c === p ? each(c, (d) => d.f !== 'name' && this.body(d)) : this.body(c)));
        });
      case 'explicit_constructor_invocation': {
        const at = field(n, 'constructor');
        const args = this.given(field(n, 'arguments'));
        if (at && !field(n, 'object')) this.x.want(at, { made: this.valueType(at) }, this.x.text(at), args.length, args);
        return this.body(field(n, 'arguments'));
      }
      case 'switch_label':
        return this.labelOf(n);
      case 'labeled_statement':
        return each({ k: n.k.slice(1) }, (c) => this.body(c));
      case 'break_statement':
      case 'continue_statement':
        return undefined;
      case 'element_value_pair':
        return this.body(field(n, 'value'));
      case 'annotation':
      case 'marker_annotation':
        if (field(n, 'name')?.t === 'identifier') this.wantClass(field(n, 'name'));
        return each(n, (c) => c.f !== 'name' && this.body(c));
      case 'class_declaration':
      case 'record_declaration':
      case 'interface_declaration':
      case 'enum_declaration':
        this.x.scope.set(this.x.text(field(n, 'name')));
        this.x.scope.set(this.param(this.x.text(field(n, 'name'))), OTHER);
        return this.x.scoped(() => {
          this.typeParams(n);
          each(
            n,
            (c) =>
              c.f !== 'name' && (c.f === 'body' ? this.unlisted(c, this.typeOf(child(n, 'superclass')?.k[0])) : this.body(c)),
          );
        });
      case 'object_creation_expression': {
        const own = child(n, 'class_body');
        return each(n, (c) => (c === own ? this.unlisted(c, this.typeOf(field(n, 'type'))) : this.body(c)));
      }
      case 'method_declaration': // of an anonymous class
        return this.x.scoped(() => {
          this.typeParams(n);
          for (const p of field(n, 'parameters')?.k || [])
            if (field(p, 'name')) this.x.scope.set(this.x.text(field(p, 'name')), this.typeOf(field(p, 'type')));
          each(n, (c) => c.f !== 'name' && this.body(c));
        });
      case 'formal_parameter':
        return this.body(field(n, 'type'));
      default:
        return each(n, (c) => this.body(c));
    }
  }
  labelOf(n) {
    // case RED: a constant of the type that is being switched on
    let s = n.p;
    while (s && s.t !== 'switch_expression') s = s.p;
    const of = this.valueType(field(s || NOTHING, 'condition'));
    return each(n, (c) =>
      c.t === 'identifier' ? this.x.want(c, { types: [...(of ? [of] : []), ...this.within], isLabel: true }) : this.body(c),
    );
  }
  componentOf(n) {
    // x instanceof Foo foo
    each(n, (c) => c.f !== 'name' && this.body(c));
    const name = field(n, 'name') || (n.t !== 'instanceof_expression' && n.k.find((c) => c.t === 'identifier'));
    if (name) this.x.scope.set(this.x.text(name), this.typeOf(field(n, 'right') || n.k.find((c) => /type/.test(c.t))));
    return undefined;
  }
  declares(body, name) {
    return Boolean(body?.k.some((m) => m.t === 'method_declaration' && this.x.text(field(m, 'name')) === name));
  }
  invocation(n) {
    const o = field(n, 'object');
    const m = field(n, 'name');
    const args = this.given(field(n, 'arguments'));
    const call = `${this.x.text(m)}()`;
    this.body(field(n, 'type_arguments')); // Collections.<Foo>emptyList()
    if (!o && this.x.typeOf(call) !== undefined) return this.body(field(n, 'arguments')); // of an anonymous class
    if (o?.t === 'object_creation_expression' && this.declares(child(o, 'class_body'), this.x.text(m))) {
      this.body(o);
      return this.body(field(n, 'arguments')); // new Base() { void go() {} }.go()
    }
    const base = this.x.typeOf('super');
    if (!o) this.x.want(m, { types: base ? [base, ...this.within] : this.within }, call, args.length, args);
    else {
      this.body(o);
      const t = this.valueType(o);
      this.x.want(m, t ? { type: t } : { any: true }, call, args.length, args);
    }
    return this.body(field(n, 'arguments'));
  }
}

// a type known not to be a class of the repository

export function walkJava(root, x) {
  return new JavaWalk(x).run(root);
}
