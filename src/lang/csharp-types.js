// Types of C# as data: { d: a type of the repository, args }, { x: the name of another, args } or { p: a type
// parameter }, and `maybe` for T? of what holds a value. null is a type that is not known. What the types of .NET
// are is in csharp-library.js; of those from elsewhere only the name is known.
import { libraryOf } from './csharp-library.js';

const SHORT = new Map(
  Object.entries({
    String: 'string', Int32: 'int', Int64: 'long', Int16: 'short', Byte: 'byte', SByte: 'sbyte', UInt32: 'uint', UInt64: 'ulong',
    UInt16: 'ushort', Boolean: 'bool', Double: 'double', Single: 'float', Decimal: 'decimal', Char: 'char', Object: 'object', Void: 'void',
    IntPtr: 'nint', UIntPtr: 'nuint',
  }), // prettier-ignore
);
/** A type from outside the repository. */
export const simple = (name, args = []) =>
  name === 'Nullable' && args.length === 1 ? maybe(args[0], true) : { x: SHORT.get(name) || name, args };
/** What is known about a type: what it declares, for those of the repository and of .NET. */
export const defOf = (type) => type?.d || libraryOf(type);

const set = (words) => new Set(words.split(' '));
/** Can `from` be given where one of these numbers is wanted? As the language has it, not by size. */
const WIDER = new Map(
  Object.entries({
    sbyte: 'short int long float double decimal nint',
    byte: 'short ushort int uint long ulong float double decimal nint nuint',
    short: 'int long float double decimal nint',
    ushort: 'int uint long ulong float double decimal nint nuint',
    int: 'long float double decimal nint',
    uint: 'long ulong float double decimal nuint',
    long: 'float double decimal',
    ulong: 'float double decimal',
    nint: 'long float double decimal',
    nuint: 'ulong float double decimal',
    char: 'ushort int uint long ulong float double decimal nint nuint',
    float: 'double',
    double: '',
    decimal: '',
  }).map(([k, v]) => [k, set(v)]),
);
/** What a whole number that is written in the code may be given for. */
const RANGE = new Map(
  Object.entries({
    sbyte: [-128, 127],
    byte: [0, 255],
    short: [-32768, 32767],
    ushort: [0, 65535],
    uint: [0, 2 ** 32 - 1],
    ulong: [0, Infinity],
    nuint: [0, 2 ** 32 - 1],
  }),
);
/** int.MaxValue is a number that is as good as written in the code. */
export function limitOf(type, name) {
  const range = { ...Object.fromEntries(RANGE), int: [-(2 ** 31), 2 ** 31 - 1], long: [-(2 ** 63), 2 ** 63 - 1] }[type?.x];
  const value = range && { MinValue: range[0], MaxValue: range[1] }[name];
  return value === undefined ? type : { ...type, value };
}
const SMALL = set('sbyte byte short ushort char');
/** The type of `a + b` for two numbers: never less than an int. */
export function together(a, b) {
  if (!WIDER.has(a.x) || !WIDER.has(b.x)) return null;
  const [x, y] = [a, b].map((t) => (SMALL.has(t.x) ? simple('int') : t));
  if (x.x === y.x) return simple(x.x);
  if (WIDER.get(x.x).has(y.x)) return simple(y.x);
  if (WIDER.get(y.x).has(x.x)) return simple(x.x);
  // i + 1 stays an uint: the 1 may be one as well.
  const wide = [x, y].find((t) => /^(uint|ulong|nuint)$/.test(t.x));
  const other = wide === x ? b : a;
  if (wide && (other.value !== undefined || other.isConst)) {
    const [least, most] = RANGE.get(wide.x);
    return other.value === undefined ? null : other.value >= least && other.value <= most ? simple(wide.x) : simple('long');
  }
  return /^u?int$/.test(x.x) && /^u?int$/.test(y.x) ? simple('long') : null;
}
export const isNumber = (t) => WIDER.has(t?.x);
const PLAIN = new Set([...WIDER.keys(), 'bool', 'string']);

const put = (type, on) => (type?.p ? on.args?.[on.d.params.indexOf(type.p)] || type : type?.args ? { ...type, args: type.args.map((a) => put(a, on)) } : type); // prettier-ignore

/** What `await` gives. */
export function withoutTask(type) {
  if (!type?.x) return null;
  if (/^(Task|ValueTask|ConfiguredTaskAwaitable|ConfiguredValueTaskAwaitable)$/.test(type.x))
    return type.args.length ? type.args[0] : simple('void');
  return /^(IAsyncEnumerable|IEnumerable|IAsyncEnumerator|IEnumerator)$/.test(type.x) ? type : null;
}

/** What an async function returns that is said to give this. */
export const awaited = (type) => (/^(Value)?Task$/.test(type?.x) ? withoutTask(type) : type);

const isReference = (t) => {
  if (t.p) return true;
  const def = defOf(t);
  if (def) return !/^(struct|enum)$/.test(def.kind);
  return /^(object|\{\})$/.test(t.x) || /^I[A-Z]|(Exception|Attribute|Stream|Reader|Writer|Builder|Provider|Info|Collection|Handler|Factory|Options|Context|Comparer)$/.test(t.x); // prettier-ignore
};
const isValue = (t) => Boolean(t.maybe) || (!t.p && /^(struct|enum)$/.test(defOf(t)?.kind));
/** T? where T holds a value. For anything else it is T with a promise about null. */
export const maybe = (t, holds = false) => (!t || t.maybe || (t.p ? !holds : isReference(t)) ? t : { ...plain(t), maybe: true });
export const surely = (t) => (t?.maybe ? { ...t, maybe: false } : t);
/** Without what is only known of a number that is written in the code. */
export const plain = (t) => (t && (t.value !== undefined || t.isConst) ? { ...t, value: undefined, isConst: false } : t);

export const isInterface = (t) => (defOf(t) ? defOf(t).kind === 'interface' : /^I[A-Z]/.test(t?.x || ''));
/** ref struct: never an object, and of a type parameter only where that says so. */
const isOnStack = (t) => Boolean(t.d?.isOnStack) || /^(ReadOnly)?Span$/.test(t.x || '');
/** May a type parameter stand for it? */
export const canBeGiven = (t, isStruct, isAnywhere = false) => {
  if (isPointer(t) || t.x === 'void') return false;
  if (isOnStack(t) && !isAnywhere) return false;
  return !isStruct || !(t.maybe || (isReference(t) && !t.p));
};

/** A pointer, or one to a function: it can be given for nothing but another. */
export const isPointer = (t) => t?.x === '*' || t?.x === 'fn*';
function ofPointers(from, to) {
  if (from.x === 'null') return 2;
  if (isPointer(from) && isPointer(to)) {
    if (from.x !== to.x) return to.args[0]?.x === 'void' ? 2 : 0;
    if (same(from, to)) return from.args.includes(null) ? null : 3;
    if (to.x === '*' && to.args[0]?.x === 'void') return 2;
    return differs(from, to) ? 0 : null;
  }
  const other = isPointer(from) ? to : from;
  return other.p || other.maybe || defOf(other) || PLAIN.has(other.x) ? 0 : null;
}

/** The same type, as far as is known. */
export function same(a, b, withArgs = true) {
  if (!a || !b) return a === b;
  if (a.p || b.p) return a.p === b.p && Boolean(a.maybe) === Boolean(b.maybe);
  if (a.d !== b.d || a.x !== b.x || Boolean(a.maybe) !== Boolean(b.maybe)) return false;
  return !withArgs || ((a.args?.length || 0) === (b.args?.length || 0) && (a.args || []).every((x, i) => same(x, b.args?.[i])));
}

/** Can `from` be given where `to` is wanted? 3: it is the same, 2: yes, 1: as an object, 0: no, null: that is not known. */
export function conversion(from, to, place, isPlain = false) {
  if (!from || !to) return null;
  if (from.fn) return null;
  if (isPointer(from) || isPointer(to)) return ofPointers(from, to);
  if (to.x === 'object') return from.x === 'object' ? 3 : isOnStack(from) ? 0 : 1;
  if (from.x === 'null') return ofNull(to);
  if (to.maybe) {
    const c = conversion(surely(from), surely(to), place);
    return c && (from.maybe && c === 3 ? 3 : 2);
  }
  // As an object, int? is an int, and has the interfaces of one.
  if (from.maybe && !to.p && isInterface(to)) return conversion(surely(from), to, place, true);
  if (from.maybe) return to.p || !defOf(to) ? null : /^(ValueType)$/.test(to.x) ? 2 : 0;
  if (from.p || to.p) return ofParameter(from, to, place);
  // IComparer and IComparer<T> only share the name.
  const isAlike = (t) => same(t, to, false) && (t.args?.length || 0) === (to.args?.length || 0);
  if (isAlike(from)) return withArguments(from, to, place);
  if (from.x === 'object') return 0;
  if (from.x === '[]' && LISTS.has(to.x)) return to.args.length ? withArguments(from, to, place) && 2 : 2;
  // $"{a}" can be more than a string.
  if (from.isPattern && /^(FormattableString|IFormattable|\w*InterpolatedStringHandler)$/.test(to.x || '')) return 2;
  if (from.isPattern && to.d?.isPattern) return 2;
  const [source, target] = [defOf(from), defOf(to)];
  if (!isPlain && converted(from, to, source, target, place)) return 2;
  if (isNumber(from) && isNumber(to)) return ofNumbers(from, to);
  if (from.value === 0 && target?.kind === 'enum') return 2;
  return byWhatIsAbove(from, to, place, isAlike);
}
/** By the classes and interfaces that a type has above it. */
function byWhatIsAbove(from, to, place, isAlike) {
  const [source, target] = [defOf(from), defOf(to)];
  const above = place.program.above(from).slice(1);
  const alike = above.find(isAlike);
  if (alike) {
    const c = withArguments(alike, to, place);
    return c === 3 ? 2 : c;
  }
  if (from.x === '(,)' || from.x === '{}') return target ? 0 : null;
  if (to.d) return source || !to.d.call ? 0 : null; // nothing outside builds on the repository
  // It may be above one of those that are above and not known here.
  if (above.some((t) => !defOf(t) && (!isInterface(t) || isInterface(to)))) return null;
  if (source) {
    if (target?.kind !== 'interface' && to.x === 'ValueType' && isValue(from)) return 2;
    // A type from elsewhere may say itself that it can be made from this one.
    return target || from.d || isInterface(to) ? 0 : null;
  }
  // An interface is no class; what holds a value is nothing else.
  if (isInterface(from) && !isInterface(to)) return 0;
  return PLAIN.has(to.x) || /^(struct|enum|delegate)$/.test(target?.kind) || to.x === '[]' ? 0 : null;
}
function ofNull(to) {
  if (to.maybe || (to.p ? null : isReference(to))) return 2;
  // Memory<int> can be made from an int[], and so from null.
  const isMade = (defOf(to)?.implicit || []).some((op) => op.takes() && !op.takes().p && isReference(op.takes()));
  return isMade ? 2 : defOf(to) ? 0 : null;
}
function ofNumbers(from, to) {
  const range = from.value === undefined ? null : RANGE.get(to.x);
  // Only what is an int by itself, or a long where a ulong is wanted: 5U is no int.
  if (range && (from.x === 'int' || (from.x === 'long' && to.x === 'ulong')))
    return from.value >= range[0] && from.value <= range[1] ? 2 : 0; // f(1) may take a byte
  if (from.isConst && RANGE.has(to.x) && !WIDER.get(from.x).has(to.x)) return null;
  return WIDER.get(from.x).has(to.x) ? 2 : 0;
}
function ofParameter(from, to, place) {
  if (from.p && from.p === to.p) return 3;
  // Nothing is a T but what is limited to be one, or says itself how it becomes one.
  if (to.p && from.p) return place.limitsOf(from.p).some((l) => l.p && conversion(l, to, place)) ? 2 : 0;
  if (to.p) return defOf(from) && !defOf(from).implicit?.length ? 0 : null;
  const limits = place.limitsOf(from.p);
  const all = limits.map((l) => conversion(l, to, place));
  if (all.includes(3) || all.includes(2)) return 2;
  if (PLAIN.has(to.x) || /^(struct|enum)$/.test(defOf(to)?.kind) || (!limits.length && !isInterface(to))) return 0;
  return all.length && all.every((c) => c === 0) ? 0 : to.d && limits.every((l) => l.d || l.p) ? 0 : null;
}
/** By what one of the two types says about itself: implicit operator Money(int cents). */
function converted(from, to, source, target, place) {
  for (const [def, on] of [
    [target, to],
    [source, from],
  ])
    for (const op of def?.implicit || []) {
      const [takes, gives] = [op.takes(), op.gives()].map((t) => (def.params.length ? put(t, { args: on.args, d: def }) : t));
      if (!takes || !gives || (gives.x !== to.x && gives.d !== to.d)) continue;
      if (same(takes, from) || conversion(from, takes, place, true) > 1)
        if (same(gives, to) || conversion(gives, to, place, true) > 1) return true;
    }
  return false;
}
/** Are these two types not the same, whatever may still be learned about them? */
function differs(a, b) {
  if (!a || !b || a.p || b.p) return Boolean(a && b && (a.p !== b.p || Boolean(a.maybe) !== Boolean(b.maybe)));
  if (a.d !== b.d || a.x !== b.x || Boolean(a.maybe) !== Boolean(b.maybe)) return Boolean(defOf(a) || defOf(b));
  if ((a.args?.length || 0) !== (b.args?.length || 0)) return true; // Action and Action<T>
  return (a.args || []).some((x, i) => differs(x, b.args?.[i]));
}

/** What every array is too. */
const LISTS = set('IEnumerable ICollection IList IReadOnlyCollection IReadOnlyList Array');
let depth = 0;
/** List<A> for List<B>. */
function withArguments(from, to, place) {
  if (depth > 6) return null; // in types that are made of types that are made of types
  depth++;
  try {
    return eachArgument(from, to, place);
  } finally {
    depth--;
  }
}
function eachArgument(from, to, place) {
  const how = from.x === '[]' ? ['out'] : defOf(from)?.variance || [];
  let least = 3;
  for (const [i, a] of (from.args || []).entries()) {
    const b = to.args[i];
    if (a && b && same(a, b)) continue;
    let c = null;
    if (a && b) {
      if (!how[i]) c = differs(a, b) && defOf(from) ? 0 : null;
      else if (isValue(a) || isValue(b)) c = differs(a, b) ? 0 : null;
      // T[] is no object[], unless T is known to be a class.
      else if ((a.p && !place.isClass(a.p)) || (b.p && !place.isClass(b.p))) c = differs(a, b) ? 0 : null;
      else c = how[i] === 'out' ? conversion(a, b, place, true) : conversion(b, a, place, true);
      if (c) c = 2;
    }
    if (c === 0) return 0;
    least = c === null || least === null ? null : Math.min(least, c);
  }
  return least;
}
