// Objects that say in groups what they can do, as components of Vue without `setup` and stores of Pinia do:
//   export default { extends: Base, data() {}, computed: { total() {} }, methods: { add() { this.total } } }
// Whatever stands in a group belongs to `this`.
import { field } from '../parse.js';

const GROUP = /^(methods|computed|actions|getters|mutations|filters)$/;
const MAKES = /^(defineComponent|defineNuxtComponent|defineStore|(Vue|app)\.(extend|component|mixin))$/;
const isWrapped = (n) => /^(as_expression|satisfies_expression|parenthesized_expression)$/.test(n?.t);

/** The object in `{} as X`, and in defineComponent({}). */
export function objectIn(v, text) {
  while (isWrapped(v)) v = v.k[0];
  if (v?.t === 'call_expression' && MAKES.test(text(field(v, 'function'))))
    return field(v, 'arguments')?.k.find((a) => a.t === 'object');
  return v?.t === 'object' ? v : undefined;
}

/** @param walk the walker for JavaScript; what is in `obj` belongs to `owner` */
export function readOptions(walk, obj, owner) {
  const { x } = walk;
  const { f } = x;
  if (!f.members.has(owner)) f.members.set(owner, new Map());
  const entries = obj.k.map((p) => ({
    p,
    key: p.t === 'pair' ? field(p, 'key') : field(p, 'name'),
    v: p.t === 'pair' ? field(p, 'value') : null,
  }));
  const nameOf = ({ key }) => (key ? walk.plain(key) : '');
  const isOwn = (e) => e.v?.t === 'object' && GROUP.test(nameOf(e));
  const isWatch = (e) => e.v?.t === 'object' && nameOf(e) === 'watch';
  const isBase = (e) => /^(extends|mixins)$/.test(nameOf(e)) && /^(identifier|array)$/.test(e.v?.t);
  const isSetup = (e) => nameOf(e) === 'setup' && field(e.p, 'body')?.t === 'statement_block';
  if (!entries.some((e) => isOwn(e) || isWatch(e) || isBase(e) || isSetup(e))) return false;
  for (const e of entries) {
    if (isOwn(e)) for (const p of e.v.k) member(walk, p, owner);
    else if (isWatch(e)) for (const p of e.v.k) watcher(walk, p, owner);
    else if (isSetup(e)) setup(walk, e.p, owner);
    else {
      if (isBase(e)) {
        const names = (e.v.t === 'array' ? e.v.k : [e.v]).filter((b) => b.t === 'identifier').map((b) => x.text(b));
        f.bases.set(owner, [...(f.bases.get(owner) || []), ...names]);
      }
      walk.property(e.p, owner);
    }
  }
  return true;
}

/** setup(props) { function add() {} return { add } }: what stands in it is like the script of <script setup>. */
function setup(walk, p, owner) {
  const { x } = walk;
  x.scoped(() => {
    for (const c of field(p, 'parameters')?.k || []) walk.pattern(c);
    for (const n of field(p, 'body').k) {
      walk.top(n);
      if (n.t !== 'return_statement' || n.k[0]?.t !== 'object' || owner !== 'default') continue;
      for (const g of n.k[0].k) {
        const v = g.t === 'pair' ? field(g, 'value') : g;
        if (/^(shorthand_property_)?identifier$/.test(v.t))
          x.f.parts.set(g === v ? x.text(g) : walk.plain(field(g, 'key')), x.text(v));
      }
    }
  });
}

/** total() {}, total: function () {}, total: { get() {}, set(v) {} } */
function member(walk, p, owner) {
  const v = p.t === 'pair' ? field(p, 'value') : null;
  if (v?.t !== 'object') return walk.property(p, owner);
  const s = walk.x.def(walk.plain(field(p, 'key')), 'method', p, field(p, 'key'), owner);
  return walk.x.within(s, () => walk.body(v));
}

/** What runs when a value changes has the name of the value, and nobody can call it. */
function watcher(walk, p, owner) {
  const { x } = walk;
  const key = p.t === 'pair' ? field(p, 'key') : field(p, 'name');
  const v = p.t === 'pair' ? field(p, 'value') : null;
  if (!key || v?.t === 'identifier') return walk.body(p);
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
