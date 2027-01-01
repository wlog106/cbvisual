// The first pass over PHP: every class, function and constant, with what classes hold. Bodies are left for the second.
import { child, field } from '../parse.js';
import { each } from './walk.js';
import { Callable, ClassDef, Section, classNamed, decided, typeOfDoc, typeOfNode, varAbove } from './php-names.js';
import { docBefore, paramsIn } from './php-doc.js';

const NOTHING = { k: [] };
export const CLASS_KIND = {
  __proto__: null,
  class_declaration: 'class',
  interface_declaration: 'interface',
  trait_declaration: 'trait',
  enum_declaration: 'enum',
  anonymous_class: 'class',
};

/** if (!function_exists('total')) { ... } or if (PHP_VERSION_ID < 80000) { ... } */
const IF_MISSING =
  /!\s*\\?(function|class|interface|trait|enum)_exists\b|!\s*\\?defined\b|\bPHP_VERSION(_ID)?\s*<|\bversion_compare\b[^)]*['"](<|lt)/i;

/** What a file has at a place: f.php.at is offset -> namespace section, class or function. */
export class Declarer {
  constructor(program, f) {
    this.program = program;
    this.f = f;
    f.php = { at: new Map() };
  }
  text(n) {
    return n ? this.f.src.slice(n.s, n.e) : '';
  }
  def(name, kind, node, id, parent, recv) {
    const { table } = this.program;
    const sym = table.def(this.f, name, kind, node, id, parent);
    if (recv) table.syms[sym].recv = recv;
    return sym;
  }
  file(root) {
    this.section = new Section(this.f, '');
    this.f.php.at.set('#', this.section);
    this.inside(root, -1, false);
  }
  /** isDeep: inside a function, where what is declared gets no box of its own. */
  inside(n, parent, isDeep) {
    for (const k of n.k) {
      const old = this.isSpare;
      this.isSpare ||= k.t === 'if_statement' && IF_MISSING.test(this.text(field(k, 'condition')));
      if (k.t === 'namespace_definition') this.space(k, parent);
      else if (k.t === 'namespace_use_declaration') this.use(k);
      else if (CLASS_KIND[k.t]) this.type(k, parent, isDeep);
      else if (k.t === 'function_definition') this.func(k, parent);
      else if (k.t === 'const_declaration') this.constants(k, parent);
      else {
        if (k.t === 'function_call_expression' && this.text(field(k, 'function')).replace(/^\\/, '').toLowerCase() === 'define') this.define(k, parent); // prettier-ignore
        this.inside(k, parent, isDeep || /^(anonymous_function|arrow_function)$/.test(k.t));
      }
      this.isSpare = old;
    }
  }
  /** `namespace A;` goes on to the end of the file or the next one, `namespace A { }` to the bracket. */
  space(n, parent) {
    const old = this.section;
    this.section = new Section(this.f, this.text(field(n, 'name')).replace(/\s/g, ''));
    this.f.php.at.set(n.s, this.section);
    const body = field(n, 'body');
    if (!body) return;
    this.inside(body, parent, false);
    this.section = old;
  }
  use(n) {
    for (const { kind, full, alias } of importsIn(n, this.f.src)) {
      const { classes, functions, constants } = this.section;
      if (kind === 'function') functions.set(alias.toLowerCase(), full);
      else if (kind === 'const') constants.set(alias, full);
      else classes.set(alias.toLowerCase(), full);
    }
  }
  constants(n, parent) {
    for (const e of n.k) {
      if (e.t !== 'const_element') continue;
      const id = e.k[0];
      const name = this.text(id);
      const sym = this.def(name, 'const', e, id, parent);
      this.constant(this.section.inSpace(name), { name, file: this.f, sym });
    }
  }
  define(n, parent) {
    const first = field(n, 'arguments')?.k[0]?.k[0];
    const id = first && /^(string|encapsed_string)$/.test(first.t) && first.k.length === 1 ? first.k[0] : null;
    const name = this.text(id);
    if (!/^\\?[\w\x80-\uffff]+(\\[\w\x80-\uffff]+)*$/.test(name)) return;
    const last = name.slice(name.lastIndexOf('\\') + 1);
    const at = { s: id.e - last.length, e: id.e };
    this.constant(name.replace(/^\\/, ''), { name: last, file: this.f, sym: this.def(last, 'const', n, at, parent) });
  }
  /** The namespace of a constant is written as one likes, the constant itself is not. */
  constant(full, d) {
    this.program.add(this.program.constants, constantKey(full), d);
  }
  func(n, parent) {
    const id = field(n, 'name');
    if (!id) return;
    const name = this.text(id);
    const key = this.section.inSpace(name).toLowerCase();
    const sym = this.def(name, 'func', n, id, parent);
    const d = new Callable(this.program, {
      name,
      key,
      file: this.f,
      section: this.section,
      sym,
      node: n,
      how: { isSpare: this.isSpare },
    });
    this.program.add(this.program.functions, key, d);
    this.f.php.at.set(n.s, d);
    this.inside(field(n, 'body') || NOTHING, sym, true);
  }
  type(n, parent, isDeep) {
    const { f, program, section } = this;
    const kind = CLASS_KIND[n.t];
    const isNameless = n.t === 'anonymous_class';
    const id = isNameless ? null : field(n, 'name');
    if (!id && !isNameless) return;
    const name = isNameless ? '' : this.text(id);
    const key = isNameless ? `class@${f.id}:${n.s}` : section.inSpace(name).toLowerCase();
    // A class without a name has no box; its methods have one if they do not stand in a function.
    const isShown = !(isNameless && isDeep);
    const sym = isNameless ? null : this.def(name, kind, n, id, parent);
    const doc = isNameless ? '' : docBefore(f.src, n.s);
    const d = new ClassDef(program, { name, key, kind, file: f, section, sym, doc });
    d.isShown = isShown;
    d.isSpare = this.isSpare;
    f.php.at.set(n.s, d);
    if (!isNameless) {
      program.add(program.classes, key, d);
      program.types.push(d);
    }
    const keysIn = (clause) => (clause?.k || []).filter((k) => /name$/.test(k.t)).map((k) => section.fullName(this.text(k)).toLowerCase()); // prettier-ignore
    const extended = keysIn(child(n, 'base_clause'));
    if (kind === 'interface') d.interfaces = extended;
    else [d.parent = null] = extended;
    d.interfaces.push(...keysIn(child(n, 'class_interface_clause')));
    if (isNameless) this.inside(field(n, 'arguments') || child(n, 'arguments') || NOTHING, parent, isDeep);
    const up = sym ?? parent;
    for (const m of (field(n, 'body') || NOTHING).k) this.member(d, m, up);
  }
  member(d, m, parent) {
    const { f, program, section } = this;
    const has = (what) => m.k.some((k) => k.t === `${what}_modifier`);
    const recv = d.name || undefined;
    if (m.t === 'use_declaration') this.traits(d, m);
    else if (m.t === 'const_declaration') {
      for (const e of m.k) {
        if (e.t !== 'const_element') continue;
        const name = this.text(e.k[0]);
        const sym = d.isShown ? this.def(name, 'const', e, e.k[0], parent, recv) : null;
        d.constants.set(name, { name, of: d, file: f, sym, node: e, type: () => typeOfNode(field(m, 'type'), d.ctx) });
      }
    } else if (m.t === 'enum_case') {
      const id = field(m, 'name');
      const name = this.text(id);
      if (id) d.constants.set(name, { name, of: d, file: f, sym: this.def(name, 'const', m, id, parent, recv), node: m, isCase: true, type: () => ({ ...d.self, isThis: false }) }); // prettier-ignore
    } else if (m.t === 'property_declaration') {
      for (const e of m.k) {
        const id = e.t === 'property_element' && field(e, 'name');
        if (!id) continue;
        const name = this.text(id);
        const written = () => typeOfNode(field(m, 'type'), d.ctx);
        const type = () => decided(written(), varAbove(f.src, m.s, d.ctx, name));
        d.properties.set(name.slice(1), { name, of: d, type, written, isStatic: has('static'), node: e });
      }
    } else if (m.t === 'method_declaration') {
      const id = field(m, 'name');
      if (!id) return;
      const name = this.text(id);
      const key = name.toLowerCase();
      const sym = d.isShown ? this.def(name, key === '__construct' ? 'constructor' : 'method', m, id, parent, recv) : null;
      const how = { isStatic: has('static'), isAbstract: has('abstract') || d.kind === 'interface' };
      const made = new Callable(program, { name, key, file: f, section, sym, node: m, of: d, how });
      if (!d.methods.has(key)) d.methods.set(key, made);
      f.php.at.set(m.s, made);
      if (key === '__construct') this.promoted(d, made, m);
      this.inside(field(m, 'body') || NOTHING, sym ?? parent, true);
    } else each(m, (k) => this.inside(k, parent, true));
  }
  /** function __construct(private Shop $shop): a parameter that is a property as well */
  promoted(d, made, m) {
    for (const [i, p] of (field(m, 'parameters')?.k || []).entries()) {
      if (p.t !== 'property_promotion_parameter' || !field(p, 'name')) continue;
      const name = this.text(field(p, 'name')).replace(/^&/, '');
      d.properties.set(name.slice(1), { name, of: d, type: () => made.takes[i]?.type || null, written: () => typeOfNode(field(p, 'type'), d.ctx), node: p }); // prettier-ignore
    }
  }
  /** use Walks, Talks { Walks::go insteadof Talks; Talks::go as private talkGo; } */
  traits(d, n) {
    const { section } = this;
    const full = (k) => section.fullName(this.text(k)).toLowerCase();
    // @use Repository<Shop> may stand above it, and not above the class.
    const doc = docBefore(this.f.src, n.s);
    if (doc.includes('@')) d.doc += doc;
    for (const k of n.k) if (/name$/.test(k.t)) d.traits.push(full(k));
    for (const rule of child(n, 'use_list')?.k || []) {
      const [what, ...others] = rule.k;
      const isFull = what?.t === 'class_constant_access_expression';
      const name = this.text(isFull ? what.k[1] : what).toLowerCase();
      if (rule.t === 'use_instead_of_clause') for (const o of others) d.without.add(`${full(o)}::${name}`);
      else if (rule.t === 'use_as_clause') {
        const as = others.find((k) => k.t === 'name');
        if (as) d.renamed.set(this.text(as).toLowerCase(), { trait: isFull ? full(what.k[0]) : null, name });
      }
    }
  }
}

/** The namespace in small letters, the name as it is. */
export function constantKey(full) {
  const at = full.lastIndexOf('\\') + 1;
  return full.slice(0, at).toLowerCase() + full.slice(at);
}

/** use A\{B, C as D, function e}: [{ kind, full, alias, node }] */
export function importsIn(n, src) {
  const out = [];
  const text = (k) => src.slice(k.s, k.e).replace(/\s/g, '');
  const outer = /^use\s+(function|const)\s/i.exec(src.slice(n.s, n.e))?.[1];
  const group = child(n, 'namespace_use_group');
  const prefix = group ? `${text(child(n, 'namespace_name') || group).replace(/\\$/, '')}\\` : '';
  for (const c of (group || n).k) {
    if (c.t !== 'namespace_use_clause') continue;
    const node = c.k.find((k) => k.f !== 'alias' && /name$/.test(k.t));
    if (!node) continue;
    const own = /^(function|const)\s/i.exec(src.slice(c.s, c.e))?.[1];
    const full = (prefix + text(node)).replace(/^\\/, '');
    const as = field(c, 'alias');
    const alias = as ? text(as) : full.slice(full.lastIndexOf('\\') + 1);
    out.push({ kind: (own || outer || 'class').toLowerCase(), full, alias, node });
  }
  return out;
}

/** The type of a property: as declared, as a comment of the class has it, or as the constructor sets it. */
export function propertyType(d, name) {
  const nearest = ownSaid(d, name);
  if (nearest) return { hit: null, type: nearest };
  const hit = d.find('properties', name);
  if (hit?.m) return { hit, type: hit.m.type() };
  const said = saidOf(d, name);
  return said ? { hit: null, type: said } : null;
}
function ownSaid(d, name) {
  if (d.properties.has(name)) return null;
  d.magic ||= new Map(['property', 'property-read'].flatMap((tag) => [...paramsIn(d.tags, tag)]));
  const type = d.magic.get(`$${name}`);
  return type ? typeOfDoc(type, d.ctx) : null;
}
/** @property Shop $shop, on the class or on one above it */
function saidOf(d, name, depth = 0) {
  d.magic ||= new Map(['property', 'property-read'].flatMap((tag) => [...paramsIn(d.tags, tag)]));
  const type = d.magic.get(`$${name}`);
  if (type) return typeOfDoc(type, d.ctx);
  for (const t of depth < 30 ? d.above() : []) {
    const theirs = t.d && t.d !== d && saidOf(t.d, name, depth + 1);
    if (theirs) return theirs;
  }
  return null;
}
export { classNamed };
