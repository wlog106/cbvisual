// Java: which of several methods with one name and as many parameters a call means, by the types of what it is given.
import { found, keyOf } from './walk.js';

const NUMBERS = ['byte', 'short', 'int', 'long', 'float', 'double'];
const BOX = new Map([
  ['Integer', 'int'],
  ['Character', 'char'],
  ...['byte', 'short', 'long', 'float', 'double', 'boolean'].map((p) => [p[0].toUpperCase() + p.slice(1), p]),
]);
// What nobody can extend, with what it is as well.
const FINAL = new Map([
  ['String', ['CharSequence', 'Comparable', 'Serializable', 'Constable', 'ConstantDesc']],
  ['Class', ['Type', 'GenericDeclaration', 'AnnotatedElement', 'Serializable', 'Constable', 'OfField', 'TypeDescriptor']],
  ['Boolean', ['Comparable', 'Serializable', 'Constable']],
  ['Character', ['Comparable', 'Serializable', 'Constable']],
  ...[...BOX.keys()].filter((b) => !/^[BC][oh]/.test(b)).map((b) => [b, ['Number', 'Comparable', 'Serializable', 'Constable']]),
]);

// What needs no import. Of any other name that leads nowhere it is not known what it is: it may be made by a tool.
const ALWAYS_THERE =
  /^(Object|String|StringBuilder|StringBuffer|CharSequence|Comparable|Iterable|Runnable|AutoCloseable|Cloneable|Class|ClassLoader|Number|Boolean|Character|Byte|Short|Integer|Long|Float|Double|Void|Enum|Record|Math|System|Thread|Process|Throwable|\w*(Exception|Error))$/;
const IS_TEXT = /^(String|StringBuilder|StringBuffer|CharSequence)$/;
const IS_COLLECTION = /(Collection|List|Set|Map|Queue|Deque|Vector|Stack)$/;

/** int may go where long is wanted. */
function widens(from, to) {
  if (from === to) return true;
  const at = from === 'char' ? NUMBERS.indexOf('short') : NUMBERS.indexOf(from);
  return at > -1 && at < NUMBERS.indexOf(to);
}

/** What the methods give that are the same in every library: { from: type of the object, said: its method }. */
function wellKnown(on, said) {
  if (said === 'getClass') return { name: 'Class' };
  if (on?.id !== undefined && !/^(toString|hashCode|ordinal)$/.test(said)) return null;
  if (said.endsWith('Value')) return BOX.has(on?.name) || on?.name === 'Number' ? { simple: said.slice(0, -5) } : null;
  if (said === 'toString') return { name: 'String' };
  if (/^(hashCode|ordinal)$/.test(said)) return { simple: 'int' };
  if (IS_TEXT.test(on?.name))
    return /^(length|indexOf|lastIndexOf)$/.test(said) ? { simple: 'int' } : said === 'size' ? null : { name: 'String' };
  return IS_COLLECTION.test(on?.name) && /^(size|indexOf|lastIndexOf)$/.test(said) ? { simple: 'int' } : null;
}

/** { simple: 'int' }, { array: 'int[]' }, { isFunction }, { id } for a class of ours, { name } for one of a library; null: not known. */
function kindOf(world, f, type) {
  if (!type) return null;
  if (type.said) return kindOf(world, f, type.known) ?? wellKnown(kindOf(world, f, type.on), type.said);
  if (type.either) {
    const [a, b] = type.either.map((t) => kindOf(world, f, t));
    return a && JSON.stringify(a) === JSON.stringify(b) ? a : null;
  }
  if (type.other) return type.simple || type.array || type.isFunction ? type : null;
  let at = { f, type };
  for (let i = 1; at && typeof at.type !== 'string'; i++) {
    if (at.type.other || at.type.said || at.type.either) return kindOf(world, at.f, at.type);
    at = i < 8 ? world.stepType(at.f, at.type, i) : null;
  }
  if (!at?.type) return null;
  const id = world.typeNamed(at.f, at.type);
  if (world.isClass(id)) return { id };
  const name = at.type.split('.').pop();
  // Ours after all, and only not found? Then nothing is known of it.
  if (found(id) || world.names.has(`java ${name}`)) return null;
  const isKnown =
    ALWAYS_THERE.test(name) ||
    /^javax?\./.test(at.type) ||
    at.f.bind.has(at.type.split('.')[0]) ||
    at.f.star.some((b) => /^javax?\./.test(b.spec));
  return isKnown ? { name } : null;
}

/** Everything a class of ours is: { ids, names }, the latter of libraries. */
function allAbove(world, id, all = { ids: new Set(), names: new Set() }) {
  if (all.ids.has(id)) return all;
  all.ids.add(id);
  const s = world.table.syms[id];
  for (const name of s.file.forms.get(keyOf(s)) || []) all.names.add(name);
  for (const b of s.file.bases.get(keyOf(s)) || []) {
    const up = world.typeNamed(s.file, b);
    if (world.isClass(up)) allAbove(world, up, all);
    else all.names.add(b.split('.').pop());
  }
  return all;
}

// Java looks three times: for what takes the values as they are, then with int for Integer and back, then for what takes
// any number of them.
const [AS_IS, BOXED, ANY_NUMBER] = [1, 2, 3];
/** May a value of one kind be given for a parameter of another? undefined: it is not known. */
function fits(world, from, to) {
  if (from?.isFunction) return to?.simple || to?.array || to?.name === 'Object' || FINAL.has(to?.name) ? false : undefined;
  if (to?.name === 'Object') return from?.simple ? BOXED : AS_IS;
  if (!from || !to) return undefined;
  if (from.simple) {
    if (to.simple) return widens(from.simple, to.simple) && AS_IS;
    if (BOX.has(to.name)) return BOX.get(to.name) === from.simple && BOXED;
    return [...BOX].some(([box, simple]) => simple === from.simple && FINAL.get(box).includes(to.name)) && BOXED;
  }
  if (from.array) {
    if (to.array) return to.array === from.array ? AS_IS : undefined;
    return /^(Cloneable|Serializable)$/.test(to.name) && AS_IS;
  }
  if (to.array) return false;
  if (to.simple) {
    const isOpen = /^(Number|Object|Comparable|Serializable)$/.test(from.name);
    return !isOpen && BOX.has(from.name) && widens(BOX.get(from.name), to.simple) && BOXED;
  }
  if (from.name) {
    if (to.name === from.name) return AS_IS;
    if (to.id !== undefined) return false; // a library knows nothing of ours
    if (FINAL.has(from.name)) return FINAL.get(from.name).includes(to.name) && AS_IS;
    return FINAL.has(to.name) ? false : undefined;
  }
  const all = allAbove(world, from.id);
  if (to.id !== undefined) return all.ids.has(to.id) && AS_IS;
  if (all.names.has(to.name)) return AS_IS;
  return FINAL.has(to.name) || !all.names.size ? false : undefined;
}
/** String... takes strings, or one array of them. */
function fitsList(world, from, to) {
  if (!from) return undefined;
  if (!from.array) return false;
  const one = from.array.slice(0, -2);
  if (!to) return undefined;
  if (to.simple || NUMBERS.includes(one) || one === 'char' || one === 'boolean') return to.simple === one && AS_IS;
  const name = to.name || (to.id !== undefined ? world.table.syms[to.id].name : '');
  if (name === one || name === 'Object') return AS_IS;
  return FINAL.has(name) || one === 'Object' ? false : undefined;
}

/** All methods of a name that an object of a class has, without those that are written anew further down. */
export function overloadsOf(world, s, name, count, all = [], seen = new Set()) {
  if (seen.has(s.id)) return all;
  seen.add(s.id);
  const below = [...all];
  const kinds = (o) => (o.kinds ||= (o.types || []).map((t) => kindOf(world, world.table.syms[o.id].file, t)));
  for (const o of s.file.overloads.get(`${s.recv || ''}.${s.name}`) || []) {
    if (count < o.least || count > o.most || (o.isPrivate && seen.size > 1)) continue;
    const isSame = (a) => a.most === o.most && JSON.stringify(kinds(a)) === JSON.stringify(kinds(o));
    if (!below.some(isSame)) all.push(o);
  }
  for (const b of s.file.bases.get(s.recv) || []) {
    const r = s.name === s.recv ? null : world.memberOf(s.file, b, name);
    if (found(r)) overloadsOf(world, world.table.syms[r], name, count, all, seen);
  }
  return all;
}

/**
 * @param {object[]} fit the overloads that take as many arguments
 * @param {object[]} given the types of these, as the walker found them in file f
 * @returns {number | null | undefined} the one that is meant; null if that is not clear, undefined if none of them can be
 */
export function byTypes(world, f, fit, given) {
  const { syms } = world.table;
  const from = given.map((t) => kindOf(world, f, t));
  const of = (o) => (o.kinds ||= (o.types || []).map((t) => kindOf(world, syms[o.id].file, t)));
  const rate = (o) => {
    const wants = of(o);
    const how = from.map((k, i) => fits(world, k, wants[Math.min(i, wants.length - 1)]));
    if (o.most !== Infinity) return { o, how, least: Math.max(AS_IS, ...how.filter(Boolean)) };
    const asList = from.length === wants.length ? fitsList(world, from.at(-1), wants.at(-1)) : false;
    if (asList) return { o, how: [...how.slice(0, -1), asList], least: Math.max(asList, ...how.slice(0, -1).filter(Boolean)) };
    if (asList === undefined)
      return { o, how: [...how.slice(0, -1), how.at(-1) === false ? undefined : how.at(-1)], least: AS_IS, isOpen: true };
    return { o, how, least: ANY_NUMBER };
  };
  const isSure = (r) => !r.isOpen && !r.how.includes(undefined);
  let rated = fit.map(rate).filter(({ how }) => !how.includes(false));
  const first = Math.min(...rated.filter(isSure).map((r) => r.least));
  rated = rated.filter((r) => r.least <= first);
  if (rated.length < 2) return rated[0]?.o.id;
  const exact = rated.filter(
    ({ o }) => o.most !== Infinity && JSON.stringify(of(o)) === JSON.stringify(from) && !from.includes(null),
  );
  if (exact.length === 1) return exact[0].o.id;
  if (!rated.every(isSure)) return null;
  // All of them would do: then the one that wants the most.
  const best = rated.filter(({ o }) =>
    rated.every(({ o: other }) => of(o).every((k, i) => fits(world, k, of(other)[Math.min(i, of(other).length - 1)]) === AS_IS)),
  );
  return best.length === 1 ? best[0].o.id : null;
}
