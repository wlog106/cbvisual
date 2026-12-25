// PHP: enough of a type checker to say which method $x->run() means. Classes go by namespace and not by file, so there
// are two passes, as for Go and C#: php-declare.js reads what there is, this file what the code says. Types come from
// the code, from comments (php-doc.js) and from the way through a function: what was assigned, what was checked.
// The rule throughout: a missing arrow is better than a wrong one.
import { child, field, fields } from '../parse.js';
import { each, found } from './walk.js';
import { Declarer, constantKey, importsIn, propertyType } from './php-declare.js';
import { State, meet } from './php-flow.js';
import { Program, argsAs, bindings, classNamed, decided, elementOf, typeOfDoc, typeOfNode } from './php-names.js';
import {
  CALLS_WITH,
  GIVES_ONE,
  HOLDS,
  KEEPS_PLACES,
  ONE_OF,
  SAME_ARRAY,
  builtin,
  changedBy,
  isBuiltinFunction,
} from './php-library.js';
import {
  NONE,
  NULL,
  array,
  both,
  called,
  either,
  isA,
  nameOf,
  object,
  one,
  only,
  partsOf,
  put,
  settled,
  whenFalse,
  whenTrue,
  withoutNull,
} from './php-types.js';
import { docBefore, paramsIn, tagsOf, typeAt } from './php-doc.js';

const NOTHING = { k: [] };
const KEEP = 12_000_000; // characters of source whose trees are kept between the passes
const NAME = /^(name|qualified_name|relative_name|relative_scope)$/;
/** The case of an enum that a constant stands for: const Wild = self::Spades. */
function caseIn({ of, node }) {
  const value = node.k.at(-1);
  if (of.kind !== 'enum' || value?.t !== 'class_constant_access_expression') return null;
  const [on, name] = value.k.map((k) => of.file.src.slice(k.s, k.e));
  const hit = /^self$/i.test(on) && of.constants.get(name);
  return hit?.isCase ? hit.type() : null;
}
const FUNCTION = /^(anonymous_function|arrow_function)$/;
const SPECIAL = /^(self|static|parent)$/i;
const MOST_PATH = 160; // longer things than that are not worth remembering
/** $container->get(Shop::class) gives a Shop, whatever the container is. */
const GIVES_NAMED =
  /^(get|make|create|resolve|build|service|app|instance|newinstance|mock|spy|createmock|createstub|createconfiguredmock|createpartialmock|getmockforabstractclass)$/;

export function analysePhp(table) {
  const files = table.files.filter((f) => f.lang === 'php');
  if (!files.length) return;
  const program = new Program(table, files);
  const trees = new Map();
  let kept = 0;
  for (const f of files) {
    const root = table.guard(f, () => program.read(f));
    if (!root) continue;
    table.guard(f, () => new Declarer(program, f).file(root));
    if ((kept += f.src.length) < KEEP) trees.set(f, root);
    else prune(root);
  }
  for (const f of files) {
    if (!f.php) continue;
    table.guard(f, () => new Reader(program, f).file(trees.get(f) || program.read(f)));
    trees.delete(f);
  }
  program.family();
  for (const f of files) delete f.php;
}
/** Bodies are read again later; what is declared is all that has to stay. */
function prune(n) {
  if (n.t === 'compound_statement' && /^(method_declaration|function_definition)$/.test(n.p?.t)) n.k = [];
  else each(n, prune);
}

const lastName = (n) => (n.t === 'name' || !n.k.length ? n : n.k.at(-1));
const isAssigned = (n) => n?.t === 'assignment_expression' || n?.t === 'reference_assignment_expression';

/** The second pass: what every name in the code stands for. */
export class Reader {
  constructor(program, f) {
    this.program = program;
    this.f = f;
    this.cls = null;
    this.from = -1;
    this.now = new State();
    this.dry = 0; // above 0 the code is read only to learn about types, and no arrows are drawn
    this.loops = [];
    this.gives = null; // what the function around gives back, as far as it was read
  }
  file(root) {
    this.section = this.f.php.at.get('#');
    this.ctx = this.outside();
    each(root, (k) => this.run(k));
  }
  /** What names mean outside of all classes and functions. */
  outside() {
    return { program: this.program, section: this.section, f: this.f, cls: this.cls, generic: () => this.cls?.params || [] };
  }
  text(n) {
    return n ? this.f.src.slice(n.s, n.e) : '';
  }
  note(node, sym) {
    if (!this.dry && found(sym)) this.program.table.ref(this.f, node, sym, this.from);
  }

  // ---- names ----

  /** The class that a name stands for, with an arrow to it. */
  classRef(n) {
    const written = this.text(n).replace(/\s/g, '');
    const type = classNamed(written, this.ctx);
    const d = type?.d || type?.standIn;
    if (d && !SPECIAL.test(written)) this.note(lastName(n), d.sym);
    return type;
  }
  typeRef(n) {
    return typeOfNode(n, this.ctx, (name, type) => {
      const d = type?.d || type?.standIn;
      if (d && !SPECIAL.test(this.text(name))) this.note(lastName(name), d.sym);
    });
  }
  /** A function or a constant of the repository. One without a namespace is looked for here first and then outside of all. */
  global(n, what) {
    const { program, section } = this;
    const written = this.text(n).replace(/\s/g, '');
    const isFunction = what === 'functions';
    const keyOf = (full) => (isFunction ? full.toLowerCase() : constantKey(full));
    const at = (full) => program.nearest(program[what].get(keyOf(full)), this.f, !isFunction);
    if (written.includes('\\')) return at(section.fullName(written));
    const imported = section[what].get(isFunction ? written.toLowerCase() : written);
    if (imported) return at(imported);
    const here = section.space && at(section.inSpace(written));
    // A stand-in for what newer versions of PHP have: if (!function_exists('str_contains')) { ... }
    return here || (isFunction && isBuiltinFunction(written) ? null : at(written));
  }

  // ---- statements ----

  run(n) {
    if (!n) return;
    const said = this.f.src[n.s - 1] !== undefined && this.saidAbove(n);
    if (said) for (const [name, type] of said) if (name && !this.sets(n, name)) this.now.set(name, type);
    const read = this[n.t];
    if (read) read.call(this, n);
    else if (STATEMENT.test(n.t)) each(n, (k) => this.run(k));
    else this.ex(n);
    if (said) for (const [name, type] of said) if (name ? this.sets(n, name) : isAssigned(n.k[0])) this.now.set(name || this.keyOf(field(n.k[0], 'left')) || '', type); // prettier-ignore
  }
  /** The types that a comment above a statement gives to variables. */
  saidAbove(n) {
    const { src } = this.f;
    let at = n.s - 1;
    while (at > 0 && /\s/.test(src[at])) at--;
    if (src[at] !== '/' || src[at - 1] !== '*' || !/_statement$|^global_declaration$/.test(n.t)) return null;
    const doc = docBefore(src, n.s);
    if (!/@[\w-]*var\b/.test(doc)) return null;
    return [...paramsIn(tagsOf(doc), 'var')].map(([name, type]) => [name, typeOfDoc(type, this.ctx)]);
  }
  /** Is this statement where the variable gets its value? */
  sets(n, name) {
    if (n.t === 'foreach_statement') return false;
    const left = isAssigned(n.k[0]) && field(n.k[0], 'left');
    if (left && /^(list_literal|array_creation_expression)$/.test(left.t)) return this.text(left).includes(name);
    return Boolean(left) && this.text(left) === name;
  }
  namespace_definition(n) {
    const old = [this.section, this.ctx];
    this.section = this.f.php.at.get(n.s) || this.section;
    this.ctx = this.outside();
    const body = field(n, 'body');
    if (!body) return;
    each(body, (k) => this.run(k));
    [this.section, this.ctx] = old;
  }
  namespace_use_declaration(n) {
    const { program, f } = this;
    for (const { kind, full, node } of importsIn(n, f.src)) {
      const maps = { function: program.functions, const: program.constants, class: program.classes };
      const key = kind === 'const' ? constantKey(full) : full.toLowerCase();
      const d = program.nearest(maps[kind].get(key), f, kind === 'const');
      if (d) this.note(lastName(node), d.sym);
      else if (full.includes('\\') && !program.spaces.has(full.toLowerCase())) program.table.external(f, full.split('\\').slice(0, 2).join('\\')); // prettier-ignore
    }
  }
  if_statement(n) {
    let [yes, rest] = this.test(field(n, 'condition'));
    this.now = yes;
    this.run(field(n, 'body'));
    const ends = [this.now];
    for (const other of fields(n, 'alternative')) {
      this.now = rest || this.now;
      const about = other.t === 'else_if_clause' && field(other, 'condition');
      [yes, rest] = about ? this.test(about) : [this.now, null];
      this.now = yes;
      this.run(field(other, 'body'));
      ends.push(this.now);
    }
    if (rest) ends.push(rest);
    this.now = ends.reduce(meet);
  }
  while_statement(n) {
    this.repeat(() => {
      const [yes, no] = this.test(field(n, 'condition'));
      this.now = yes;
      this.run(field(n, 'body'));
      return no;
    });
  }
  do_statement(n) {
    this.repeat(() => {
      this.run(field(n, 'body'));
      this.now = [this.now, ...this.loops.at(-1).continues].reduce(meet);
      const [yes, no] = this.test(field(n, 'condition'));
      this.now = yes;
      return no;
    });
  }
  for_statement(n) {
    for (const k of fields(n, 'initialize')) this.ex(k);
    this.repeat(() => {
      const about = field(n, 'condition');
      const [yes, no] = about ? this.test(about) : [this.now, new State(new Map(), true)];
      this.now = yes;
      this.run(field(n, 'body'));
      for (const k of fields(n, 'update')) this.ex(k);
      return no;
    });
  }
  foreach_statement(n) {
    const [over, target] = n.k.filter((k) => k.f !== 'body');
    const type = this.ex(over);
    const said = this.saidAbove(n);
    this.repeat(() => {
      const before = this.now.copy();
      const isPair = target?.t === 'pair';
      if (isPair) this.assign(target.k[0], type?.k === 'arr' ? type.key : null);
      if (target) this.assign(isPair ? target.k[1] : target, elementOf(type));
      for (const [name, own] of said || []) if (name && name !== this.text(over)) this.now.set(name, own);
      this.run(field(n, 'body'));
      return before;
    });
  }
  /** A loop: what its end leaves behind may hold at its start as well. */
  repeat(round) {
    const before = this.now;
    this.loops.push({ breaks: [], continues: [] });
    if (this.loops.length <= 4) {
      this.dry++;
      this.now = before.copy();
      round();
      this.now = [before, this.now, ...this.loops.at(-1).continues].reduce(meet);
      this.dry--;
      this.loops[this.loops.length - 1] = { breaks: [], continues: [] };
    }
    const start = this.now;
    this.now = start.copy();
    const out = round();
    const { breaks, continues } = this.loops.pop();
    this.now = [out, ...(out.isDead ? [] : [this.now, ...continues]), ...breaks].reduce(meet);
  }
  break_statement(n) {
    this.leave(n, 'breaks');
  }
  continue_statement(n) {
    this.leave(n, 'continues');
  }
  leave(n, how) {
    const far = Number(this.text(n.k[0])) || 1;
    this.loops.at(-far)?.[how].push(this.now.copy());
    this.now.isDead = true;
  }
  switch_statement(n) {
    const about = field(n, 'condition')?.k[0];
    const isTrue = this.text(about).toLowerCase() === 'true';
    if (!isTrue) this.ex(about);
    this.loops.push({ breaks: [], continues: [] });
    let rest = this.now;
    let last = null; // the case before goes on into this one
    let isFull = false;
    for (const c of field(n, 'body')?.k || []) {
      const value = field(c, 'value');
      this.now = rest.copy();
      if (value) {
        const [yes, no] = isTrue ? this.test(value) : this.equal(about, value);
        rest = no;
        this.now = yes;
      } else isFull ||= c.t === 'default_statement';
      if (last) this.now = meet(last, this.now);
      for (const k of c.k) if (k !== value) this.run(k);
      last = this.now.isDead ? null : this.now;
    }
    const { breaks, continues } = this.loops.pop();
    const dead = new State(rest.vars, true);
    this.now = [last || dead, isFull ? dead : rest, ...breaks, ...continues].reduce(meet);
  }
  try_statement(n) {
    const before = this.now.copy();
    this.run(field(n, 'body'));
    const ends = [this.now];
    const between = meet(before, new State(this.now.vars)); // it may stop anywhere
    for (const c of n.k) {
      if (c.t !== 'catch_clause') continue;
      this.now = between.copy();
      const type = this.typeRef(field(c, 'type'));
      if (field(c, 'name')) this.now.set(this.text(field(c, 'name')), type);
      this.run(field(c, 'body'));
      ends.push(this.now);
    }
    this.now = ends.reduce(meet);
    const last = child(n, 'finally_clause');
    if (!last) return;
    const { isDead } = this.now;
    if (isDead) this.now = between.copy();
    this.run(field(last, 'body'));
    this.now.isDead ||= isDead;
  }
  return_statement(n) {
    const type = n.k[0] ? this.ex(n.k[0], this.wanted) : one('void');
    this.gives?.push(type);
    this.now.isDead = true;
  }
  exit_statement(n) {
    each(n, (k) => this.ex(k));
    this.now.isDead = true;
  }
  global_declaration(n) {
    const said = new Map(this.saidAbove(n) || []);
    for (const k of n.k) this.now.set(this.text(k), said.get(this.text(k)) || null);
  }
  function_static_declaration(n) {
    for (const k of n.k) this.now.set(this.text(field(k, 'name')), either([this.ex(field(k, 'value')), null]));
  }
  unset_statement(n) {
    for (const k of n.k) {
      this.ex(k);
      const key = this.keyOf(k);
      if (key) this.now.set(key, null);
    }
  }
  const_declaration(n) {
    for (const e of n.k) if (e.t === 'const_element') for (const k of e.k.slice(1)) this.ex(k);
  }
  declare_statement(n) {
    for (const k of n.k) if (k.t !== 'declare_directive') this.run(k);
  }

  // ---- classes and functions ----

  class_declaration(n) {
    this.type(n);
  }
  interface_declaration(n) {
    this.type(n);
  }
  trait_declaration(n) {
    this.type(n);
  }
  enum_declaration(n) {
    this.type(n);
  }
  type(n) {
    const d = this.f.php.at.get(n.s);
    if (!d) return;
    const old = [this.cls, this.ctx, this.from, this.now];
    if (found(d.sym)) this.from = d.sym;
    this.now = new State();
    this.attributes(n);
    for (const k of n.k) if (/^(base_clause|class_interface_clause)$/.test(k.t)) for (const c of k.k) if (NAME.test(c.t)) this.classRef(c); // prettier-ignore
    this.cls = d;
    this.ctx = d.ctx;
    for (const m of (field(n, 'body') || NOTHING).k) this.member(d, m);
    [this.cls, this.ctx, this.from, this.now] = old;
  }
  /** #[Route('/shops', name: Shop::PATH)] */
  attributes(n) {
    for (const list of n.k) {
      if (list.t !== 'attribute_list') continue;
      for (const group of list.k)
        for (const a of group.k) {
          this.classRef(a.k[0]);
          this.args(field(a, 'parameters'));
        }
    }
  }
  member(d, m) {
    if (m.t === 'method_declaration') {
      const made = this.f.php.at.get(m.s);
      if (made) this.func(made, m);
      return;
    }
    this.attributes(m);
    if (m.t === 'use_declaration') {
      for (const k of m.k) if (NAME.test(k.t)) this.classRef(k);
      for (const rule of child(m, 'use_list')?.k || []) this.traitRule(d, rule);
      return;
    }
    this.typeRef(field(m, 'type'));
    const old = this.from;
    for (const e of m.k) {
      if (e.t === 'const_element') this.from = d.constants.get(this.text(e.k[0]))?.sym ?? old;
      if (/^(const_element|property_element)$/.test(e.t)) for (const k of e.k.slice(1)) this.ex(k);
      if (e.t === 'property_hook_list') this.hooks(e);
      this.from = old;
    }
    if (m.t === 'enum_case' && field(m, 'value')) this.ex(field(m, 'value'));
  }
  /** Walks::go insteadof Talks */
  traitRule(d, rule) {
    const [what, ...others] = rule.k;
    if (what?.t === 'class_constant_access_expression') {
      const type = this.classRef(what.k[0]);
      const hit = type?.d?.find('methods', this.text(what.k[1]).toLowerCase());
      if (hit?.m) this.note(what.k[1], hit.m.sym);
    }
    if (rule.t === 'use_instead_of_clause') for (const o of others) this.classRef(o);
  }
  /** public string $name { get => $this->shop->name(); } */
  hooks(list) {
    for (const hook of list.k) {
      const old = this.now;
      this.now = new State();
      for (const p of field(hook, 'parameters')?.k || [])
        this.now.set(this.text(field(p, 'name')), this.typeRef(field(p, 'type')));
      const body = field(hook, 'body');
      if (body?.t === 'compound_statement') this.run(body);
      else if (body) this.ex(body);
      this.now = old;
    }
  }
  function_definition(n) {
    const d = this.f.php.at.get(n.s);
    if (d) this.func(d, n);
  }
  func(d, n) {
    const old = [this.ctx, this.from, this.now, this.loops, this.gives, this.wanted];
    if (found(d.sym)) this.from = d.sym;
    this.ctx = d.ctx;
    this.now = new State();
    this.loops = [];
    this.gives = [];
    this.attributes(n);
    this.isStatic = Boolean(d.isStatic) || !d.of;
    for (const [i, p] of (field(n, 'parameters')?.k || []).entries()) {
      this.parameter(p);
      const known = d.takes[i];
      if (known) this.now.set(known.name, settled(known.type));
    }
    this.typeRef(field(n, 'return_type'));
    this.wanted = d.gives;
    const body = field(n, 'body');
    if (body) each(body, (k) => this.run(k));
    [this.ctx, this.from, this.now, this.loops, this.gives, this.wanted] = old;
  }
  /** What stands in a parameter besides its name. */
  parameter(p) {
    this.attributes(p);
    this.typeRef(field(p, 'type'));
    if (field(p, 'default_value')) this.ex(field(p, 'default_value'));
    const hooks = child(p, 'property_hook_list');
    if (hooks) this.hooks(hooks);
  }

  // ---- expressions ----

  /** Reads an expression. `wanted` is what the place takes, which says what a closure there is given. */
  ex(n, wanted = null) {
    if (!n) return null;
    const read = this[n.t];
    if (read) return read.call(this, n, wanted) || null;
    for (const k of n.k) this.ex(k);
    return LITERAL.get(n.t) || null;
  }
  variable_name(n) {
    const name = this.text(n);
    if (this.now.vars.has(name)) return this.now.vars.get(name);
    return name === '$this' && this.cls ? this.cls.self : null;
  }
  parenthesized_expression(n, wanted) {
    return this.ex(n.k[0], wanted);
  }
  error_suppression_expression(n, wanted) {
    return this.ex(n.k[0], wanted);
  }
  /** A constant, as true and null are. */
  name(n) {
    const d = this.global(n, 'constants');
    if (d) this.note(lastName(n), d.sym);
    return null;
  }
  qualified_name(n) {
    return this.name(n);
  }
  relative_name(n) {
    return this.name(n);
  }
  assignment_expression(n) {
    const left = field(n, 'left');
    const right = field(n, 'right');
    if (/^(list_literal|array_creation_expression)$/.test(left.t)) {
      const type = this.ex(right);
      this.assign(left, type);
      return type;
    }
    // $this->shops['a'] = ...: the left side is read first.
    const wanted = left.t === 'variable_name' ? null : this.place(left);
    const type = this.ex(right, wanted);
    this.assign(left, type, true);
    return type;
  }
  reference_assignment_expression(n) {
    return this.assignment_expression(n);
  }
  augmented_assignment_expression(n) {
    const left = field(n, 'left');
    const old = this.ex(left);
    const between = this.f.src.slice(left.e, field(n, 'right').s);
    if (!between.includes('??')) {
      this.ex(field(n, 'right'));
      const key = this.keyOf(left);
      const type = between.includes('.') ? one('string') : null;
      if (key) this.now.set(key, type);
      return type;
    }
    const before = this.now.copy();
    const type = this.ex(field(n, 'right'), old);
    this.now = meet(before, this.now);
    const known = old ? either([withoutNull(old), type]) : null;
    this.assign(left, known, true);
    return known;
  }
  /** Reads what stands on the left of an assignment, and says what may be put there. */
  place(n) {
    if (n.t !== 'subscript_expression') return this.ex(n);
    const [on, index] = n.k;
    if (index) this.ex(index);
    return elementOf(this.place(on));
  }
  /** Gives a value to what stands left of `=` or after `as`. */
  assign(n, type, isRead = false) {
    if (!n) return;
    if (n.t === 'by_ref') return void this.assign(n.k[0], type);
    if (n.t === 'list_literal' || n.t === 'array_creation_expression') return void this.unpack(n, type);
    if (!isRead && n.t !== 'variable_name') this.place(n);
    if (n.t === 'subscript_expression') return void this.assignPart(n, type);
    const key = this.keyOf(n);
    if (key) this.now.set(key, type || this.saidOf(n));
  }
  /** What a property is said to hold, whatever is put in it. */
  saidOf(n) {
    if (n.t !== 'member_access_expression' || field(n, 'name')?.t !== 'name') return null;
    const on = this.dryly(field(n, 'object'));
    const hit = on?.k === 'obj' && on.d?.find('properties', this.text(field(n, 'name')));
    return hit?.m?.written ? put(hit.m.written(), bindings(hit.m.of, hit.args)) : null;
  }
  /** f($shop), where f takes it by reference: from now on it is what f has made of it. */
  changed(n, type, made = null) {
    const key = n && this.keyOf(n);
    if (!key || key === '$this') return;
    this.now.set(key, made || (type?.k === 'arr' ? array(type.of, type.key) : null));
  }
  /** [$a, 'k' => $b] = $pair */
  unpack(n, type) {
    let key = null;
    let next = 0;
    const items = n.k.flatMap((k) => (k.t === 'array_element_initializer' ? k.k : [k]));
    for (const k of items) {
      if (/^\s*=>/.test(this.f.src.slice(k.e, k.e + 40))) {
        this.ex(k);
        key = this.text(k).replace(/^['"]|['"]$/g, '');
        continue;
      }
      this.assign(k, partAt(type, key ?? String(next++)));
      key = null;
    }
  }
  /** $list[] = $shop, $byName['a'] = $shop */
  assignPart(n, type) {
    const [on, index] = n.k;
    const key = this.keyOf(on);
    if (!key) return;
    const old = this.now.vars.has(key)
      ? this.now.vars.get(key)
      : on.t === 'variable_name' && key !== '$this'
        ? array(NONE)
        : this.dryly(on);
    if (old?.k !== 'arr') return;
    const name = index && /^(string|integer)$/.test(index.t) ? this.text(index).replace(/^['"]|['"]$/g, '') : null;
    let { parts } = old;
    if (name !== null && (parts || old.of === NONE) && (parts?.size || 0) < 64) parts = new Map(parts || []).set(name, type);
    else if (name === null) parts = null;
    this.now.set(key, array(old.of === NONE ? type : either([old.of, type]), old.key, parts));
  }
  /** The type of an expression that was read already. */
  dryly(n) {
    const old = this.now;
    this.now = old.copy();
    this.dry++;
    const type = this.ex(n);
    this.dry--;
    this.now = old;
    return type;
  }
  conditional_expression(n, wanted) {
    const about = field(n, 'condition');
    const body = field(n, 'body');
    const [yes, no, type = one('bool')] = this.test(about);
    this.now = yes;
    const first = body ? this.ex(body, wanted) : whenTrue(type);
    const after = this.now;
    this.now = no;
    const second = this.ex(field(n, 'alternative'), wanted);
    this.now = meet(after, this.now);
    return joined(first, second);
  }
  match_expression(n, wanted) {
    const about = field(n, 'condition')?.k[0];
    const isTrue = this.text(about).toLowerCase() === 'true';
    const given = isTrue ? null : this.ex(about);
    const path = this.keyOf(about);
    const now = () => (path && this.now.vars.has(path) ? this.now.vars.get(path) : given);
    let rest = this.now;
    const ends = [];
    const types = [];
    for (const arm of field(n, 'body')?.k || []) {
      this.now = rest.copy();
      const any = [];
      for (const c of field(arm, 'conditional_expressions')?.k || []) {
        const [yes, no] = isTrue ? this.test(c) : this.equal(about, c, now());
        any.push(yes);
        this.now = no;
      }
      rest = this.now;
      this.now = any.length ? any.reduce(meet).copy() : this.now;
      const gives = field(arm, 'return_expression');
      const type = this.ex(gives, wanted);
      if (gives?.t === 'throw_expression') continue;
      types.push(type);
      ends.push(this.now);
    }
    this.now = ends.length ? ends.reduce(meet) : rest;
    return types.length ? either(types) : null;
  }
  throw_expression(n) {
    each(n, (k) => this.ex(k));
    this.now.isDead = true;
    return NONE;
  }
  binary_expression(n, wanted) {
    const op = this.operator(n);
    if (/^(&&|\|\||and|or|instanceof|[=!]==?|<>)$/.test(op)) {
      const [yes, no] = this.test(n);
      this.now = meet(yes, no);
      return one('bool');
    }
    if (op === '??') {
      const first = this.ex(field(n, 'left'), wanted);
      const before = this.now.copy();
      const second = this.ex(field(n, 'right'), wanted);
      this.now = meet(before, this.now);
      return joined(withoutNull(first), second);
    }
    if (op === '|>') {
      const given = this.ex(field(n, 'left'));
      return this.ex(field(n, 'right'), called([given], null))?.gives || null;
    }
    // 'a' . $b . 'c' and so on is a tree as deep as it is long.
    const rights = [];
    let first = n;
    while (first.t === 'binary_expression' && !/^(&&|\|\||and|or|instanceof|[=!]==?|<>|\?\?|\|>)$/.test(this.operator(first))) {
      rights.push(field(first, 'right'));
      first = field(first, 'left');
    }
    const types = [first, ...rights.reverse()].map((k) => this.ex(k));
    if (op === '.') return one('string');
    if (/^([<>]=?|<=>|xor)$/.test(op)) return one('bool');
    return op === '+' && types.every((t) => t?.k === 'arr') ? either(types) : one('number');
  }
  operator(n) {
    const left = field(n, 'left');
    const right = field(n, 'right');
    if (!left || !right) return '';
    const between = this.f.src.slice(left.e, right.s).replace(/\/\*[\s\S]*?\*\/|(\/\/|#)[^\n]*/g, '');
    return between.trim().toLowerCase();
  }
  unary_op_expression(n) {
    if (this.f.src[n.s] !== '!') return (each(n, (k) => this.ex(k)), one('number'));
    const [yes, no] = this.test(n);
    this.now = meet(yes, no);
    return one('bool');
  }
  cast_expression(n) {
    const type = this.ex(field(n, 'value'));
    const to = this.text(field(n, 'type')).toLowerCase();
    if (to === 'array') return type?.k === 'arr' ? type : array();
    if (to === 'object') return partsOf(type).some((t) => t.k === 'obj') ? type : object('stdclass');
    return one(to);
  }
  clone_expression(n) {
    return this.ex(n.k[0]);
  }
  yield_expression(n) {
    const [first] = n.k;
    const type = first ? this.ex(first.t === 'array_element_initializer' ? first.k.at(-1) : first) : null;
    if (first?.t === 'array_element_initializer') for (const k of first.k.slice(0, -1)) this.ex(k);
    this.gives?.push(object('generator', null, [null, first?.t === 'array_element_initializer' ? type : elementOf(type)]));
    return null;
  }
  array_creation_expression(n, wanted) {
    const parts = new Map();
    const types = [];
    let next = 0;
    let isKnown = n.k.length <= 64;
    for (const e of n.k) {
      if (e.t !== 'array_element_initializer') {
        this.ex(e);
        continue;
      }
      const [first, second] = e.k;
      if (first?.t === 'variadic_unpacking') {
        isKnown = false;
        types.push(elementOf(this.ex(first.k[0])) || NONE);
        continue;
      }
      const key = second ? this.text(first).replace(/^['"]|['"]$/g, '') : String(next++);
      if (second) this.ex(first);
      if (second && !/^(string|integer)$/.test(first.t)) isKnown = false;
      const inner = second || first;
      const type = this.ex(inner?.t === 'by_ref' ? inner.k[0] : inner, partAt(wanted, key));
      if (isKnown) parts.set(key, type);
      types.push(type);
    }
    return array(types.length ? either(types) : NONE, null, isKnown ? parts : null);
  }
  subscript_expression(n) {
    const [on, index] = n.k;
    const type = this.ex(on);
    if (index) this.ex(index);
    const key = this.keyOf(n);
    if (key && this.now.vars.has(key)) return this.now.vars.get(key);
    const name = index && /^(string|integer)$/.test(index.t) ? this.text(index).replace(/^['"]|['"]$/g, '') : null;
    return partAt(type, name);
  }

  // ---- members ----

  member_access_expression(n) {
    const on = this.ex(field(n, 'object'));
    const id = field(n, 'name');
    if (id?.t !== 'name') return (id && this.ex(id), null);
    const key = this.keyOf(n);
    if (key && this.now.vars.has(key)) return this.now.vars.get(key);
    const type = this.property(on, this.text(id));
    return n.t.startsWith('nullsafe') && type ? either([type, NULL]) : type;
  }
  nullsafe_member_access_expression(n) {
    return this.member_access_expression(n);
  }
  scoped_property_access_expression(n) {
    const on = this.scope(field(n, 'scope'));
    const id = field(n, 'name');
    if (id?.t !== 'variable_name') return (id && this.ex(id), null);
    const key = this.keyOf(n);
    if (key && this.now.vars.has(key)) return this.now.vars.get(key);
    return this.property(on, this.text(id).slice(1));
  }
  /** What stands before `::`. */
  scope(n) {
    if (!n) return null;
    if (NAME.test(n.t)) return this.classRef(n);
    const type = this.ex(n);
    const all = partsOf(type).map((t) => (t.k === 'cls' ? t.of : t));
    return all.length && all.every(Boolean) ? either(all) : null;
  }
  property(on, name) {
    const types = [];
    for (const t of partsOf(withoutNull(on))) {
      const at = t.k === 'par' ? settled(t) : t;
      if (at?.k !== 'obj' || !at.d) {
        if (on.k === 'and') continue;
        return null;
      }
      const hit = this.propertyOf(at, name);
      if (hit) types.push(hit);
      else if (on.k !== 'and') return null;
    }
    return types.length ? either(types) : null;
  }
  propertyOf(t, name) {
    const hit = propertyType(t.d, name);
    if (hit?.type) return put(hit.type, hit.hit ? bindings(hit.hit.m.of, hit.hit.args.map((a) => put(a, bindings(t.d, t.args)))) : bindings(t.d, t.args), t); // prettier-ignore
    if (hit?.hit) return null;
    // The code of a trait sees what is in the classes that use it.
    const all = usersOf(this.program, t.d).map((d) => propertyType(d, name)?.type || null);
    return all.length ? either(all) : null;
  }
  class_constant_access_expression(n) {
    const [on, id] = n.k;
    const type = this.scope(on);
    if (id?.t !== 'name') return (id && this.ex(id), null);
    const name = this.text(id);
    if (name.toLowerCase() === 'class') return nameOf(type);
    for (const t of partsOf(settled(type))) {
      const hit = t.d && (t.d.find('constants', name) || this.ofUsers(t.d, 'constants', name));
      if (!hit?.m) continue;
      this.note(id, hit.m.sym);
      return hit.m.type() || caseIn(hit.m);
    }
    return null;
  }
  /** What the classes have that use a trait, if all of them mean the same. */
  ofUsers(d, what, key) {
    if (d.kind !== 'trait') return null;
    return agreed(usersOf(this.program, d), what, key);
  }
  member_call_expression(n) {
    const owner = field(n, 'object');
    const on = this.ex(owner);
    const id = field(n, 'name');
    const isMaybe = n.t.startsWith('nullsafe');
    if (id?.t !== 'name') {
      if (id) this.ex(id);
      this.args(field(n, 'arguments'));
      return null;
    }
    const type = this.callOn(withoutNull(on), id, field(n, 'arguments'), on);
    const key = this.keyOf(n);
    if (key && this.now.vars.has(key)) return this.now.vars.get(key);
    // What gives nothing back does something: what was found out about the object may no longer hold.
    if (type?.k === 'one' && type.x === 'void' && this.keyOf(owner)) this.now.forget(this.keyOf(owner));
    return isMaybe && type ? either([type, NULL]) : type;
  }
  nullsafe_member_call_expression(n) {
    return this.member_call_expression(n);
  }
  scoped_call_expression(n) {
    const scope = field(n, 'scope');
    const on = this.scope(scope);
    const id = field(n, 'name');
    if (id?.t !== 'name') {
      if (id) this.ex(id);
      this.args(field(n, 'arguments'));
      return null;
    }
    const isOwn = /^(self|static|parent)$/i.test(this.text(scope));
    return this.callOn(on, id, field(n, 'arguments'), isOwn && this.cls ? this.cls.self : on);
  }
  /** The methods that a name may mean on a value: [{ m, known, self }], and whether nothing else can be meant. */
  methodsOf(type, name) {
    const key = name.toLowerCase();
    const out = [];
    let isAll = Boolean(type);
    let isMagic = false;
    for (const part of partsOf(type)) {
      const t = part.k === 'par' ? settled(part) : part;
      if (t?.k === 'and') {
        const [hit] = this.methodsOf(t, name).hits;
        if (hit) out.push(hit);
        else isAll = false;
        continue;
      }
      // Nobody calls a method on a number: what is said to give a shop or false gives a shop here.
      if (t && (t.k === 'arr' || (t.k === 'one' && t.x !== 'object'))) continue;
      if (t?.k !== 'obj' || !t.d) {
        isAll = false;
        continue;
      }
      const hit = methodOf(this.program, t, key);
      if (hit?.m) out.push({ m: hit.m, known: bindings(hit.m.of, hit.args), self: type.k === 'and' ? type : t });
      else if (hit?.gives) out.push({ gives: hit.gives });
      else if (t.d.isOpen() || t.d.find('methods', key) || t.d.kind === 'trait') isAll = false;
      else if (t.d.find('methods', '__call')) isMagic = true;
    }
    if (isMagic && !out.length) isAll = false;
    return { hits: out, isAll: isAll || (type?.k === 'and' && out.length > 0) };
  }
  callOn(type, id, args, self) {
    const name = this.text(id);
    const { hits, isAll } = this.methodsOf(type, name);
    const [first] = hits.filter((h) => h.m);
    if (first && isAll) this.note(id, first.m.sym);
    if (!hits.length || !isAll) {
      const given = this.args(args);
      return this.outsideCall(type, name.toLowerCase(), given, args);
    }
    const types = hits.map((h, i) => {
      if (!h.m) return i ? h.gives : (this.args(args), h.gives);
      const me = self === type || !self ? h.self : self;
      if (!i) return this.give(h.m, args, h.known, me);
      return put(h.m.gives, h.known, me);
    });
    return either(types);
  }
  /** Reads the arguments of a call and says what it gives. */
  give(m, list, known, self) {
    if (child(list || NOTHING, 'variadic_placeholder')) return called(m.takes.map((p) => put(p.one, known, self)), put(m.gives, known, self)); // prettier-ignore
    const here = new Map(known);
    this.args(list, m, here, self);
    this.asserted(m, list);
    const gives = m.gives || (m.givesSelf ? self : null);
    const type = put(gives, here, self && self.isThis ? self : plain(self));
    if (type?.k === 'one' && type.x === 'never') this.now.isDead = true;
    return settled(type);
  }
  /** Reads arguments. Closures come last, for the others say what they are given. */
  args(list, m = null, known = null, self = null) {
    const all = (list?.k || []).filter((a) => a.t === 'argument' || a.t === 'variadic_unpacking');
    const takes = m?.takes || [];
    const types = [];
    const later = [];
    all.forEach((a, i) => {
      const name = field(a, 'name');
      const node = a.t === 'argument' ? a.k.at(-1) : a.k[0];
      const p = name ? takes.find((t) => t.name === `$${this.text(name)}`) : (takes[i] ?? (takes.at(-1)?.isOpen ? takes.at(-1) : null)); // prettier-ignore
      const place = { node, p, i };
      if (node && FUNCTION.test(node.t)) return void later.push(place);
      types[i] = this.ex(node, p && known ? put(p.one, known, self) : null);
      if (p && known) learn(p.one, types[i], known);
      if (p && known) known.set(p.name, types[i]);
    });
    for (const { node, p, i } of later) {
      types[i] = this.ex(node, p && known ? put(p.one, known, self) : null);
      if (p && known) learn(p.one, types[i], known);
    }
    all.forEach((a, i) => {
      const p = takes[i] ?? (takes.at(-1)?.isOpen ? takes.at(-1) : null);
      if (p?.isChanged && !field(a, 'name')) this.changed(a.k.at(-1), types[i], settled(put(p.one, known || new Map(), self)));
    });
    return types;
  }
  /** @phpstan-assert Shop $value: after the call this is known. */
  asserted(m, list) {
    if (!m.tags.has('assert')) return;
    this.toldBy(m, 'assert', list, this.now);
  }
  toldBy(m, tag, list, state, on = null) {
    for (const said of m.tags.get(tag) || []) {
      const [, not, rest] = /^(!)?=?\s*([\s\S]*)$/.exec(said) || [];
      const { type: doc, rest: name } = typeAt(rest);
      // `null $this->first()` is about what that gives, and not about $this.
      const [whole] = /^\$[\w\x80-\uffff]+(?!->|\[|::|[\w\x80-\uffff])/.exec(name) || [];
      const at = m.takes.findIndex((p) => p.name === whole);
      const node = whole === '$this' ? on : whole && found(at) && list?.k[at]?.k.at(-1);
      const key = node && this.keyOf(node);
      if (!key) continue;
      const known = new Map(m.params.map((p) => [p.id, null]));
      m.takes.forEach((p, i) => list.k[i] && learn(p.one, this.dryly(list.k[i].k.at(-1)), known));
      const type = put(typeOfDoc(doc, m.ctx), known);
      const old = this.dryly(node);
      state.tell(key, not ? without(old, type) : both(old, type));
    }
  }
  /** A call of something that the repository does not have. */
  outsideCall(type, name, given, args) {
    const [first] = given;
    // self::assertInstanceOf(Shop::class, $x), Assert::isInstanceOf($x, Shop::class)
    const [what, of] = name === 'assertinstanceof' ? [1, 0] : name === 'isinstanceof' ? [0, 1] : [];
    const node = what !== undefined && args?.k[what]?.k.at(-1);
    if (node && given[of]?.k === 'cls') {
      const key = this.keyOf(node);
      if (key) this.now.tell(key, both(given[what], given[of].of));
      return null;
    }
    if (first?.k === 'cls' && GIVES_NAMED.test(name)) return first.of;
    if (partsOf(type).length !== 1) return null;
    const [t] = partsOf(type);
    if (t.k === 'fn') return name === '__invoke' || name === 'call' ? t.gives : /^bind/.test(name) ? t : null;
    if (t.k !== 'obj') return null;
    if (GIVES_ONE.has(name) && [...(t.d?.kin().keys() || [t.x])].some((x) => HOLDS.has(x))) return elementOf(t);
    const known = builtinMethod(t, name);
    if (!known) return null;
    if (known === 'static') return t;
    return object(known, null, name === 'getiterator' ? [null, elementOf(t)] : []);
  }
  function_call_expression(n) {
    const fn = field(n, 'function');
    const list = field(n, 'arguments');
    if (!NAME.test(fn?.t || '')) {
      const type = this.ex(fn);
      const [t] = partsOf(type);
      if (t?.k === 'fn') {
        const known = new Map();
        this.args(list, { takes: t.takes.map((one_) => ({ name: '', one: one_ })) }, known);
        return put(t.gives, known);
      }
      const hit = t?.d?.find('methods', '__invoke');
      if (hit?.m) return this.give(hit.m, list, bindings(hit.m.of, hit.args), t);
      this.args(list);
      return null;
    }
    const d = this.global(fn, 'functions');
    if (!d) return this.builtinCall(this.text(fn).replace(/^\\/, '').toLowerCase(), n, list);
    this.note(lastName(fn), d.sym);
    return this.give(d, list, new Map(), null);
  }
  /** What comes with PHP. Of interest is only where values go through it. */
  builtinCall(name, n, list) {
    const nodes = (list?.k || []).map((a) => a.k.at(-1)).filter(Boolean);
    if (name === 'assert' && nodes[0]) {
      const [yes, no] = this.test(nodes[0]);
      this.now = no;
      for (const k of nodes.slice(1)) this.ex(k);
      this.now = yes;
      return one('bool');
    }
    if (name === 'die' || name === 'exit') {
      this.args(list);
      this.now.isDead = true;
      return NONE;
    }
    if (TESTS.has(name)) {
      const [yes, no] = this.test(n);
      this.now = meet(yes, no);
      return one('bool');
    }
    const [at, from, count] = CALLS_WITH.get(name) || [];
    const types = [];
    nodes.forEach((k, i) => {
      if (i !== at) types[i] = this.ex(k);
    });
    let gives = null;
    if (at !== undefined && nodes[at]) {
      const of = name === 'array_map' && nodes.length > 2 ? types.slice(1).map(elementOf) : Array(count).fill(elementOf(types[from])); // prettier-ignore
      gives = this.ex(nodes[at], called(name === 'array_filter' && nodes.length > 2 ? [null, null] : of, null)); // it may be given the key
    }
    const more = /^array_(push|unshift)$/.test(name) && types[0]?.k === 'arr' ? array(either([types[0].of, ...types.slice(1)]), types[0].key) : null; // prettier-ignore
    for (const i of changedBy(name)) this.changed(nodes[i], types[i], more);
    if (name === 'array_map') return array(partsOf(gives)[0]?.k === 'fn' ? partsOf(gives)[0].gives : null, types[1]?.key);
    if (ONE_OF.has(name)) return joined(elementOf(types[0]), one('false'));
    if (name === 'array_merge' || name === 'array_replace') return types.every((t) => t?.k === 'arr') ? either(types) : array();
    if (SAME_ARRAY.has(name)) return types[0]?.k === 'arr' ? array(types[0].of, types[0].key, KEEPS_PLACES.has(name) ? types[0].parts : null) : array(elementOf(types[0])); // prettier-ignore
    if (name === 'array_combine') return array(elementOf(types[1]), elementOf(types[0]));
    if (name === 'array_fill') return array(types[2] || null);
    if (name === 'array_fill_keys') return array(types[1] || null, elementOf(types[0]));
    if (name === 'array_chunk') return array(types[0] || null);
    if (name === 'array_keys') return array(types[0]?.k === 'arr' ? types[0].key : null);
    if (name === 'array_reduce') return either([partsOf(types[1])[0]?.k === 'fn' ? partsOf(types[1])[0].gives : null, types[2] || NULL]); // prettier-ignore
    if (name === 'get_class' || name === 'get_debug_type') return nameOf(types[0] ?? (list?.k.length ? null : this.cls?.self));
    if (name === 'get_called_class') return nameOf(this.cls?.self || null);
    if (/^call_user_func(_array)?$/.test(name)) return partsOf(types[0])[0]?.k === 'fn' ? partsOf(types[0])[0].gives : null;
    if (name === 'extract') this.now = new State();
    if (types[0]?.k === 'cls' && GIVES_NAMED.test(name)) return types[0].of;
    return null;
  }
  object_creation_expression(n) {
    const [what] = n.k;
    if (!what) return null;
    if (what.t === 'anonymous_class') return this.nameless(what);
    const list = child(n, 'arguments');
    let type;
    if (NAME.test(what.t)) type = this.classRef(what);
    else {
      const given = this.ex(what);
      type = partsOf(given).length === 1 && given.k === 'cls' ? given.of : given?.k === 'obj' ? given : null;
    }
    const hit = type?.d?.find('methods', '__construct');
    if (!hit?.m) return (this.args(list), type);
    const known = new Map();
    this.args(list, hit.m, known, type);
    if (type.isThis || !type.d.params.length) return type;
    return { ...type, args: type.d.params.map((p) => known.get(p.id) || settled(p)) };
  }
  /** new class($shop) extends Base { ... } */
  nameless(n) {
    this.args(child(n, 'arguments'));
    this.type(n);
    const d = this.f.php.at.get(n.s);
    return d ? object(d.key, d) : null;
  }
  anonymous_class(n) {
    return this.nameless(n);
  }
  anonymous_function(n, wanted) {
    const isArrow = n.t === 'arrow_function';
    const old = [this.now, this.loops, this.gives, this.wanted];
    const inner = isArrow ? this.now.copy() : new State();
    const used = child(n, 'anonymous_function_use_clause');
    for (const k of used?.k || []) {
      const name = this.text(k).replace(/^&\s*/, '');
      inner.vars.set(name, this.now.vars.get(name) ?? null);
    }
    if (/^static\b/.test(this.text(n))) inner.vars.set('$this', null);
    else if (!isArrow && this.now.vars.has('$this')) inner.vars.set('$this', this.now.vars.get('$this'));
    this.loops = [];
    this.gives = [];
    this.now = inner;
    inner.isDead = false;
    this.attributes(n);
    const fn = partsOf(wanted).find((t) => t.k === 'fn');
    const said = this.saidOfClosure(n);
    const takes = (field(n, 'parameters')?.k || []).map((p, i) => {
      const id = field(p, 'name');
      this.parameter(p);
      const written = typeOfNode(field(p, 'type'), this.ctx);
      const name = this.text(id).replace(/^&?(\.\.\.)?/, '');
      const type = decided(written, said?.get(name) || settled(fn?.takes[i] || null));
      this.now.set(name, p.t === 'variadic_parameter' ? array(type) : type);
      return type;
    });
    const written = this.typeRef(field(n, 'return_type'));
    this.wanted = written || fn?.gives || null;
    const body = field(n, 'body');
    if (isArrow) this.gives.push(this.ex(body, this.wanted));
    else if (body) each(body, (k) => this.run(k));
    const own = this.gives.filter((t) => t !== NONE);
    const type = decided(written, own.length ? either(own) : one('void'));
    [this.now, this.loops, this.gives, this.wanted] = old;
    return called(takes, type);
  }
  arrow_function(n, wanted) {
    return this.anonymous_function(n, wanted);
  }
  /** What a comment above a closure says of its parameters. */
  saidOfClosure(n) {
    const { src } = this.f;
    let at = n.s - 1;
    while (at > 0 && /\s/.test(src[at])) at--;
    if (src[at] !== '/' || src[at - 1] !== '*') return null;
    return new Map([...paramsIn(tagsOf(docBefore(src, n.s)))].map(([name, type]) => [name, typeOfDoc(type, this.ctx)]));
  }

  // ---- what a check tells ----

  /** Reads a condition. Gives the two states that it leads to, when it holds and when it does not, and its type. */
  test(n) {
    if (!n) return [this.now, this.now.copy()];
    if (n.t === 'parenthesized_expression') return this.test(n.k[0]);
    if (n.t === 'unary_op_expression' && this.f.src[n.s] === '!') return turned(this.test(field(n, 'argument') || n.k[0]));
    if (n.t === 'binary_expression') {
      const op = this.operator(n);
      const [left, right] = [field(n, 'left'), field(n, 'right')];
      if (op === '&&' || op === 'and') {
        const [yes, no] = this.test(left);
        this.now = yes;
        const [yes2, no2] = this.test(right);
        return [yes2, meet(no, no2)];
      }
      if (op === '||' || op === 'or') {
        const [yes, no] = this.test(left);
        this.now = no;
        const [yes2, no2] = this.test(right);
        return [meet(yes, yes2), no2];
      }
      if (op === 'instanceof') {
        const type = this.ex(left);
        const of = this.scope(right);
        return this.told(left, type, (t) => both(t, of), (t) => without(t, of)); // prettier-ignore
      }
      if (/^={2,3}$/.test(op)) return this.equal(left, right);
      if (/^(!={1,2}|<>)$/.test(op)) return turned(this.equal(left, right));
    }
    if (n.t === 'function_call_expression') {
      const fn = field(n, 'function');
      const name = NAME.test(fn?.t || '') ? this.text(fn).replace(/^\\/, '').toLowerCase() : '';
      if (TESTS.has(name) && !this.dryly2(fn)) return this.testBy(name, n);
    }
    const type = this.ex(n);
    const states = this.told(isAssigned(n) ? field(n, 'left') : n, type, whenTrue, whenFalse);
    this.toldByCall(n, states);
    return [...states, type];
  }
  /** Is it a function of the repository after all? */
  dryly2(fn) {
    return Boolean(this.global(fn, 'functions'));
  }
  /** @phpstan-assert-if-true Shop $value */
  toldByCall(n, [yes, no]) {
    const fn = n.t === 'function_call_expression' ? field(n, 'function') : null;
    let m = fn && NAME.test(fn.t) ? this.global(fn, 'functions') : null;
    if (/^(member|scoped)_call_expression$/.test(n.t) && field(n, 'name')?.t === 'name') {
      const on = field(n, 'object') ? this.dryly(field(n, 'object')) : this.dryScope(field(n, 'scope'));
      m = this.methodsOf(withoutNull(on), this.text(field(n, 'name'))).hits[0]?.m || null;
    }
    if (!m) return;
    const list = field(n, 'arguments');
    if (m.tags.has('assert-if-true')) this.toldBy(m, 'assert-if-true', list, yes, field(n, 'object'));
    if (m.tags.has('assert-if-false')) this.toldBy(m, 'assert-if-false', list, no, field(n, 'object'));
  }
  dryScope(n) {
    this.dry++;
    const type = this.scope(n);
    this.dry--;
    return type;
  }
  /** Something was found out about a value: what it is when that holds, and what it is when not. */
  told(n, type, whenYes, whenNo) {
    const key = this.keyOf(n);
    const [yes, no] = [this.now, this.now.copy()];
    if (key) {
      yes.tell(key, whenYes(type));
      no.tell(key, whenNo(type));
    }
    return [yes, no];
  }
  /** $a === null, $shop::class === Shop::class, get_class($shop) === Shop::class */
  equal(left, right, given) {
    const type = given === undefined ? this.ex(left) : given;
    const other = this.ex(right);
    const [a, b] = [this.text(left).toLowerCase(), this.text(right).toLowerCase()];
    if (b === 'null') return this.told(left, type, () => NULL, withoutNull);
    if (a === 'null') return this.told(right, other, () => NULL, withoutNull);
    if (b === 'false') return this.told(left, type, whenFalse, (t) => only(t, (u) => !(u.k === 'one' && u.x === 'false')));
    if (b === 'true') return this.told(left, type, whenTrue, (t) => t);
    const about = this.classAsked(left);
    const asked = this.classAsked(right);
    if (about && asked && type?.k === 'cls' && type.of && other?.k === 'cls' && other.of) {
      const [yes, no] = this.told(about, type.of, (t) => both(t, other.of), (t) => t); // prettier-ignore
      if (this.keyOf(asked)) yes.tell(this.keyOf(asked), both(other.of, plain(type.of)));
      return [yes, no];
    }
    if (about && other?.k === 'cls' && other.of) return this.told(about, this.dryly(about), (t) => both(t, other.of), (t) => t); // prettier-ignore
    if (other?.k === 'one' || other?.k === 'cls') return this.told(left, type, withoutNull, (t) => t);
    return [this.now, this.now.copy()];
  }
  /** What $x::class and get_class($x) are about. */
  classAsked(n) {
    if (n.t === 'class_constant_access_expression' && this.text(n.k[1]).toLowerCase() === 'class' && !NAME.test(n.k[0].t)) return n.k[0]; // prettier-ignore
    if (n.t !== 'function_call_expression' || !/^\\?get_class$/i.test(this.text(field(n, 'function')))) return null;
    return field(n, 'arguments')?.k[0]?.k.at(-1) || null;
  }
  testBy(name, n) {
    const nodes = (field(n, 'arguments')?.k || []).map((a) => a.k.at(-1)).filter(Boolean); // isset($a, ) is still being written
    const [first, second] = nodes;
    if (!first) return [this.now, this.now.copy()];
    if (name === 'isset') {
      const yes = this.now;
      let no = yes.copy();
      for (const k of nodes) {
        const type = this.ex(k);
        const key = this.keyOf(k);
        if (key) yes.tell(key, withoutNull(type));
        // What stands before the last arrow is no null either.
        for (
          let on = k.t.endsWith('access_expression') ? field(k, 'object') : null;
          on;
          on = /access_expression$/.test(on.t) ? field(on, 'object') : null
        ) {
          // prettier-ignore
          const path = this.keyOf(on);
          if (path && yes.vars.has(path)) yes.tell(path, withoutNull(yes.vars.get(path)));
        }
        if (nodes.length > 1) no = no.copy();
      }
      if (nodes.length === 1 && this.keyOf(first)) no.tell(this.keyOf(first), this.dryly(first));
      return [yes, no];
    }
    const type = this.ex(first);
    const given = second ? this.ex(second) : null;
    for (const k of nodes.slice(2)) this.ex(k);
    if (name === 'empty') return this.told(first, type, whenFalse, whenTrue);
    if (name === 'is_a' || name === 'is_subclass_of') {
      if (given?.k !== 'cls' || !given.of) return [this.now, this.now.copy()];
      const isName = partsOf(type).some((t) => t.k === 'cls' || (t.k === 'one' && t.x === 'string'));
      return this.told(first, type, (t) => (isName ? nameOf(given.of) : both(t, given.of)), (t) => (isName ? t : without(t, given.of))); // prettier-ignore
    }
    if (name === 'is_null') return this.told(first, type, () => NULL, withoutNull);
    const fits = TESTS.get(name);
    if (!fits) return [this.now, this.now.copy()];
    return this.told(first, type, (t) => (t ? only(t, (u) => fits(u) !== false) : fits.type || null), (t) => (t ? only(t, (u) => fits(u) !== true) : t)); // prettier-ignore
  }

  /** What an expression is remembered by, if it is one that gives the same when it is asked again. */
  keyOf(n) {
    if (!n || n.e - n.s > MOST_PATH) return null;
    switch (n.t) {
      case 'variable_name':
        return this.text(n);
      case 'parenthesized_expression':
        return this.keyOf(n.k[0]);
      case 'assignment_expression':
        return this.keyOf(field(n, 'left'));
      case 'member_access_expression':
      case 'nullsafe_member_access_expression': {
        const on = this.keyOf(field(n, 'object'));
        return on && field(n, 'name')?.t === 'name' ? `${on}->${this.text(field(n, 'name'))}` : null;
      }
      case 'member_call_expression':
      case 'nullsafe_member_call_expression': {
        const on = this.keyOf(field(n, 'object'));
        const list = field(n, 'arguments');
        if (!on || field(n, 'name')?.t !== 'name' || !list || !list.k.every((a) => isSimple(a.k.at(-1)))) return null;
        return `${on}->${this.text(field(n, 'name'))}${this.text(list).replace(/\s/g, '')}`;
      }
      case 'scoped_property_access_expression':
        return this.text(n).replace(/\s/g, '');
      case 'subscript_expression': {
        const on = this.keyOf(n.k[0]);
        return on && isSimple(n.k[1]) ? `${on}[${this.text(n.k[1])}]` : null;
      }
      default:
        return null;
    }
  }
}
const isSimple = (n) => Boolean(n) && /^(variable_name|string|integer|name|class_constant_access_expression)$/.test(n.t);

const STATEMENT =
  /^(program|compound_statement|colon_block|expression_statement|echo_statement|text_interpolation|declaration_list|else_clause|php_tag|php_end_tag|text|empty_statement|named_label_statement|goto_statement|attribute_list)$/;
const LITERAL = new Map(
  Object.entries({
    string: one('string'),
    encapsed_string: one('string'),
    heredoc: one('string'),
    nowdoc: one('string'),
    shell_command_expression: one('string'),
    integer: one('int'),
    float: one('float'),
    boolean: one('bool'),
    null: NULL,
    print_intrinsic: one('int'),
    update_expression: one('int'),
  }),
);

/** Checks that come with PHP: does a type pass? null if that depends. */
const isOne = (...names) => Object.assign((t) => (t.k === 'one' ? names.includes(t.x) || (/^(number|object)$/.test(t.x) ? null : false) : false), { type: one(names[0]) }); // prettier-ignore
const TESTS = new Map([
  ['isset', null],
  ['empty', null],
  ['is_a', null],
  ['is_subclass_of', null],
  ['is_null', null],
  ['is_object', (t) => /^(obj|and|fn)$/.test(t.k) || (t.k === 'one' && t.x === 'object') || (t.k === 'par' ? null : false)],
  ['is_array', Object.assign((t) => (t.k === 'arr' ? true : t.k === 'par' ? null : false), { type: array() })],
  ['is_string', Object.assign((t) => t.k === 'cls' || isOne('string')(t), { type: one('string') })],
  ['is_int', isOne('int')],
  ['is_integer', isOne('int')],
  ['is_long', isOne('int')],
  ['is_float', isOne('float')],
  ['is_double', isOne('float')],
  ['is_bool', isOne('bool', 'true', 'false')],
  ['is_scalar', (t) => t.k === 'cls' || (t.k === 'one' && !/^(null|void|object|resource)$/.test(t.x))],
  ['is_numeric', (t) => (t.k === 'one' ? (/^(int|float|number)$/.test(t.x) ? true : t.x === 'string' ? null : false) : false)],
  ['is_resource', isOne('resource')],
  ['is_iterable', (t) => t.k === 'arr' || (t.k === 'obj' || t.k === 'and' ? null : false)],
  ['is_countable', (t) => t.k === 'arr' || (t.k === 'obj' || t.k === 'and' ? null : false)],
  ['is_callable', (t) => t.k === 'fn' || (t.k === 'one' && t.x !== 'string' && t.x !== 'object' ? false : null)],
]);

/** What is left when a check has failed. */
function without(t, of) {
  if (!t || !of) return t;
  const isIn = (u) => partsOf(of).some((o) => o === u || (u.k === 'obj' && o.k === 'obj' && isA(u, o) === true));
  return only(t, (u) => !isIn(u) && !(u.k === 'and' && of.k === 'obj' && u.all.some(isIn)));
}
/** One or the other. When only one of them is known, that is still the best guess for a call. */
const joined = (a, b) => (a && b ? either([a, b]) : null);

/** What an array has under a key, or whatever else stands before [ ]. */
function partAt(type, key) {
  const all = partsOf(withoutNull(type));
  if (all.length > 1) return either(all.map((t) => partAt(t, key)));
  const [t] = all;
  if (t?.k === 'arr') return key !== null && t.parts ? (t.parts.get(key) ?? null) : t.of === NONE ? null : t.of;
  if (t?.k !== 'obj') return null;
  const hit = t.d?.find('methods', 'offsetget');
  if (!hit?.m) return elementOf(t);
  return put(hit.m.gives, bindings(hit.m.of, hit.args.map((a) => put(a, bindings(t.d, t.args)))), t) || elementOf(t); // prettier-ignore
}
const turned = ([yes, no]) => [no, yes];
const plain = (t) => (t?.isThis ? { ...t, isThis: false } : t);

/** Learns from what is given for a parameter what the type parameters in it stand for. */
function learn(wanted, given, known) {
  if (!wanted || !given) return;
  if (wanted.k === 'par') {
    const old = known.get(wanted.id);
    if (given.k !== 'none') known.set(wanted.id, old ? either([old, given]) : given);
    return;
  }
  if (wanted.k === 'or') {
    const others = wanted.all.filter((t) => t.k !== 'par');
    const own = wanted.all.find((t) => t.k === 'par');
    const rest = [];
    for (const g of partsOf(given)) {
      const fit = others.find((t) => t.k === g.k && (t.k !== 'one' || t.x === g.x) && (t.k !== 'obj' || isA(g, t) === true));
      if (fit) learn(fit, g, known);
      else rest.push(g);
    }
    if (own && rest.length) learn(own, either(rest), known);
    return;
  }
  if (given.k === 'or') {
    for (const g of given.all) if (g.k === wanted.k) learn(wanted, g, known);
    return;
  }
  if (wanted.k === 'arr') {
    learn(wanted.of, elementOf(given), known);
    if (given.k === 'arr') learn(wanted.key, given.key, known);
    if (wanted.parts && given.parts) for (const [k, t] of wanted.parts) learn(t, given.parts.get(k) || null, known);
  } else if (wanted.k === 'cls' && given.k === 'cls') learn(wanted.of, given.of, known);
  else if (wanted.k === 'fn' && given.k === 'fn') {
    learn(wanted.gives, given.gives, known);
    wanted.takes.forEach((t, i) => learn(t, given.takes[i] || null, known));
  } else if (wanted.k === 'obj' && given.k === 'obj') argsAs(given, wanted.x).forEach((a, i) => learn(wanted.args[i], a, known));
  else if (wanted.k === 'obj' && wanted.args.length && given.k === 'arr') learn(wanted.args.at(-1), given.of, known);
}

/** The classes that use a trait, also by way of another trait. */
function usersOf(program, d, depth = 0) {
  if (d.kind !== 'trait' || depth > 8) return [];
  if (!program.users) {
    program.users = new Map();
    for (const t of program.types)
      for (const x of t.traits) {
        const key = program.classOf(x, t.file);
        if (key) program.users.set(key, [...(program.users.get(key) || []), t]);
      }
  }
  return (program.users.get(d) || []).flatMap((u) => (u.kind === 'trait' ? [u, ...usersOf(program, u, depth + 1)] : [u]));
}
/** A method of an object: { m, args }, or { gives } for one that only a comment tells of, or null. */
function methodOf(program, t, key) {
  const hit = t.d.find('methods', key);
  // What a trait only asks for, its classes have.
  const real = t.d.kind === 'trait' && (!hit?.m || hit.m.isAbstract) ? agreed(usersOf(program, t.d), 'methods', key) : null;
  if (real) return real;
  if (t.d.kind === 'trait' && hit?.m) {
    const users = usersOf(program, t.d).filter((u) => u.kind !== 'trait');
    const theirs = users.map((u) => u.find('methods', key)?.m);
    if (users.length && theirs.every((m) => m && m !== hit.m)) return agreed(users, 'methods', key);
  }
  if (hit?.m) return { m: hit.m, args: hit.args.map((a) => put(a, bindings(t.d, t.args))) };
  if (hit === 'outside') return null;
  const magic = magicOf(t.d, key);
  if (magic) return { gives: put(magic.type, bindings(t.d, t.args), t) };
  const mixed = mixedIn(program, t, key);
  return mixed;
}
/** What all the classes mean by a name, or null. Traits among them may know nothing of it. */
function agreed(users, what, key) {
  const hits = users.map((u) => [u, u.find(what, key)]).filter(([u, h]) => u.kind !== 'trait' || h?.m); // prettier-ignore
  const [first] = hits.map(([, h]) => h).filter((h) => h?.m);
  return first && hits.every(([, h]) => h?.m === first.m) ? first : null;
}
/** @method Shop find(int $id) */
function magicOf(d, key, depth = 0) {
  d.magics ||= new Map(
    (d.tags.get('method') || []).flatMap((said) => {
      const text = said.replace(/^static\s+(?=[\\\w$?(]+[^(]*\s+\w+\s*\()/, '');
      const direct = /^(\w+)\s*\(/.exec(text);
      const { type, rest } = direct ? { type: null, rest: text } : typeAt(text);
      const name = /^&?\s*(\w+)\s*[(<]/.exec(rest)?.[1];
      return name ? [[name.toLowerCase(), type]] : [];
    }),
  );
  if (d.magics.has(key)) return { type: typeOfDoc(d.magics.get(key), d.ctx) };
  for (const t of depth < 30 ? d.above() : []) {
    const hit = t.d && t.d !== d && magicOf(t.d, key, depth + 1);
    if (hit) return hit;
  }
  return null;
}
/** @mixin Builder: what is not found in the class itself is looked for there. */
function mixedIn(program, t, key, depth = 0) {
  if (depth > 5) return null;
  t.d.mixins ||= [t.d, ...[...t.d.kin().keys()].map((x) => program.classOf(x, t.d.file)).filter(Boolean)].flatMap((d) =>
    (d.tags.get('mixin') || []).map((said) => typeOfDoc(typeAt(said).type, d.ctx)),
  );
  for (const m of t.d.mixins) {
    if (m?.k !== 'obj' || !m.d || m.d === t.d) continue;
    const hit = m.d.find('methods', key);
    if (hit?.m) return { m: hit.m, args: hit.args.map((a) => put(a, bindings(m.d, m.args))) };
    const other = mixedIn(program, m, key, depth + 1);
    if (other) return other;
  }
  return null;
}
/** The class that a method of one of PHP's own classes gives. */
function builtinMethod(t, name) {
  for (const x of [t.x, ...(t.d?.kin().keys() || [])]) {
    const known = builtin(x);
    for (const a of known ? [x, ...known.above] : []) {
      const gives = builtin(a)?.methods.get(name);
      if (gives) return gives;
    }
  }
  return null;
}
