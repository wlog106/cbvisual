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

/** What the code of one file says, one kind of thing at a time. `x` keeps what it finds. */
class RustWalk {
  constructor(x) {
    this.x = x;

    this.owner = null; // the type of the impl or trait being read
    this.block = null; // the impl being read
    this.via = null; // in `impl Trait for Type`: the trait
    [this.OPEN, this.CLOSE] = '<>';
    this.NOTHING_AT = { s: 0, e: 0 };
    /** The enums whose variants go by their bare names here. */
    this.VARIANTS = '*';
  }
  run(root) {
    each(root, (c) => this.top(c));
  }
  // type parameters live in the same scopes as variables, under <T>
  isParam(name) {
    return this.x.typeOf(this.OPEN + name + this.CLOSE) !== undefined;
  }

  /** The trait that a type parameter has to have, if one of them can be of this repository. */
  boundOf(n) {
    return (field(n, 'bounds') || NOTHING).k.map((c) => this.last(c)).find((t) => t && !LIBRARY.test(t)) || null;
  }

  typeParams(n) {
    for (const p of (field(n, 'type_parameters') || NOTHING).k) {
      const id = field(p, 'name') || (p.t === 'type_identifier' ? p : null);
      if (id) this.x.scope.set(this.OPEN + this.x.text(id) + this.CLOSE, this.boundOf(p));
    }
    for (const w of (child(n, 'where_clause') || NOTHING).k) {
      const of = this.x.text(field(w, 'left'));
      const bound = this.isParam(of) && this.boundOf(w);
      if (bound) this.x.scope.set(this.OPEN + of + this.CLOSE, bound);
    }
  }

  /** A path without type arguments: Vec::<T>::new is Vec::new. */
  path(n) {
    return this.x
      .text(n)
      .replace(/::<[^<>]*(<[^<>]*>[^<>]*)*>|<[^<>]*(<[^<>]*>[^<>]*)*>/g, '')
      .replace(/\s+/g, '');
  }

  typeOf(n) {
    if (!n) return null;
    switch (n.t) {
      case 'type_identifier': {
        const name = this.x.text(n);
        return name === 'Self' ? { self: true } : this.isParam(name) ? this.x.typeOf(this.OPEN + name + this.CLOSE) : name;
      }
      case 'scoped_type_identifier':
        return this.path(n);
      case 'reference_type':
      case 'pointer_type':
        return this.typeOf(field(n, 'type'));
      case 'generic_type': {
        const name = this.path(field(n, 'type')).split('::').pop();
        const first = (field(n, 'type_arguments') || NOTHING).k.find((c) => c.t !== 'lifetime');
        if (POINTER.test(name)) return this.typeOf(first);
        return name === 'Option' || name === 'Result' ? { promise: this.typeOf(first) } : this.typeOf(field(n, 'type'));
      }
      case 'dynamic_type':
      case 'abstract_type':
        return this.typeOf(field(n, 'trait'));
      default:
        return OTHER;
    }
  }

  typeAt(written) {
    return written === 'Self' ? this.owner : written;
  }

  /** Within an impl, Self is the type itself. */
  own(t) {
    return t?.self ? this.owner : t?.promise?.self ? { promise: this.owner } : t;
  }

  valueType(v) {
    if (!v) return null;
    switch (v.t) {
      case 'self':
        return this.owner;
      case 'identifier': {
        const t = this.x.typeOf(this.x.text(v));
        return t === undefined ? { var: this.x.text(v) } : t?.use ? { var: t.use.name } : t; // a constant of the block
      }
      case 'field_expression': {
        const t = this.valueType(field(v, 'value'));
        return t && { in: t, field: this.x.text(field(v, 'field')) };
      }
      case 'struct_expression':
        return this.own(this.typeOf(field(v, 'name')));
      case 'reference_expression':
      case 'parenthesized_expression':
      case 'unary_expression':
        return this.valueType(v.k.at(-1));
      case 'try_expression':
      case 'await_expression': {
        const t = this.valueType(v.k[0]);
        return t && { await: t };
      }
      case 'type_cast_expression':
        return this.own(this.typeOf(field(v, 'type')));
      case 'call_expression': {
        const called = field(v, 'function');
        const fn = called.t === 'generic_function' ? field(called, 'function') : called; // f::<T>()
        if (fn.t === 'identifier') return this.x.typeOf(this.x.text(fn)) === undefined ? { call: this.x.text(fn) } : null;
        if (fn.t === 'scoped_identifier') {
          const type = this.path(field(fn, 'path') || this.NOTHING_AT);
          const name = this.x.text(field(fn, 'name'));
          if (/^(Some|Ok)$/.test(name)) return null;
          if (/(^|::)[A-Z]\w*$/.test(type)) return { call: { in: type === 'Self' ? this.owner : type, field: name } };
          return { call: this.path(fn) };
        }
        if (fn.t !== 'field_expression') return null;
        const t = this.valueType(field(fn, 'value'));
        const name = this.x.text(field(fn, 'field'));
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
  }

  variants() {
    return this.x.scope.get(this.VARIANTS) || [];
  }

  wantVariant(n) {
    return this.variants().length && /^[A-Z]/.test(this.x.text(n)) && this.x.scope.get(this.x.text(n)) === undefined
      ? this.x.want(n, { types: this.variants() })
      : this.x.use(n);
  }

  last(n) {
    const t = this.own(this.typeOf(n));
    return typeof t === 'string' ? t.split('::').pop() : null;
  }

  // ---- use -------------------------------------------------------------------------------------------
  /** Inside `mod x { }` a leading `super` leads to the file itself. Returns [module, rest of the path]. */
  outward(p) {
    let { space } = this.x;
    while (space && /^(super|self)(::|$)/.test(p)) {
      if (p.startsWith('super')) space = space.up;
      p = p.replace(/^(super|self)(::)?/, '');
    }
    return [space, p];
  }

  bind(name, what) {
    if (!this.x.space || !this.x.f.bind.has(name)) this.x.f.bind.set(name, what);
  }

  uses(n, pre, node) {
    const add = (p, alias) => {
      const [, rest] = this.outward([...pre, ...p.split('::')].filter(Boolean).join('::'));
      const seg = rest.split('::').filter(Boolean);
      const name = seg.pop();
      if (!name || (!seg.length && this.x.space)) return; // use super::name: the file knows it already
      this.bind(alias || name, { spec: seg.join('::') || name, name, node });
    };
    if (n.t === 'use_as_clause') add(this.x.text(field(n, 'path')), this.x.text(field(n, 'alias')));
    else if (n.t === 'use_list') each(n, (c) => this.uses(c, pre, node));
    else if (n.t === 'scoped_use_list') {
      const p = field(n, 'path');
      this.uses(field(n, 'list'), [...pre, ...(p ? this.x.text(p).split('::') : [])], node);
    } else if (n.t === 'use_wildcard') {
      const [, rest] = this.outward([...pre, ...this.x.text(n).replace(/::\*$/, '').split('::')].join('::'));
      if (rest) this.x.f.star.push({ spec: rest, node });
      if (/(^|::)[A-Z]\w*$/.test(rest)) this.x.scope.set(this.VARIANTS, [...this.variants(), rest]); // use Kind::*
    } else if (n.t === 'self') {
      if (pre.length) this.bind(pre.at(-1), { spec: pre.join('::'), name: null, node });
    } else if (/identifier$|crate|super/.test(n.t)) add(this.x.text(n));
  }

  // ---- items -----------------------------------------------------------------------------------------
  isUnnamed(n) {
    return !this.owner && n.p.p?.t === 'impl_item';
  }

  func(n, isMethod = Boolean(this.owner)) {
    const id = field(n, 'name');
    const name = this.x.text(id);
    // Several From<...> for one type: which `from` a call means depends on types that are not known here.
    if (isMethod && this.via && this.x.f.members.get(this.owner)?.has(name)) this.x.f.unclear.add(`${this.owner}.${name}`);
    // Methods of a type that has no name, such as [T], are nobody's: nothing leads to them by name.
    const s = this.isUnnamed(n)
      ? this.x.table.def(this.x.f, name, 'method', n, id)
      : this.x.def(name, isMethod ? 'method' : 'func', n, id, isMethod ? this.owner : null);
    if (isMethod && this.block) {
      const key = `${this.owner}.${name}`;
      this.x.f.impls.set(key, [
        ...(this.x.f.impls.get(key) || []),
        { id: s, type: this.x.text(field(this.block, 'type')), s: this.block.s, e: this.block.e },
      ]);
    }
    this.x.within(s, () =>
      this.x.scoped(() => {
        this.typeParams(n);
        const t = this.typeOf(field(n, 'return_type'));
        const isAsync = /\basync\b/.test(this.x.text(child(n, 'function_modifiers')));
        if (t) this.x.f.returns.set(`${(isMethod && this.owner) || ''}.${name}`, isAsync ? { promise: t } : t);
        each(field(n, 'type_parameters') || NOTHING, (c) => this.body(c));
        for (const p of field(n, 'parameters')?.k || []) {
          if (p.t === 'self_parameter') {
            this.x.scope.set('self', this.owner);
            continue;
          }
          const ty = field(p, 'type');
          this.body(ty);
          this.pattern(field(p, 'pattern'), this.own(this.typeOf(ty)));
        }
        this.body(field(n, 'return_type'));
        this.body(child(n, 'where_clause'));
        this.body(field(n, 'body'));
      }),
    );
  }

  pattern(p, ty) {
    if (!p) return;
    if (p.t === 'identifier') {
      // An uppercase name in a pattern is a constant or a variant, not a new variable.
      if (/^[A-Z]/.test(this.x.text(p))) this.wantVariant(p);
      else this.x.scope.set(this.x.text(p), ty ?? null);
    } else if (p.t === 'tuple_struct_pattern' || p.t === 'struct_pattern') {
      const t = field(p, 'type');
      if (t?.t === 'type_identifier') this.wantVariant(t);
      else if (t) this.body(t);
      const written = t ? this.path(t) : '';
      let inner = null;
      if (/^(Some|Ok)$/.test(written)) inner = ty && { await: ty };
      else if (p.t === 'tuple_struct_pattern' && t?.t === 'scoped_identifier')
        inner = { in: this.typeAt(this.path(field(t, 'path') || this.NOTHING_AT)), field: this.x.text(field(t, 'name')) }; // Kind::Group(g)
      for (const c of p.k) {
        if (c === t) continue;
        const name = c.t === 'field_pattern' && field(c, 'name');
        if (name) this.pattern(field(c, 'pattern') || name, { in: this.typeAt(written), field: this.x.text(name) });
        else this.pattern(c, inner);
      }
    } else if (p.t === 'shorthand_field_identifier') this.x.scope.set(this.x.text(p), ty ?? null);
    else if (p.t === 'scoped_identifier') this.body(p);
    else if (/^(ref|mut|reference|captured)_pattern$/.test(p.t)) p.k.forEach((c) => this.pattern(c, ty));
    else if (/pattern$/.test(p.t)) each(p, (c) => this.pattern(c));
  }

  /** A constant of one block: two functions may well have a LIMIT each. */
  inBlock(n, id) {
    const s = this.x.table.def(this.x.f, this.x.text(id), 'const', n, id, this.x.from);
    this.x.f.top.set(this.keyIn(id), s);
    this.x.table.syms[s].key = this.keyIn(id);
    const t = this.own(this.typeOf(field(n, 'type')));
    if (t) this.x.f.fieldTypes.set(`.${this.keyIn(id)}`, t);
    this.x.within(s, () => each(n, (c) => c !== id && this.body(c)));
  }

  keyIn(id) {
    return `${this.x.text(id)}#${id.s}`;
  }

  top(n) {
    switch (n.t) {
      case 'function_item':
        return this.func(n);
      case 'function_signature_item': {
        const id = field(n, 'name');
        const s = this.x.def(this.x.text(id), 'method', n, id, this.owner);
        const t = this.typeOf(field(n, 'return_type'));
        if (t) this.x.f.returns.set(`${this.owner}.${this.x.text(id)}`, t);
        return this.x.within(s, () =>
          this.x.scoped(() => {
            this.typeParams(n);
            each(n, (c) => c !== id && c.f !== 'type_parameters' && this.body(c));
          }),
        );
      }
      case 'struct_item':
      case 'enum_item':
      case 'union_item':
      case 'type_item':
      case 'trait_item': {
        const id = field(n, 'name');
        const name = this.x.text(id);
        if (n.t === 'type_item' && /^(impl|trait)_item$/.test(n.p.p?.t)) return each(n, (c) => c !== id && this.body(c)); // an associated type
        const s = this.x.def(name, n.t === 'trait_item' ? 'interface' : 'type', n, id);
        if (n.t === 'type_item') this.x.f.sameAs.set(name, this.typeOf(field(n, 'type')));
        return this.x.within(s, () =>
          this.x.scoped(() => {
            this.typeParams(n);
            const b = field(n, 'body');
            if (n.t === 'trait_item') {
              const old = this.owner;
              this.owner = name;
              each(n, (c) => c !== id && c !== b && this.body(c));
              const bounds = child(n, 'trait_bounds');
              if (bounds) this.x.f.bases.set(name, bounds.k.map((c) => this.last(c)).filter(Boolean));
              each(b || NOTHING, (c) => this.top(c));
              this.owner = old;
              return;
            }
            for (const v of b?.k || []) {
              if (v.t === 'enum_variant') {
                const vid = field(v, 'name');
                this.x.member(name, this.x.text(vid), this.x.table.def(this.x.f, this.x.text(vid), 'const', v, vid, s));
                const held = child(v, 'ordered_field_declaration_list')?.k.filter((c) => c.f === 'type') || [];
                if (held.length === 1) this.x.f.fieldTypes.set(`${name}.${this.x.text(vid)}`, this.typeOf(held[0]));
              } else if (v.t === 'field_declaration')
                this.x.f.fieldTypes.set(`${name}.${this.x.text(field(v, 'name'))}`, this.typeOf(field(v, 'type')));
            }
            each(n, (c) => c !== id && this.body(c));
          }),
        );
      }
      case 'impl_item':
        return this.x.scoped(() => {
          this.typeParams(n);
          const old = [this.owner, this.via, this.block];
          const type = field(n, 'type');
          const trait = field(n, 'trait');
          this.owner = this.last(type);
          this.block = n;
          this.via = trait ? this.last(trait) : null;
          each(field(n, 'type_parameters') || NOTHING, (c) => this.body(c));
          this.body(trait);
          this.body(type);
          this.body(child(n, 'where_clause'));
          if (trait && this.owner && this.last(trait))
            this.x.f.bases.set(this.owner, [...(this.x.f.bases.get(this.owner) || []), this.last(trait)]);
          each(field(n, 'body') || NOTHING, (c) => this.top(c));
          [this.owner, this.via, this.block] = old;
        });
      case 'const_item':
      case 'static_item': {
        const id = field(n, 'name');
        if (n.p.t === 'block' || this.isUnnamed(n)) return this.inBlock(n, id);
        const s = this.x.def(this.x.text(id), 'const', n, id, this.owner);
        const t = this.own(this.typeOf(field(n, 'type')));
        if (t) this.x.f.fieldTypes.set(`${this.owner || ''}.${this.x.text(id)}`, t);
        return this.x.within(s, () => each(n, (c) => c !== id && this.body(c)));
      }
      case 'macro_definition': {
        const id = field(n, 'name');
        this.x.f.top.set(`${this.x.text(id)}!`, this.x.def(this.x.text(id), 'macro', n, id));
        return undefined;
      }
      case 'mod_item': {
        const b = field(n, 'body');
        const id = field(n, 'name');
        if (!b) return void this.x.f.bind.set(this.x.text(id), { spec: `self::${this.x.text(id)}`, name: null, node: id });
        const old = this.owner;
        this.owner = null;
        this.x.inSpace(this.x.text(id), () => each(b, (c) => this.top(c)));
        this.owner = old;
        return undefined;
      }
      case 'use_declaration':
        return this.uses(field(n, 'argument'), [], field(n, 'argument'));
      case 'attribute_item':
      case 'inner_attribute_item':
        return undefined;
      default:
        return this.body(n);
    }
  }

  body(n) {
    if (!n || SKIP.has(n.t) || n.t === 'attribute_item') return undefined;
    switch (n.t) {
      case 'identifier':
        return this.wantVariant(n);
      case 'enum_variant':
      case 'associated_type':
        return each(n, (c) => c.f !== 'name' && this.body(c)); // its name is not a use of whatever is called the same
      case 'struct_expression': {
        const name = field(n, 'name');
        if (name?.t === 'type_identifier' && this.x.text(name) !== 'Self') this.wantVariant(name);
        else this.body(name);
        return each(n, (c) => c !== name && this.body(c));
      }
      case 'type_identifier':
        return this.x.text(n) === 'Self' || this.isParam(this.x.text(n)) ? undefined : this.x.want(n);
      case 'field_identifier':
      case 'shorthand_field_identifier':
      case 'lifetime':
      case 'type_parameters':
        return n.t === 'type_parameters' ? each(n, (p) => p.k.slice(1).forEach((c) => this.body(c))) : undefined;
      case 'scoped_identifier':
      case 'scoped_type_identifier': {
        const p = field(n, 'path');
        const m = field(n, 'name');
        if (!p) return this.x.want(m);
        if (p.t === 'bracketed_type') {
          // <T as Trait>::name, <T>::name. What is called a type there is one of T's own.
          each(p, (c) => this.body(c));
          const of = p.k[0]?.t === 'qualified_type' ? field(p.k[0], 'alias') : p.k[0];
          const t = this.own(this.typeOf(of));
          return t && m.t === 'identifier' ? this.x.want(m, { type: t }) : undefined;
        }
        const written = this.path(p);
        if (written === 'Self') return this.x.want(m, { type: this.owner });
        if (this.isParam(written)) {
          const t = this.x.typeOf(this.OPEN + written + this.CLOSE);
          return t ? this.x.want(m, { type: t }) : undefined;
        }
        const [space, rest] = this.outward(written);
        const here = this.x.space;
        this.x.space = space;
        if (rest) this.x.want(m, { ns: rest });
        else this.x.want(m);
        this.x.space = here;
        if (/^(identifier|type_identifier)$/.test(p.t) && /^[A-Z]/.test(written) && !this.isParam(written)) this.x.want(p);
        else if (/^(scoped|generic|bracketed)/.test(p.t)) this.body(p);
        return undefined;
      }
      case 'field_expression': {
        const v = field(n, 'value');
        const m = field(n, 'field');
        this.body(v);
        const whole = n.p.t === 'generic_function' ? n.p : n; // a.f::<T>()
        if (whole.p.t !== 'call_expression' || whole.p.k[0] !== whole) return undefined;
        const t = this.valueType(v);
        return this.x.want(m, t ? { type: t } : { any: true });
      }
      case 'macro_invocation': {
        const m = field(n, 'macro');
        if (m?.t === 'identifier') this.x.want(m, undefined, `${this.x.text(m)}!`);
        return each(n, (c) => c !== m && this.body(c));
      }
      case 'token_tree':
        for (const c of n.k) {
          const before = this.x.f.src[c.s - 1];
          if (c.t === 'identifier' && before !== '.' && before !== ':') this.x.use(c);
          else if (c.t === 'token_tree') this.body(c);
        }
        return undefined;
      case 'block':
      case 'match_arm':
      case 'for_expression':
        return this.x.scoped(() => {
          if (n.t === 'match_arm') {
            const p = field(n, 'pattern');
            const of = this.valueType(field(n.p?.p || NOTHING, 'value'));
            for (const c of p?.k || [])
              if (c.f === 'condition') this.body(c);
              else this.pattern(c, of);
            n.k.forEach((c) => c !== p && this.body(c));
          } else if (n.t === 'for_expression') {
            this.body(field(n, 'value'));
            this.pattern(field(n, 'pattern'));
            this.body(field(n, 'body'));
          } else {
            for (const c of n.k) {
              const id = field(c, 'name');
              if (c.t === 'function_item') this.x.scope.set(this.x.text(id));
              else if (/^(const|static)_item$/.test(c.t)) this.x.scope.set(this.x.text(id), { use: { name: this.keyIn(id) } });
            }
            each(n, (c) =>
              /_item$|use_declaration/.test(c.t) && !/^(function|mod)_item$/.test(c.t) ? this.top(c) : this.body(c),
            );
          }
        });
      case 'let_declaration': {
        const ty = field(n, 'type');
        const v = field(n, 'value');
        this.body(ty);
        this.body(v);
        this.body(field(n, 'alternative'));
        return this.pattern(field(n, 'pattern'), ty ? this.own(this.typeOf(ty)) : this.valueType(v));
      }
      case 'let_condition':
        this.body(field(n, 'value'));
        return this.pattern(field(n, 'pattern'), this.valueType(field(n, 'value')));
      case 'if_expression':
      case 'while_expression':
        return this.x.scoped(() => each(n, (c) => this.body(c)));
      case 'closure_expression':
        return this.x.scoped(() => {
          for (const p of field(n, 'parameters')?.k || []) {
            this.body(field(p, 'type'));
            this.pattern(p.t === 'parameter' ? field(p, 'pattern') : p, this.own(this.typeOf(field(p, 'type'))));
          }
          this.body(field(n, 'body'));
        });
      case 'function_item':
        return this.x.scoped(() => {
          this.typeParams(n);
          for (const p of field(n, 'parameters')?.k || []) {
            this.body(field(p, 'type'));
            this.pattern(field(p, 'pattern'), this.own(this.typeOf(field(p, 'type'))));
          }
          this.body(field(n, 'return_type'));
          this.body(field(n, 'body'));
        });
      default:
        return each(n, (c) => this.body(c));
    }
  }
}

export function walkRust(root, x) {
  return new RustWalk(x).run(root);
}
