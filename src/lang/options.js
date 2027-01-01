// Objects that say in groups what they can do, as components of Vue without `setup` and stores of Pinia do:
//   export default { extends: Base, data() {}, computed: { total() {} }, methods: { add() { this.total } } }
// What stands in these groups belongs to `this`. The rest does not: this.created is no hook, and {{ style }} no option.
import { field } from '../parse.js';

const OF_THIS = /^(methods|computed|actions|getters)$/;
const APART = /^(watch|filters|mutations)$/; // groups that are not reached through `this`
/** What Vue calls by itself, and what it reads. */
const HOOK =
  /^(data|state|props|watch|render|created|mounted|updated|destroyed|unmounted|before(Create|Mount|Update|Destroy|Unmount)|activated|deactivated|errorCaptured|serverPrefetch)$/;
const MAKES = /^(defineComponent|defineNuxtComponent|defineStore|(Vue|app)\.(extend|component|mixin))$/;
const isWrapped = (n) => /^(as_expression|satisfies_expression|parenthesized_expression)$/.test(n?.t);
const keyOf = (p) => (p.t === 'pair' ? field(p, 'key') : p.t === 'shorthand_property_identifier' ? p : field(p, 'name'));
const valueOf = (p) => (p.t === 'pair' ? field(p, 'value') : null);

/** The object in `{} as X`, and in defineComponent({}): { obj, by: 'defineComponent' } */
export function objectIn(v, text) {
  while (isWrapped(v)) v = v.k[0];
  const by = v?.t === 'call_expression' ? text(field(v, 'function')) : '';
  const obj = MAKES.test(by) ? field(v, 'arguments')?.k.find((a) => a.t === 'object') : v;
  return obj?.t === 'object' ? { obj, by } : null;
}

/** @param walk the walker for JavaScript; what is in `obj` belongs to `owner`. Gives false for an object like any other. */
export function readOptions(walk, obj, owner, isComponent) {
  const { x } = walk;
  const { f } = x;
  const entries = obj.k.map((p) => ({ p, v: valueOf(p), name: keyOf(p) ? walk.plain(keyOf(p)) : '' }));
  const isGroup = (e) => e.v?.t === 'object' && (OF_THIS.test(e.name) || APART.test(e.name));
  const isBase = (e) => /^(extends|mixins)$/.test(e.name) && /^(identifier|array)$/.test(e.v?.t);
  const isSetup = (e) => isComponent && e.name === 'setup' && field(e.p, 'body')?.t === 'statement_block';
  if (!entries.some((e) => isGroup(e) || isBase(e) || isSetup(e))) return false;
  if (!f.members.has(owner)) f.members.set(owner, new Map());
  f.byThisOnly.add(owner);
  // Before all of them stands what has the same name there: fetch() {}, methods: { fetch() {} }
  const ofThis = entries.filter((e) => isGroup(e) && OF_THIS.test(e.name));
  const grouped = new Set(ofThis.flatMap((e) => e.v.k.flatMap((p) => (keyOf(p) ? [walk.plain(keyOf(p))] : []))));
  const bases = { mixins: [], extends: [] };
  for (const e of entries) {
    if (isGroup(e)) {
      for (const p of e.v.k)
        if (e.name === 'watch') watcher(walk, p, owner);
        else if (e.name !== 'filters' || !named(walk, p)) member(walk, p, OF_THIS.test(e.name) ? owner : e.name);
      continue;
    }
    for (const name of heldBy(walk, e)) f.ownFields.add(`${owner}.${name}`);
    if (isBase(e)) bases[e.name] = (e.v.t === 'array' ? e.v.k : [e.v]).filter((b) => b.t === 'identifier').map((b) => x.text(b));
    if (!isSetup(e) || !setup(walk, e.p)) walk.property(e.p, owner, !isComponent && !HOOK.test(e.name) && !grouped.has(e.name));
  }
  // Of two mixins the last one counts, and all of them go before what is extended.
  const all = [...bases.mixins.reverse(), ...bases.extends];
  if (all.length) f.bases.set(owner, all);
  for (const group of ['watch', 'filters', 'mutations']) if (f.members.has(group)) f.byThisOnly.add(group);
  return true;
}

/** The names of the values that `props`, `inject` and what `data()` returns give to `this`. */
function heldBy(walk, { p, v, name }) {
  const keys = (o) => o.k.flatMap((one) => (keyOf(one) ? [walk.plain(keyOf(one))] : []));
  if (/^(props|inject)$/.test(name) && v?.t === 'object') return keys(v);
  if (/^(props|inject)$/.test(name) && v?.t === 'array') return v.k.filter((s) => s.t === 'string').map((s) => walk.str(s));
  if (!/^(data|state)$/.test(name)) return [];
  let body = field(v || p, 'body');
  if (body?.t === 'statement_block') body = body.k.find((s) => s.t === 'return_statement')?.k[0];
  while (isWrapped(body)) body = body.k[0];
  return body?.t === 'object' ? keys(body) : [];
}

/** The names that statements declare, not looking into what is in them. */
function declaredIn(nodes, text) {
  const names = [];
  const pattern = (n) => {
    if (/^(identifier|shorthand_property_identifier_pattern)$/.test(n.t)) names.push(text(n));
    else for (const c of n.k) if (c.f !== 'key' && c.f !== 'right') pattern(c);
  };
  for (const n of nodes) {
    const d = n.t === 'export_statement' ? field(n, 'declaration') : n;
    if (/^(function|class|generator_function)_declaration$/.test(d?.t)) names.push(text(field(d, 'name')));
    else if (/^(lexical|variable)_declaration$/.test(d?.t))
      for (const one of d.k) if (one.t === 'variable_declarator') pattern(field(one, 'name'));
  }
  return names;
}

/**
 * setup(props) { function add() {} return { add } }: what stands in it is like the script of <script setup>. But not
 * where the file has other things of these names.
 */
function setup(walk, p) {
  const { x } = walk;
  const text = (n) => x.text(n);
  const body = field(p, 'body');
  const names = declaredIn(body.k, text);
  let root = p;
  while (root.p) root = root.p;
  const others = (walk.declaredAtTop ||= new Set(declaredIn(root.k, text)));
  if (!names.length || names.some((n) => others.has(n) || x.f.top.has(n) || x.f.bind.has(n))) return false;
  x.scoped(() => {
    for (const c of field(p, 'parameters')?.k || []) walk.pattern(c);
    for (const n of body.k) {
      walk.top(n);
      if (n.t !== 'return_statement' || n.k[0]?.t !== 'object') continue;
      for (const g of n.k[0].k) {
        const v = valueOf(g) || g;
        if (/^(shorthand_property_)?identifier$/.test(v.t)) x.f.parts.set(walk.plain(keyOf(g)), x.text(v));
      }
    }
  });
  return true;
}

/** filters: { short, long: inFull }, where the functions stand somewhere else */
function named(walk, p) {
  const v = valueOf(p) || p;
  if (!/^(shorthand_property_)?identifier$/.test(v.t)) return false;
  (walk.x.f.filters ||= new Map()).set(walk.plain(keyOf(p)), walk.x.text(v));
  walk.body(v);
  return true;
}

/** total() {}, total: function () {}, total: { get() {}, set(v) {} } */
function member(walk, p, owner) {
  const v = valueOf(p);
  if (v?.t !== 'object') return walk.property(p, owner);
  const s = walk.x.def(walk.plain(keyOf(p)), 'method', p, keyOf(p), owner);
  return walk.x.within(s, () => walk.body(v));
}

/** What runs when a value changes has the name of the value, and nobody can call it. */
function watcher(walk, p, owner) {
  const { x } = walk;
  const key = keyOf(p);
  const v = valueOf(p);
  if (!key || key === p || v?.t === 'identifier') return walk.body(p);
  const byName = (n) => n?.t === 'string' && x.want({ s: n.s + 1, e: n.e - 1 }, { type: owner });
  if (v?.t === 'string') return byName(v); // total: 'refresh'
  const s = x.def(walk.plain(key), 'method', p, key, 'watch');
  x.f.members.get('watch').delete(walk.plain(key));
  return x.within(s, () => {
    if (v?.t === 'object')
      for (const o of v.k) if (o.t === 'pair' && x.text(field(o, 'key')) === 'handler') byName(field(o, 'value'));
    if (v && !walk.isFn(v)) walk.body(v);
    else walk.fnInner(v || p);
  });
}
