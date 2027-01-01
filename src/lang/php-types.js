// What is known of a value in PHP. null is: nothing at all. Otherwise it is one of these:
//   { k: 'obj', x, d, args }     an object: x is its class by name, d the class itself if the repository has it
//   { k: 'one', x }              int, string, null and the like
//   { k: 'arr', of, key, parts } an array; parts holds what is known of single keys
//   { k: 'fn', takes, gives }    something that can be called
//   { k: 'cls', of }             the name of a class: Shop::class
//   { k: 'or' | 'and', all }     one of these, or all of them at once
//   { k: 'par', id, x, limit }   a type parameter
//   { k: 'none' }                what an empty array holds

export const NONE = { k: 'none' };
const ones = new Map();
export function one(x) {
  if (!ones.has(x)) ones.set(x, { k: 'one', x });
  return ones.get(x);
}
export const NULL = one('null');
const MOST_DEPTH = 6;
/** An array in an array in an array: [$x, $x] of [$x, $x] and so on would be written out for ever. */
const depthOf = (t) =>
  t?.k === 'arr' ? t.depth : t?.all ? Math.max(0, ...t.all.map(depthOf)) : t?.k === 'fn' ? depthOf(t.gives) : 0;
export function array(of = null, key = null, parts = null) {
  const depth = 1 + Math.max(depthOf(of), ...(parts ? [...parts.values()].map(depthOf) : []));
  return depth > MOST_DEPTH ? { k: 'arr', of: null, key: null, parts: null, depth: 1 } : { k: 'arr', of, key, parts, depth };
}
export const object = (x, d = null, args = []) => ({ k: 'obj', x, d, args });
export const nameOf = (of) => ({ k: 'cls', of });
export const called = (takes, gives) => ({ k: 'fn', takes, gives });

const MOST = 16; // more kinds than that in one place say nothing any more
const same = (a, b) => a === b || (Boolean(a) && Boolean(b) && a.k === b.k && textOf(a) === textOf(b));

/** A type as text: two that read the same are the same. */
export function textOf(t, depth = 0) {
  if (!t) return '?';
  if (depth > 6) return '…';
  const list = (all) => all.map((a) => textOf(a, depth + 1)).join(',');
  if (t.k === 'obj')
    return `${t.isThis ? '$' : ''}${t.x}${t.args.length ? `<${list(t.args)}>` : ''}${t.of ? `*${textOf(t.of, depth + 1)}` : ''}`;
  if (t.k === 'one') return t.x;
  if (t.k === 'arr')
    return `[${textOf(t.of, depth + 1)}${t.parts ? `{${[...t.parts].map(([k, v]) => `${k}:${textOf(v, depth + 1)}`)}}` : ''}]`;
  if (t.k === 'fn') return `fn(${list(t.takes)}):${textOf(t.gives, depth + 1)}`;
  if (t.k === 'cls') return `class<${textOf(t.of, depth + 1)}>`;
  if (t.k === 'par') return t.id;
  if (t.k === 'none') return 'none';
  const all = t.all.map((a) => textOf(a, depth + 1)).sort();
  return `(${all.join(t.k === 'or' ? '|' : '&')})`;
}

/** Is an object of the one class always one of the other? null if that cannot be told. */
export function isA(t, other) {
  if (t.x === other.x) return true;
  if (!t.d) return null;
  if (t.d.kin().has(other.x)) return true;
  return t.d.isOpen() ? null : false;
}

/** The type of what may be the one or the other. */
export function either(types) {
  let all = [];
  for (const t of types) {
    if (!t) return null;
    for (const u of t.k === 'or' ? t.all : [t]) {
      if (u.k === 'none') continue;
      if (u.k === 'arr') {
        const at = all.findIndex((o) => o.k === 'arr');
        if (at !== -1) all[at] = bothArrays(all[at], u);
        else all.push(u);
        continue;
      }
      if (all.some((o) => same(o, u) || isWider(o, u))) continue;
      all = all.filter((o) => !isWider(u, o));
      all.push(u);
    }
  }
  if (!all.length) return types.length ? NONE : null;
  if (all.length === 1) return all[0];
  return all.length > MOST ? null : { k: 'or', all };
}
/** Shop says all that Corner says, when a Corner is a Shop. */
const isWider = (a, b) => a.k === 'obj' && b.k === 'obj' && !a.args.length && !a.of && isA(b, a) === true;
function bothArrays(a, b) {
  if (a === b) return a;
  const of = either([a.of, b.of]);
  let parts = null;
  if (a.parts && b.parts) {
    parts = new Map(a.parts);
    for (const [k, v] of b.parts) parts.set(k, parts.has(k) ? either([parts.get(k), v]) : v);
  } else if ((a.of?.k === 'none' && b.parts) || (b.of?.k === 'none' && a.parts)) parts = b.parts || a.parts;
  return array(of, either([a.key, b.key]), parts);
}

/** All at once: what a value is known to be, and what a check has told on top of that. */
export function both(a, b) {
  if (!a || !b) return a || b;
  if (a.k === 'none') return b; // whoever said so was wrong
  if (a.k === 'or') return either(a.all.map((t) => both(t, b)).filter((t) => t && t.k !== 'none')) || b;
  if (b.k === 'or') return either(b.all.map((t) => both(a, t)).filter((t) => t && t.k !== 'none')) || a;
  if (a.k === 'obj' && b.k === 'obj') {
    if (isA(a, b) === true) return a;
    if (isA(b, a) === true) return b.args.length || !a.args.length ? b : { ...b, args: a.x === b.x ? a.args : b.args };
    if (isPlain(a) && isPlain(b)) return NONE;
    return { k: 'and', all: [a, b] };
  }
  if (a.k === 'and' && b.k === 'obj') return a.all.some((t) => isA(t, b) === true) ? a : { k: 'and', all: [...a.all, b] };
  if (b.k === 'and') return b.all.reduce(both, a);
  if (a.k === 'par') return b.k === 'obj' ? both(a.limit, b) || b : a;
  if (a.k === 'one' && a.x === 'object') return b;
  if (b.k === 'one' && b.x === 'object') return a;
  return a.k === b.k ? a : NONE;
}
/** Two classes, neither above the other, have no object in common; with an interface that is another matter. */
const isPlain = (t) => t.d && t.d.kind === 'class' && !t.d.isOpen();

export const partsOf = (t) => (!t ? [] : t.k === 'or' || t.k === 'and' ? t.all : [t]);
/** Only what fits, of a type that says "one of these". */
export function only(t, fits) {
  if (!t) return t;
  if (t.k !== 'or') return fits(t) ? t : NONE;
  const all = t.all.filter(fits);
  return all.length === t.all.length ? t : either(all) || NONE;
}
const isNothing = (t) => t.k === 'one' && (t.x === 'null' || t.x === 'void');
export const withoutNull = (t) => only(t, (u) => !isNothing(u));
export const isMaybeNull = (t) => partsOf(t).some(isNothing);
/** What is left when a value counts as true: neither null nor false. */
export const whenTrue = (t) => only(t, (u) => !isNothing(u) && !(u.k === 'one' && u.x === 'false'));
export const whenFalse = (t) => only(t, (u) => !/^(obj|cls|fn|and)$/.test(u.k));

/** The same type with what its parameters stand for. `self` is what $this and static mean. */
export function put(t, known, self = null) {
  if (!t) return null;
  switch (t.k) {
    case 'obj': {
      if (t.isThis && self) return self;
      if (!t.args.length && !t.of) return t;
      return { ...t, args: t.args.map((a) => put(a, known, self)), of: t.of && put(t.of, known, self) };
    }
    case 'arr': {
      if (!t.of && !t.key && !t.parts) return t;
      const parts = t.parts && new Map([...t.parts].map(([k, v]) => [k, put(v, known, self)]));
      return array(put(t.of, known, self), put(t.key, known, self), parts);
    }
    case 'fn':
      return called(
        t.takes.map((a) => put(a, known, self)),
        put(t.gives, known, self),
      );
    case 'cls':
      return nameOf(put(t.of, known, self));
    case 'or':
      return either(t.all.map((a) => put(a, known, self)));
    case 'and':
      return t.all.map((a) => put(a, known, self)).reduce(both);
    case 'par':
      return known.has(t.id) ? known.get(t.id) : t;
    case 'if':
      return t.pick(known, self);
    default:
      return t;
  }
}
/** Parameters that nothing was learnt about are what they are limited to. */
export function settled(t) {
  if (!t) return null;
  if (t.k === 'par') return t.limit ? settled(t.limit) : null;
  if (t.k === 'or') return either(t.all.map(settled));
  if (t.k === 'and') return t.all.map(settled).reduce(both);
  return t;
}
