// What the walkers of all languages share.

/** Languages that can refer to each other. */
export const FAMILY = {
  c: 'c',
  cpp: 'c',
  python: 'py',
  javascript: 'js',
  typescript: 'js',
  tsx: 'js',
  vue: 'js',
  svelte: 'js',
  rust: 'rs',
  java: 'java',
  csharp: 'cs',
  php: 'php',
  bash: 'sh',
};

export const SKIP = new Set([
  'string_literal',
  'char_literal',
  'raw_string_literal',
  'number_literal',
  'integer',
  'float',
  'system_lib_string',
]);
/** Is this a symbol? null is none, a negative number a whole file, and null >= 0 is true. */
export const found = (id) => Number.isInteger(id) && id >= 0;
export const each = (n, fn) => {
  for (const c of n.k) fn(c);
};

/** How many folders two paths share from the root on. */
export function common(a, b) {
  const x = a.split('/');
  const y = b.split('/');
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return i;
}
/** What a class goes by in the tables of its file. */
export const keyOf = (sym) => sym.key || sym.name;
