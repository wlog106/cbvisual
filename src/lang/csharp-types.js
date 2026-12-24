// Types of C# as data: { d: a type of the repository, args }, { x: the name of another, args } or { p: a type
// parameter }, and `maybe` for T? of what holds a value. null is a type that is not known.

const SHORT = new Map(
  Object.entries({
    String: 'string', Int32: 'int', Int64: 'long', Int16: 'short', Byte: 'byte', SByte: 'sbyte', UInt32: 'uint', UInt64: 'ulong',
    UInt16: 'ushort', Boolean: 'bool', Double: 'double', Single: 'float', Decimal: 'decimal', Char: 'char', Object: 'object', Void: 'void',
  }), // prettier-ignore
);
/** A type from outside the repository. */
export const simple = (name, args = []) =>
  name === 'Nullable' && args.length === 1 ? maybe(args[0]) : { x: SHORT.get(name) || name, args };

const set = (words) => new Set(words.split(' '));
export const ELEMENTS = {
  lists: set(
    '[] IEnumerable List IList ICollection IReadOnlyList IReadOnlyCollection HashSet ISet IReadOnlySet SortedSet FrozenSet Queue Stack ' +
      'LinkedList Collection ObservableCollection ReadOnlyCollection IQueryable IOrderedEnumerable IOrderedQueryable ImmutableArray ImmutableList ' +
      'IImmutableList ImmutableHashSet ConcurrentBag ConcurrentQueue ConcurrentStack BlockingCollection Span ReadOnlySpan ArraySegment ' +
      'IAsyncEnumerable IGrouping IEnumerator IAsyncEnumerator DbSet',
  ),
  pairs: set(
    'Dictionary IDictionary IReadOnlyDictionary ConcurrentDictionary SortedDictionary SortedList ImmutableDictionary IImmutableDictionary ' +
      'ReadOnlyDictionary FrozenDictionary',
  ),
};
/** The type of `a + b` for two numbers. */
export const together = (a, b) => (WIDER.get(a.x)?.has(b.x) ? b : WIDER.get(b.x)?.has(a.x) ? a : null);
const PLAIN = set('sbyte byte short ushort int uint long ulong float double decimal bool char string');
/** Enums of the library. */
export const ENUMS = set(
  'ConsoleKey ConsoleColor DayOfWeek StringComparison DateTimeKind DbType CommandType HttpStatusCode BindingFlags TypeCode',
);
const OF_STRING = set('IEnumerable IComparable IEquatable IConvertible ICloneable ReadOnlySpan ReadOnlyMemory');

/** What one gets when going through something one by one. */
export function elementOf(type, program) {
  for (const t of type ? program.above(type) : []) {
    if (ELEMENTS.pairs.has(t.x)) return simple('KeyValuePair', t.args);
    if (t.x === 'IGrouping') return t.args[1] || null;
    if (ELEMENTS.lists.has(t.x) && t.args.length) return t.args[0];
    if (t.x === 'string') return simple('char');
  }
  return null;
}
/** What `await` gives. */
export function withoutTask(type) {
  if (!type?.x) return null;
  if (/^(Task|ValueTask|ConfiguredTaskAwaitable|ConfiguredValueTaskAwaitable)$/.test(type.x))
    return type.args[0] || simple('void');
  return /^(IAsyncEnumerable|IEnumerable|IAsyncEnumerator|IEnumerator)$/.test(type.x) ? type : null;
}

/** Can `from` be given where one of these numbers is wanted? As the language has it, not by size. */
const WIDER = new Map(
  Object.entries({
    sbyte: 'short int long float double decimal',
    byte: 'short ushort int uint long ulong float double decimal',
    short: 'int long float double decimal',
    ushort: 'int uint long ulong float double decimal',
    int: 'long float double decimal',
    uint: 'long ulong float double decimal',
    long: 'float double decimal',
    ulong: 'float double decimal',
    char: 'ushort int uint long ulong float double decimal',
    float: 'double',
    double: '',
    decimal: '',
  }).map(([k, v]) => [k, set(v)]),
);
// Types from elsewhere that hold a value, so that T? is another type than T.
const STRUCTS = set(
  'Guid DateTime DateTimeOffset DateOnly TimeOnly TimeSpan CancellationToken BigInteger KeyValuePair IntPtr UIntPtr Index Range ImmutableArray ' +
    'ValueTask Memory ReadOnlyMemory Span ReadOnlySpan ArraySegment Color Point Size Vector2 Vector3',
);
// Nothing but what is of such a type itself can be given where it is wanted.
const CLOSED = set(
  'Type Uri Version CultureInfo StringBuilder Regex Assembly MemoryStream CancellationTokenSource Func Action Expression',
);
const isClosed = (t) => STRUCTS.has(t.x) || ENUMS.has(t.x) || CLOSED.has(t.x);
const isReference = (t) =>
  t.d
    ? !/^(struct|enum)$/.test(t.d.kind)
    : t.p || /^(string|object|\[\]|Task|\{\})$/.test(t.x) || CLOSED.has(t.x) || ELEMENTS.pairs.has(t.x) ||
      (ELEMENTS.lists.has(t.x) && !STRUCTS.has(t.x)) || /^I[A-Z]|(Exception|Attribute|Stream|Reader|Writer|Builder|Provider|Info|Collection|Handler|Factory|Options|Context|Comparer)$/.test(t.x); // prettier-ignore
const isValue = (t) =>
  t.maybe || (PLAIN.has(t.x) && t.x !== 'string') || STRUCTS.has(t.x) || ENUMS.has(t.x) || /^(struct|enum)$/.test(t.d?.kind);
/** T? where T holds a value. For anything else it is T with a promise about null. */
export const maybe = (t, holds = false) => (!t || t.maybe || (isReference(t) && !holds) ? t : { ...t, maybe: true });
export const surely = (t) => (t?.maybe ? { ...t, maybe: false } : t);

/** Interfaces of the library that build on no others. */
const ALONE = set('IDisposable IAsyncDisposable IComparable IEquatable ICloneable IFormattable IConvertible');
export const isInterface = (t) => (t?.d ? t.d.kind === 'interface' : /^I[A-Z]/.test(t?.x || ''));
/** May a type parameter stand for it? */
export const canBeGiven = (t, isStruct) =>
  !/^(ReadOnly)?Span$/.test(t.x || '') && !(isStruct && (t.maybe || (isReference(t) && !t.p)));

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
  const { program } = place;
  if (from.fn) return null;
  if (to.x === 'object') return from.x === 'object' ? 3 : 1;
  if (from.x === 'null') return to.maybe || isReference(to) ? 2 : PLAIN.has(to.x) || to.d || STRUCTS.has(to.x) ? 0 : null;
  if (to.maybe) {
    const plain = conversion(surely(from), surely(to), place);
    return plain && (from.maybe && plain === 3 ? 3 : 2);
  }
  if (from.maybe && isReference(to) && !isInterface(to)) return 0;
  if (from.maybe) return to.p || PLAIN.has(to.x) || STRUCTS.has(to.x) || (to.d && to.d.kind !== 'interface') ? 0 : null;
  if (from.p || to.p) {
    if (from.p && from.p === to.p) return 3;
    if (to.p) return null;
    const limits = place.limitsOf(from.p);
    const all = limits.map((l) => conversion(l, to, place));
    if (all.includes(3) || all.includes(2)) return 2;
    if (PLAIN.has(to.x) || isClosed(to) || (!limits.length && !isInterface(to))) return 0;
    return to.d && limits.every((l) => l.d || l.p) ? 0 : null;
  }
  if (same(from, to, false)) return withArguments(from, to, place);
  const { d } = to;
  if (from.x === 'object') return 0;
  const own = isPlain ? [] : [...(from.d?.implicit || []), ...(d?.implicit || [])];
  for (const op of own) {
    const [a, b] = [op.takes(), op.gives()];
    if (same(b, to, false) && (same(a, from, false) || conversion(from, a, place, true))) return 2;
  }
  const above = program.above(from).slice(1);
  const alike = above.find((t) => same(t, to, false));
  if (alike) {
    const c = withArguments(alike, to, place);
    return c === 3 ? 2 : c;
  }
  if (d) return from.d || PLAIN.has(from.x) || !d.call ? 0 : null; // nothing outside builds on the repository
  if (from.d) {
    if (PLAIN.has(to.x) || ELEMENTS.pairs.has(to.x) || to.x === '[]' || isClosed(to)) return 0;
    if (from.d.kind === 'enum') return /^(Enum|IComparable|IConvertible|ValueType)$/.test(to.x) ? 2 : 0;
    if (ELEMENTS.lists.has(to.x) && elementOf(from, program)) return 2;
    // It may still be above one of those that are above and not known here.
    return above.some((t) => !t.d && !ALONE.has(t.x) && (!isInterface(t) || isInterface(to))) ? null : 0;
  }
  if (PLAIN.has(from.x) && PLAIN.has(to.x)) {
    if (from.x === 'int' && /^(s?byte|u?short|uint|ulong)$/.test(to.x)) return from.isWritten ? 2 : null; // f(1) may take a byte
    return WIDER.get(from.x)?.has(to.x) ? 2 : 0;
  }
  if (to.x === 'BigInteger' && WIDER.has(from.x)) return WIDER.get(from.x).has('decimal') ? 2 : 0;
  if (/^(Span|\[\])$/.test(from.x) && /Span$/.test(to.x)) return withArguments({ ...from, x: 'Span' }, to, place) && 2;
  if (from.x === 'string' && to.x === 'ReadOnlySpan') return 2;
  if (ENUMS.has(from.x)) return /^(Enum|ValueType)$/.test(to.x) ? 2 : /^I[A-Z]/.test(to.x) ? null : 0;
  if (PLAIN.has(to.x) || from.x === '{}' || isClosed(to) || (to.x === '[]' && from.x !== '[]')) return 0;
  if (/^I[A-Z][a-z]/.test(from.x) && !/^I[A-Z][a-z]/.test(to.x)) return 0; // an interface is no class
  if (ABOVE.has(from.x) && ELEMENTS.pairs.has(to.x)) return 0;
  if (ELEMENTS.pairs.has(from.x)) return pairsTo(from, to, place);
  if (ABOVE.has(from.x) && ELEMENTS.lists.has(to.x)) return ABOVE.get(from.x).has(to.x) ? withArguments(from, to, place) && 2 : 0;
  if (from.x === 'string')
    return OF_STRING.has(to.x) ? 2 : !isInterface(to) || ELEMENTS.lists.has(to.x) || ELEMENTS.pairs.has(to.x) ? 0 : null;
  if (PLAIN.has(from.x) || STRUCTS.has(from.x))
    return /^(I[A-Z]\w*|ValueType|BigInteger)$/.test(to.x) && !ELEMENTS.lists.has(to.x) ? null : 0;
  if (from.x === '[]') return /^(IEnumerable|IList|ICollection|IReadOnlyList|IReadOnlyCollection|Array|Span|ReadOnlySpan)$/.test(to.x) ? withArguments(from, to, place) && 2 : 0; // prettier-ignore
  if (ELEMENTS.lists.has(from.x) && to.x === 'IEnumerable') return withArguments(from, to, place) && 2;
  if (CLOSED.has(from.x) && !/^(I[A-Z]|MemberInfo|Stream|Delegate|LambdaExpression)/.test(to.x)) return 0;
  return null;
}
const LIST = 'IList ICollection IReadOnlyList IReadOnlyCollection IEnumerable';
const SET = 'ISet ICollection IReadOnlyCollection IReadOnlySet IEnumerable';
/** What collections are as well. */
const ABOVE = new Map(
  Object.entries({
    List: LIST,
    Collection: LIST,
    ObservableCollection: `Collection ${LIST}`,
    ReadOnlyCollection: LIST,
    HashSet: SET,
    SortedSet: SET,
    IList: 'ICollection IEnumerable',
    ICollection: 'IEnumerable',
    IReadOnlyList: 'IReadOnlyCollection IEnumerable',
    IReadOnlyCollection: 'IEnumerable',
    ISet: 'ICollection IEnumerable',
    IEnumerable: '',
    Queue: 'IReadOnlyCollection IEnumerable',
    Stack: 'IReadOnlyCollection IEnumerable',
  }).map(([k, v]) => [k, set(v)]),
);
function pairsTo(from, to, place) {
  if (ELEMENTS.pairs.has(to.x)) return /^I/.test(to.x) ? withArguments(from, to, place) && 2 : 0;
  if (!/^(IEnumerable|ICollection|IReadOnlyCollection)$/.test(to.x)) return ELEMENTS.lists.has(to.x) ? 0 : null;
  return withArguments({ x: 'IEnumerable', args: [simple('KeyValuePair', from.args)] }, to, place) && 2;
}
let depth = 0;
/** List<A> for List<B>. */
function withArguments(from, to, place) {
  if (depth > 6) return null; // each level is looked at both ways, so the work doubles with it
  depth++;
  try {
    return eachArgument(from, to, place);
  } finally {
    depth--;
  }
}
function eachArgument(from, to, place) {
  const [n, m] = [from.args?.length || 0, to.args?.length || 0];
  if (n !== m) {
    if (/^(Func|Action|ValueTask)$/.test(from.x) || (n && m)) return 0;
    return /^(Task|IEnumerable|IEnumerator|IComparable)$/.test(from.x) ? (n ? 2 : 0) : null; // Task<int> is a Task too
  }
  let sum = 3;
  for (const [i, a] of (from.args || []).entries()) {
    const b = to.args?.[i];
    if (a && b && same(a, b)) continue;
    if (a?.p && a.p === b?.p) return 0; // T for T?
    if (a && b && (isValue(a) || isValue(b)) && !a.args?.length) return a.p || b.p ? null : 0; // those are never taken for another
    const c = conversion(a, b, place);
    if (c === 0 && conversion(b, a, place) === 0) return 0;
    if (from.x === '[]' && (c === 0 || (a?.p && c !== 3))) return c && null; // only of classes can it be taken for another
    sum = from.x === '[]' && c ? Math.min(sum, 2) : null;
    if (sum === null) return null;
  }
  return sum;
}
