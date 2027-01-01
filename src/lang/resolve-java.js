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

/** int may go where long is wanted. */
function widens(from, to) {
  if (from === to) return true;
  const at = from === 'char' ? NUMBERS.indexOf('short') : NUMBERS.indexOf(from);
  return at > -1 && at < NUMBERS.indexOf(to);
}

/** { simple: 'int' }, { array: 'int' }, { isFunction }, { id } for a class of ours, { name } for one of a library; null: not known. */
function kindOf(world, f, type) {
  if (!type) return null;
  if (type.or) return kindOf(world, f, type.known) ?? kindOf(world, f, type.or);
  if (type.other) return type.simple || type.array || type.isFunction ? type : null;
  const at = world.typeOf(f, type);
  if (!at) return null;
  const id = world.typeNamed(at.f, at.type);
  if (world.isClass(id)) return { id };
  const name = at.type.split('.').pop();
  // Ours after all, and only not found? Then nothing is known of it.
  return found(id) || world.names.has(`java ${name}`) ? null : { name };
}

/** Everything a class of ours is: { ids, names }, the latter of libraries. */
function allAbove(world, id, all = { ids: new Set(), names: new Set() }) {
  if (all.ids.has(id)) return all;
  all.ids.add(id);
  const s = world.table.syms[id];
  for (const b of s.file.bases.get(keyOf(s)) || []) {
    const up = world.typeNamed(s.file, b);
    if (world.isClass(up)) allAbove(world, up, all);
    else all.names.add(b.split('.').pop());
  }
  return all;
}

/** May a value of one kind be given for a parameter of another? undefined: it is not known. */
function fits(world, from, to) {
  if (to?.name === 'Object') return true;
  if (!from || !to) return undefined;
  if (from.isFunction) return to.simple || to.array || FINAL.has(to.name) ? false : undefined;
  if (from.simple) {
    if (to.simple) return widens(from.simple, to.simple);
    if (BOX.has(to.name)) return BOX.get(to.name) === from.simple;
    return [...BOX].some(([box, simple]) => simple === from.simple && FINAL.get(box).includes(to.name));
  }
  if (from.array) {
    if (to.array) return to.array === from.array ? true : undefined;
    return /^(Cloneable|Serializable)$/.test(to.name);
  }
  if (to.array) return false;
  if (to.simple) return BOX.has(from.name) && widens(BOX.get(from.name), to.simple);
  if (from.name) {
    if (to.name === from.name) return true;
    if (to.id !== undefined) return false; // a library knows nothing of ours
    if (FINAL.has(from.name)) return FINAL.get(from.name).includes(to.name);
    return FINAL.has(to.name) ? false : undefined;
  }
  const all = allAbove(world, from.id);
  if (to.id !== undefined) return all.ids.has(to.id);
  if (all.names.has(to.name)) return true;
  return FINAL.has(to.name) || !all.names.size ? false : undefined;
}

/**
 * @param {object[]} fit the overloads of one class that take as many arguments
 * @param {object[]} given the types of these, as the walker found them in file f
 * @returns {{ id: number } | null | undefined} the one that is meant; null if that is not clear, undefined if none of them can be
 */
export function byTypes(world, f, fit, given) {
  const { syms } = world.table;
  const from = given.map((t) => kindOf(world, f, t));
  const of = (o) => (o.kinds ||= (o.types || []).map((t) => kindOf(world, syms[o.id].file, t)));
  // String... takes strings, or one array of them.
  const isOpen = (o) => o.most === Infinity;
  const isList = (o) => isOpen(o) && from.length === o.types.length && Boolean(from.at(-1)?.array);
  const rate = (o, k, i) => {
    const to = of(o)[Math.min(i, o.types.length - 1)];
    if (i < o.types.length - 1 || !isList(o)) return fits(world, k, to);
    return to ? !to.simple || undefined : undefined;
  };
  let rated = fit.map((o) => ({ o, how: from.map((k, i) => rate(o, k, i)) })).filter(({ how }) => !how.includes(false));
  // Those that take one by one count before those that take any number.
  const isPlain = (o) => !isOpen(o) || isList(o);
  if (rated.some(({ o, how }) => isPlain(o) && !how.includes(undefined))) rated = rated.filter(({ o }) => isPlain(o));
  if (!rated.length) return undefined;
  if (rated.length === 1) return { ...rated[0].o, isSure: !rated[0].how.includes(undefined) };
  if (rated.some(({ how }) => how.includes(undefined))) return null;
  // All of them would do: then the one that wants the most.
  const best = rated.filter(({ o }) =>
    rated.every(({ o: other }) => of(o).every((k, i) => fits(world, k, of(other)[i]) === true)),
  );
  return best.length === 1 ? best[0].o : null;
}
