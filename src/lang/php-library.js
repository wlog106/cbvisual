// What comes with PHP itself: php-library.txt, which tools/php-library/make.php writes.
import fs from 'node:fs';
import path from 'node:path';

let functions; // name of a function -> the places of the arguments that it may give a new value
let classes; // name -> { name, kind, above: [name], methods: Map(name -> the class it gives, or '') }

function load() {
  const [first, ...lines] = fs.readFileSync(path.join(import.meta.dirname, 'php-library.txt'), 'utf8').split('\n');
  functions = new Map(first.toLowerCase().split(' ').map((n) => n.split('&')).map(([n, at = '']) => [n, at ? at.split(',').map(Number) : []])); // prettier-ignore
  classes = new Map();
  for (const line of lines) {
    const [, kind, name, above, methods] = /^(\w+) ([\w\\]+):([^|]*)(.*)$/.exec(line) || [];
    if (!name) continue;
    const all = methods.split('|').slice(1).map((m) => m.split(' ')); // prettier-ignore
    classes.set(name.toLowerCase(), {
      name,
      kind,
      above: above.split(' ').filter(Boolean).map((a) => a.toLowerCase()), // prettier-ignore
      methods: new Map(all.map(([m, gives = '']) => [m.toLowerCase(), gives.toLowerCase()])),
    });
  }
}
export function isBuiltinFunction(name) {
  if (!functions) load();
  return functions.has(name.toLowerCase());
}
/** Which arguments a function of PHP may give a new value: 2 for preg_match($a, $b, $found). */
export function changedBy(name) {
  if (!functions) load();
  if (/^(end|reset|next|prev|key|current)$/.test(name)) return []; // these only look at another place in an array
  return functions.get(name) || [];
}
export function builtin(name) {
  if (!classes) load();
  return classes.get(name);
}

/** What holds other values, and which of its type parameters says of what kind they are when one goes through it. */
export const HOLDS = new Map([
  ['traversable', 1],
  ['iterator', 1],
  ['iteratoraggregate', 1],
  ['generator', 1],
  ['arrayaccess', 1],
  ['arrayiterator', 1],
  ['arrayobject', 1],
  ['recursivearrayiterator', 1],
  ['iteratoriterator', 1],
  ['filteriterator', 1],
  ['callbackfilteriterator', 1],
  ['limititerator', 1],
  ['cachingiterator', 1],
  ['appenditerator', 1],
  ['outeriterator', 1],
  ['seekableiterator', 1],
  ['splobjectstorage', 0],
  ['spldoublylinkedlist', 0],
  ['splqueue', 0],
  ['splstack', 0],
  ['splfixedarray', 0],
  ['splheap', 0],
  ['splminheap', 0],
  ['splmaxheap', 0],
  ['splpriorityqueue', 1],
  ['weakmap', 1],
]);
/** Methods of these that give one of the values. */
export const GIVES_ONE = new Set(['current', 'offsetget', 'pop', 'shift', 'top', 'bottom', 'dequeue', 'extract', 'peek']);

/** Functions that give a value, or all values, of the array that they are given first. */
export const ONE_OF = new Set(['array_pop', 'array_shift', 'current', 'pos', 'end', 'reset', 'next', 'prev', 'min', 'max', 'array_find']); // prettier-ignore
export const SAME_ARRAY = new Set([
  'array_filter',
  'array_values',
  'array_reverse',
  'array_slice',
  'array_unique',
  'array_diff',
  'array_diff_key',
  'array_diff_assoc',
  'array_udiff',
  'array_intersect',
  'array_intersect_key',
  'array_merge',
  'array_replace',
  'array_pad',
  'array_splice',
  'array_change_key_case',
  'iterator_to_array',
]);
/** Of these, the ones after which [0] is still what it was. */
export const KEEPS_PLACES = new Set(['array_values', 'array_merge', 'array_replace', 'array_pad', 'iterator_to_array']);
/** Functions that call what they are given with values of an array: name -> [place of the function, place of the array, how many values] */
export const CALLS_WITH = new Map([
  ['array_map', [0, 1, 1]],
  ['array_filter', [1, 0, 1]],
  ['array_walk', [1, 0, 1]],
  ['array_any', [1, 0, 1]],
  ['array_all', [1, 0, 1]],
  ['array_find', [1, 0, 1]],
  ['array_find_key', [1, 0, 1]],
  ['usort', [1, 0, 2]],
  ['uasort', [1, 0, 2]],
]);
