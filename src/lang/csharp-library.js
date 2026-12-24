// What a few members of the C# library give, so that types are not lost in a chain such as
// `jobs.Where(j => j.IsDue).First().Run()`.
import { ELEMENTS, ENUMS, elementOf, simple } from './csharp-types.js';
import { found } from './walk.js';

const set = (words) => new Set(words.split(' '));
const SAME = set(
  'Where OrderBy OrderByDescending ThenBy ThenByDescending Skip Take SkipLast TakeLast SkipWhile TakeWhile Distinct DistinctBy Reverse Concat ' +
    'Union Except Intersect UnionBy ExceptBy Append Prepend AsEnumerable AsQueryable DefaultIfEmpty Order FindAll AsParallel AsReadOnly ' +
    'AsSpan ToImmutableArray ToImmutableList ToHashSet GetRange',
);
const ONE = set(
  'First FirstOrDefault Single SingleOrDefault Last LastOrDefault ElementAt ElementAtOrDefault Find FindLast Peek Pop Dequeue MinBy MaxBy Min Max ' +
    'FirstAsync FirstOrDefaultAsync SingleAsync SingleOrDefaultAsync',
);
const YES = set(
  'Any All Contains Exists TrueForAll ContainsKey TryGetValue TryAdd Remove Equals StartsWith EndsWith IsNullOrEmpty IsNullOrWhiteSpace',
);
const TEXT = set(
  'Trim TrimStart TrimEnd Substring Replace ToLower ToUpper ToLowerInvariant ToUpperInvariant PadLeft PadRight Insert Join Format Concat',
);
const NUMBER = set('Count Length IndexOf LastIndexOf FindIndex CompareTo GetHashCode');

const list = (of) => simple('IEnumerable', [of]);

/** Methods that types of the library have themselves: an extension of that name is then not what is called. */
const OWN = {
  string: set(
    'StartsWith EndsWith Contains IndexOf LastIndexOf Replace Split Trim TrimStart TrimEnd Substring Insert Remove ToLower ToUpper CompareTo Equals',
  ),
  lists: set('Add AddRange Remove RemoveAt RemoveAll Insert Clear Contains IndexOf ForEach Sort Find FindAll Exists CopyTo'),
  sets: set('Add Remove RemoveAt Insert Clear Contains IndexOf CopyTo'),
  pairs: set('Add Remove Clear ContainsKey TryGetValue'),
};
export const isOfLinq = (name) =>
  SAME.has(name) ||
  ONE.has(name) ||
  /^(Select|SelectMany|GroupBy|Join|Zip|Aggregate|Any|All|Count|Sum|Average|Contains|To(List|Array|Dictionary|Lookup)|OfType|Cast|SequenceEqual)$/.test(
    name,
  );
export const hasItself = (on, name) =>
  (on.x === 'string'
    ? OWN.string
    : ELEMENTS.pairs.has(on.x)
      ? OWN.pairs
      : /^I(List|Collection)$/.test(on.x)
        ? OWN.sets
        : ELEMENTS.lists.has(on.x) && !/^I[A-Z]|^\[/.test(on.x)
          ? OWN.lists
          : null
  )?.has(name) ?? false;
// int.MaxValue, TimeSpan.FromSeconds(1), DateTime.UtcNow
const OF_ITS_TYPE =
  /^(MaxValue|MinValue|NaN|Epsilon|PositiveInfinity|NegativeInfinity|Zero|One|Now|UtcNow|Today|None|Parse|ParseExact|NewGuid|InvariantCulture|CurrentCulture|From(Days|Hours|Minutes|Seconds|Milliseconds|Ticks)|Add(Days|Hours|Minutes|Seconds|Milliseconds|Ticks|Months|Years)?|Subtract|ToUniversalTime|ToLocalTime)$/;
const VALUES = set(
  'sbyte byte short ushort int uint long ulong float double decimal char bool TimeSpan DateTime DateTimeOffset DateOnly TimeOnly Guid CancellationToken BigInteger CultureInfo',
);

/**
 * The type of `on.name`, or of `on.name(args)` when args are given. Functions among the arguments are read here,
 * for this is where it is known what they are given.
 */
export function memberOutside(on, name, args, reader, given = null) {
  const { program } = reader;
  if (on.names instanceof Map) return on.names.get(name) || null; // new { a, b }
  if (on.x === '(,)') {
    const at = on.names?.indexOf(name) ?? -1;
    return on.args[found(at) ? at : Number(/^Item(\d)$/.exec(name)?.[1]) - 1] || null;
  }
  if (!args && ENUMS.has(on.x)) return on;
  const of = elementOf(on, program);
  if (VALUES.has(on.x) && (OF_ITS_TYPE.test(name) || (name === 'Empty' && on.x === 'Guid'))) return on;
  /** Read the functions among the arguments, each given these types, and tell what the first of them returns. */
  const read = (...takes) => {
    const results = [];
    for (const a of args) {
      if (!a.isWaiting) continue;
      a.isWaiting = false;
      const type = simple('Func', [...takes, null]);
      results.push(a.group ? reader.grouped(a.group, type) : reader.ex(a.node, a.isFunction ? type : null));
    }
    return results;
  };
  if (!args) {
    if (name === 'Length' || name === 'Count') return simple('int');
    if (ELEMENTS.pairs.has(on.x)) return name === 'Values' ? list(on.args[1]) : name === 'Keys' ? list(on.args[0]) : null;
    if (on.x === 'KeyValuePair') return on.args[name === 'Key' ? 0 : 1] || null;
    if (/^(Value)?Tuple$/.test(on.x) && /^Item\d$/.test(name)) return on.args[name.slice(4) - 1] || null;
    if (on.x === 'Task' && name === 'CompletedTask') return on;
    if (on.x === 'IGrouping' && name === 'Key') return on.args[0];
    if (on.x === 'LinkedListNode' && name !== 'Value' && name !== 'List') return on;
    if (name === 'Result' || name === 'Value' || name === 'Current' || name === 'Target' || name === 'Span')
      return on.args?.[0] || null;
    if (on.x === 'string' && name === 'Empty') return on;
    return name === 'Message' || name === 'FullName' || name === 'Name' ? simple('string') : null;
  }
  if (name === 'GetType') return simple('Type');
  if (on.x === 'Convert' && /^To[A-Z]/.test(name)) return simple(name.slice(2));
  if (on.x === 'StringBuilder' && /^(Append\w*|Insert|Replace|Clear|Remove)$/.test(name)) return (read(), on);
  if (name === 'ToString') return (read(), simple('string'));
  if (name === 'ConfigureAwait' || name === 'GetAwaiter') return on;
  if (name === 'GetResult') return on.args?.[0] || null;
  if (on.x === 'Task' || on.x === 'ValueTask') {
    if (name === 'FromResult') return simple('Task', [given?.[0] || args[0]?.type]);
    if (name === 'Run') {
      const [r] = read();
      return r?.x === 'Task' ? r : simple('Task', r ? [r] : []);
    }
    if (
      name === 'Delay' ||
      (name === 'WhenAll' &&
        !elementOf(args[0]?.type, program)?.args?.length &&
        args.every((a) => a.type?.x === 'Task' && !a.type.args?.length))
    )
      return on;
    if (name === 'ContinueWith') return simple('Task', read(on));
    if (name === 'AsTask') return on;
  }
  if (ELEMENTS.pairs.has(on.x)) {
    const [key, value] = on.args;
    if (name === 'TryGetValue' || name === 'TryRemove') {
      for (const a of args) if (a.isWaiting && !a.isFunction && !a.group) (a.isWaiting = false), (a.type = reader.ex(a.node, value)); // prettier-ignore
      return simple('bool');
    }
    if (name === 'GetOrAdd' || name === 'AddOrUpdate') return (read(key, name === 'GetOrAdd' ? null : value), value || null);
    if (name === 'GetValueOrDefault') return value || null;
  }
  if (name === 'Invoke' && /^(Func|Action)$/.test(on.x)) return on.x === 'Func' ? on.args.at(-1) : null;
  if (on.x === 'string' && TEXT.has(name)) return (read(), simple('string'));
  if (on.x === 'string' && name === 'Split') return simple('[]', [simple('string')]);
  if (name === 'OfType' || name === 'Cast') return list(given?.[0]);
  if (of) {
    if (SAME.has(name)) return (read(of), list(of));
    if (ONE.has(name)) {
      const [r] = read(of);
      return (name === 'Min' || name === 'Max') && r !== undefined ? r : name.endsWith('Async') ? simple('Task', [of]) : of;
    }
    if (name === 'ToList' || name === 'ToArray') return (read(of), simple(name === 'ToList' ? 'List' : '[]', [of]));
    if (name === 'ToListAsync' || name === 'ToArrayAsync') return simple('Task', [simple('List', [of])]);
    if (name === 'Select' || name === 'ConvertAll') return list(read(of, simple('int'))[0] || given?.at(-1));
    if (name === 'SelectMany') {
      const results = args.map((a, i) => (a.isWaiting ? firstOf(a, i, results_(args), of, reader) : null));
      return list(args.length > 1 ? results.at(-1) : elementOf(results[0], program));
    }
    if (name === 'GroupBy') return list(simple('IGrouping', [read(of)[0], of]));
    if (name === 'ToLookup') return list(simple('IGrouping', [read(of)[0], of]));
    if (name === 'ToDictionary') {
      const [k, v] = read(of);
      return simple('Dictionary', [k || null, args.length > 1 && args[1].isFunction ? v : of]);
    }
    if (name === 'Zip') return (read(of, elementOf(args[0]?.type, program)), null);
    if (name === 'Aggregate') {
      const seed = args.length > 1 ? args[0].type : of;
      return (read(seed, of), seed);
    }
    if (name === 'GetEnumerator') return simple('IEnumerator', [of]);
    if (/^(ForEach|RemoveAll|Sum|Average|Any|All|Count|Exists|TrueForAll|FindIndex|LongCount)$/.test(name)) read(of);
    if (name === 'Sort') read(of, of);
  }
  if (YES.has(name)) return simple('bool');
  if (NUMBER.has(name)) return simple('int');
  return null;
}
const results_ = (args) => args;
/** SelectMany(x => x.Items, (x, item) => ...) */
function firstOf(a, i, args, of, reader) {
  a.isWaiting = false;
  if (a.group) return reader.grouped(a.group, simple('Func', [of, null]));
  const inner = i > 0 ? elementOf(args[0].got, reader.program) : null;
  a.got = reader.ex(a.node, simple('Func', i > 0 ? [of, inner, null] : [of, null]));
  return a.got;
}
