import { field } from '../parse.js';

// C# that the grammar does not know. It may then lose a whole class, so such places are written in another way that means
// the same to a reader of names. Every letter stays where it is, for arrows go by position.

/** @param {string} src @returns {string} a text of the same length */
export function mend(src) {
  let out = src;
  // ref partial struct S: it knows this only as `ref struct` or `partial struct`.
  if (out.includes('partial')) out = out.replace(/\bref(?=\s+partial\s+struct\b)/g, '   ');
  // (ref x) => x.Id
  if (out.includes('=>')) out = out.replace(/([(,]\s*)(ref|out|in|scoped)(?=\s+\w+\s*(?:,[^()]*)?\)\s*=>)/g, (_all, before, word) => before + ' '.repeat(word.length)); // prettier-ignore
  // (in Row x) => x.Id
  if (out.includes('=>')) out = out.replace(/([(,]\s*)in(?=\s+[\w.]+(?:<[^<>()]*>)?\??\s+\w+\s*[,)])/g, '$1  ');
  // is [.., 'a']: two of these in one expression are too much for it. `_` stands for anything as well.
  if (out.includes('..')) out = out.replace(/(\[\s*)\.\.(?=\s*,)|(,\s*)\.\.(?=\s*[\],])/g, '$1$2_ ');
  // Words that are names only in some places: bool async, [type]
  if (out.includes('async')) out = out.replace(/\basync(?=\s*(?:[^\s\w@(/]|(?:is|as)\s))/g, 'asyn_');
  if (out.includes('[')) {
    out = out.replace(/(\[\s*)(type|method|field|property|param)(?=\s*[^\s\w:])/g, (_all, before, word) => `${before}${word.slice(0, -1)}_`); // prettier-ignore
    out = out.replace(/(\?\s*)\[\](?=\s*:)/g, '$1_ '); // isNone ? [] : all
  }
  if (out.includes('allows')) out = out.replace(/,\s*allows\s+ref\s+struct\b/g, blank).replace(/\ballows\s+ref\s+struct\b/g, (all) => 'notnull'.padEnd(all.length)); // prettier-ignore
  // f(new Pair<A, B>(x) { IsOn = true }): (x) { is no cast, and with a mark nothing that looks like one.
  if (out.includes('new')) out = out.replace(/(\bnew\s+[\w.]+\s*<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>\(\s*[\w.]+)\)\s(?=\s*\{)/g, '$1!)'); // prettier-ignore
  if (out.includes('*')) out = pointers(out);
  if (out.includes('$')) {
    // $"{{{string.Join(", ", all)}}}": a string in what stands between three brackets
    if (out.includes('{{{')) out = out.replace(/(\$"(?:[^"\\\n{}]|\\.|\{\{(?!\{)|\}\})*)\{\{(\{.*)/g, (_all, before, rest) => `${before}((${rest.replace(/\}\}\}(?!\})/g, '}))')}`); // prettier-ignore
    out = out.replace(/(?<!@)\$(?=""(?!"))/g, ' '); // $""
    if (/\$@"|@\$"/.test(out)) out = quoted(out);
  }
  return assigned(out);
}

const blank = (text) => text.replace(/\S/g, ' ');

/** $@"""{file}"" is said twice": to the grammar three quotes are always the start or the end of a text. */
function quoted(src) {
  let out = '';
  let last = 0;
  for (const m of src.matchAll(/\$@"|@\$"/g)) {
    if (m.index < last) continue;
    let depth = 0;
    for (let i = m.index + 3; i < src.length; i++) {
      const c = src[i];
      const isTwice = c === src[i + 1];
      if (depth) {
        if (c === '"') i = endOfText(src, i);
        else if (c === '{') depth++;
        else if (c === '}') depth--;
      } else if (c === '"') {
        if (!isTwice) break;
        out += `${src.slice(last, i)}''`;
        last = ++i + 1;
      } else if (c === '{' && !isTwice) depth++;
      else if (isTwice && (c === '{' || c === '}')) i++;
    }
  }
  return out + src.slice(last);
}
/** Where a plain "text" ends that starts at a place. */
function endOfText(src, from) {
  let i = from + 1;
  while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
  return i;
}

/** *(long*)&d: what is read through a pointer. The cast alone says as much. */
function pointers(src) {
  const start = String.raw`^([ \t]*|.*[;{}][ \t]*)`;
  const isSet = String.raw`(?=[^;=\n]*[^;=!<>\n]=[^=])`;
  // *(int*)(to + 4) = 1; and *(int*)to = 1; and *to++ = 1; nothing but a name can be written to.
  let out = src.replace(
    new RegExp(String.raw`${start}\*(\s*\(\s*[\w.]+\s*\*+\s*\)\s*&?)([\w(])${isSet}`, 'gm'),
    (all, before, type, next) => `${before}${' '.repeat(type.length)}${next === '(' ? '_' : ' '}${next}`,
  );
  out = out.replace(new RegExp(String.raw`${start}\*(\w+)(\+\+|--)(?=\s*=[^=])`, 'gm'), '$1 $2  ');
  return out.replace(/\*(?=\s*\(\s*[\w.]+\s*\*+\s*\)\s*[&\w(*])/g, ' ');
}

/** Unsafe.Add(ref all, i) = value: a method may return a place to write to. */
function assigned(src) {
  const at = [];
  for (const m of src.matchAll(/\)(\s*)([-+*/%&|^]|<<|>>)?=(?![=>])/g)) {
    const from = opening(src, m.index);
    // (a, b) = pair, var (a, b) = pair
    if (from === null || !from || !/[\w>]/.test(src[from - 1]) || /\bvar$/.test(src.slice(Math.max(0, from - 4), from))) continue;
    // A sum alone is no statement: `_=` in the space before it makes it one.
    const line = src.lastIndexOf('\n', from) + 1;
    if (/\/\/|^\s*\*/.test(src.slice(line, from))) continue; // it stands in a comment
    const [indent] = /^[ \t]*/.exec(src.slice(line, from)) || [''];
    if (indent.length > 1 && !/=|;/.test(src.slice(line, from))) at.push([line + indent.length - 2, '_=']);
    at.push([m.index + 1 + m[1].length, '|'.padEnd(m[0].length - 1 - m[1].length)]);
  }
  let out = '';
  let last = 0;
  for (const [from, text] of at) {
    if (from < last) continue;
    out += src.slice(last, from) + text;
    last = from + text.length;
  }
  return last ? out + src.slice(last) : src;
}
/** Where the bracket opens that is closed at a place, or null if that is far away. */
function opening(src, end) {
  let depth = 0;
  for (let i = end; i > 0 && end - i < 2000; i--) {
    if (src[i] === ')') depth++;
    else if (src[i] === '(' && --depth === 0) return i;
  }
  return null;
}

/** What ends with a whole expression, which goes before `?.` in the grammar and after it in the language. */
const LOOSE = new Set(['binary_expression', 'cast_expression', 'prefix_unary_expression', 'await_expression']);
const lastOf = (n) => field(n, 'right') || field(n, 'value') || n.k.at(-1);
/** What a chain of dots and brackets starts with, one step down: a.b() -> a.b -> a. */
const headOf = (n) => {
  if (n.t === 'conditional_access_expression') return field(n, 'condition');
  if (n.t === 'invocation_expression') return field(n, 'function');
  if (n.t === 'postfix_unary_expression') return n.k[0];
  return /^(member|element)_access_expression$/.test(n.t) ? field(n, 'expression') : null;
};
const put = (n, at, isIn, f) => {
  isIn.k[isIn.k.indexOf(at)] = n;
  Object.assign(n, { p: isIn, f });
};

/** The name of a type as the value that it is. */
function asValue(n) {
  if (n.t !== 'qualified_name') return n;
  const [on, name] = [asValue(field(n, 'qualifier')), field(n, 'name')];
  return Object.assign(n, { t: 'member_access_expression', k: [Object.assign(on, { f: 'expression', p: n }), name] });
}
const sum = (n, left, right) =>
  Object.assign(n, { t: 'binary_expression', k: [Object.assign(left, { f: 'left', p: n }), Object.assign(right, { f: 'right', p: n })] }); // prettier-ignore
/** f(a * b) is no pointer called b, and (a) - b is no cast of -b: these are sums. */
function summed(n, src) {
  const type = field(n, 'type');
  if (n.t === 'declaration_expression') {
    const name = field(n, 'name');
    if (type?.t === 'pointer_type' && name && !/\bout\s*$/.test(src.slice(n.p.s, n.s))) sum(n, asValue(type.k[0]), name);
    return;
  }
  const value = field(n, 'value');
  if (value?.t !== 'prefix_unary_expression' || !/[-+*&]/.test(src[value.s]) || !type) return;
  if (!/^(identifier|qualified_name|generic_name)$/.test(type.t)) return;
  const inside = asValue(type);
  const left = { t: 'parenthesized_expression', s: n.s, e: src.indexOf(')', type.e) + 1, k: [inside] };
  Object.assign(inside, { f: null, p: left });
  sum(n, left, lastOf(value));
}

/**
 * The grammar reads `a ?? b?.C()` as `(a ?? b)?.C()`, and `!b?.C` as `(!b)?.C`. Here all goes where it belongs. A whole
 * chain with a question mark in it may give null: that is what `isMaybe` says.
 */
export function regroup(root, src) {
  const sums = [];
  const next = [root]; // a list, for long sums are deep trees
  while (next.length) {
    let n = next.pop();
    if (n.t === 'declaration_expression' || n.t === 'cast_expression') sums.push(n);
    let c = n;
    let head = headOf(c);
    // *a.b is *(a.b) as well.
    const isAhead = () => (c.t === 'conditional_access_expression' ? LOOSE.has(head.t) : head.t === 'prefix_unary_expression' && src[head.s] === '*'); // prettier-ignore
    while (head && !isAhead()) head = headOf((c = head));
    if (head && n.p) {
      let last = lastOf(head);
      while (LOOSE.has(last.t)) last = lastOf(last);
      const [isIn, f, headF] = [last.p, last.f, head.f];
      put(head, n, n.p, n.f);
      put(n, last, isIn, f);
      put(last, head, c, headF);
      for (let x = c; x !== isIn; x = x.p) x.s = last.s;
      for (let x = isIn; x !== head.p; x = x.p) x.e = n.e;
      n = head;
    }
    if (n.t === 'conditional_access_expression') {
      let top = n;
      while (top.p && headOf(top.p) === top) top = top.p;
      top.isMaybe = true;
    }
    next.push(...n.k);
  }
  for (const n of sums) summed(n, src);
  return root;
}
