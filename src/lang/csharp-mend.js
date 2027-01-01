import { field } from '../parse.js';
import { codeOf } from './csharp-lex.js';

// C# that the grammar does not know. It may then lose a whole class, so such places are written in another way that means
// the same to a reader of names. Every letter stays where it is, for arrows go by position.

/** @param {string} src @returns {string} a text of the same length */
export function mend(src) {
  // Of what is said in texts and comments nothing is to be changed, and it must not look like code.
  const marks = [];
  const code = codeOf(src, { twice: (from, to, kind) => marks.push([from, to, kind]) });
  const mended = mendCode(code);
  const changes = differences(code, mended);
  if (src.includes('$')) changes.push(...marksIn(src, marks));
  if (!changes.length) return src;
  changes.sort((a, b) => a[0] - b[0]);
  const out = [];
  let last = 0;
  for (const [at, text] of changes) {
    if (at < last) continue;
    out.push(src.slice(last, at), text);
    last = at + text.length;
  }
  return out.join('') + src.slice(last);
}
/** [place, what stands there now] for all that is not the same in two texts of one length. */
function differences(a, b) {
  const out = [];
  if (a === b) return out;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    let end = i + 1;
    while (end < a.length && a[end] !== b[end]) end++;
    out.push([i, b.slice(i, end)]);
    i = end;
  }
  return out;
}
/** What the grammar does not know in texts with holes: "" in $@"...", three brackets in a row, and $"". */
function marksIn(src, marks) {
  const out = [...src.matchAll(/(?<![@$"])\$(?=""(?!"))/g)].map((m) => [m.index, ' ']);
  for (const [from, to, kind] of marks) {
    if (!kind.marks) continue;
    if (src[from] === '"') out.push([from, "''"]);
    // {{{x}}}: a bracket, a hole and a bracket
    else if (src[to] === '{') out.push([from, '((']);
    else if (src[from] === '}' && src[from - 1] === '}') out.push([from, '))']);
  }
  return out;
}

function mendCode(code) {
  let out = code;
  // ref partial struct S: it knows this only as `ref struct` or `partial struct`.
  if (out.includes('partial')) out = out.replace(/\bref(?=\s+partial\s+struct\b)/g, '   ');
  // (ref x) => x.Id, but not `_ when Find(k, out x) => x`
  if (out.includes('=>')) out = out.replace(/([(,]\s*)(ref|out|in|scoped)(?=\s+\w+\s*(?:,[^()]*)?\)\s*=>)/g, (all, before, word, at) => (isCall(out, at) ? all : before + ' '.repeat(word.length))); // prettier-ignore
  // (in Row x) => x.Id
  if (out.includes('=>')) out = out.replace(/([(,]\s*)in(?=\s+[\w.]+(?:<[^<>()]*>)?\??\s+\w+\s*[,)])/g, '$1  ');
  if (out.includes('..')) {
    // is [.., 'a']: two of these in one expression are too much for it. `_` stands for anything as well.
    out = out.replace(/(\[\s*)\.\.(?=\s*,)|(,\s*)\.\.(?=\s*[\],])/g, '$1$2_ ');
    out = out.replace(/([[,]\s*)\.\.(?=\s*var\s+\w+\s*[\],])/g, '$1  '); // [1, .. var rest]
  }
  // Words that are names only in some places: bool async, [type]
  if (out.includes('async')) out = out.replace(/\basync(?=\s*(?:[^\s\w@(/]|(?:is|as)\s))/g, 'asyn_');
  if (out.includes('[')) {
    out = out.replace(/(\[\s*)(type|method|field|property|param)(?=\s*[^\s\w:])/g, (_all, before, word) => `${before}${word.slice(0, -1)}_`); // prettier-ignore
    out = out.replace(/(\?\s*)\[\](?=\s*:)/g, '$1_ '); // isNone ? [] : all
    // [Box b] when b.IsOpen => 1, as (Box b) when: `when` after a list is a name to it
    out = out.replace(/\[([^[\]]*)\](?=\s+when\b)/g, '($1)');
    // it is Shop ? [it] : all, where it takes Shop?[] for a type
    out = out.replace(/(\b(?:is|not|and|or)\s+[\w.]+\s+\?\s+)\[([^[\]]+)\](?=\s*:)/g, '$1($2)');
    // isOne ? isTwo ? [a] : b : c. With a space before it, it is a list, and not a?[b]. Of what is a list.
    out = out.replace(/(\?[^?:;{}[\]]*\?\s+)\[([^[\]]*)\](?=\s*:)/g, '$1($2)');
  }
  // from _ in all: it takes any letter for a name, but not this
  if (out.includes('from')) out = out.replace(/(\bfrom\s+)_(?=\s+in\b)/g, `$1${NOBODY}`);
  if (out.includes('extension')) out = out.replace(EXTENSION, EXTENDS);
  if (out.includes('allows')) out = out.replace(/,\s*allows\s+ref\s+struct\b/g, blank).replace(/\ballows\s+ref\s+struct\b/g, (all) => 'notnull'.padEnd(all.length)); // prettier-ignore
  // f(new Pair<A, B>(x) { IsOn = true }): (x) { is no cast, and with a mark nothing that looks like one.
  if (out.includes('new')) out = out.replace(/(\bnew\s+[\w.]+\s*<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>\(\s*[\w.]+)\)\s(?=\s*\{)/g, '$1!)'); // prettier-ignore
  if (out.includes('*')) out = pointers(out);
  return assigned(out);
}
const NOBODY = 'ª';
// extension<T>(Shop<T> shop) { ... }: what a class with this in its head looks like has the same parts. See csharp-declare.js.
const EXTENSION = /\bextension(?=\s*(?:<[^<>()]*>\s*)?\()(?=[^;{}=]{0,2000}\{)/g;
const EXTENDS = 'class ex_';

const blank = (text) => text.replace(/\S/g, ' ');

/** Does what stands at a place belong to f(...), and not to the parameters of (...) => x? */
function isCall(code, at) {
  let i = at;
  for (let depth = 0; i > 0 && at - i < 500; i--) {
    if (code[i] === ')') depth++;
    else if (code[i] === '(' && depth-- === 0) break;
  }
  const before = /([\w>\]]+)\s*$/.exec(code.slice(Math.max(0, i - 60), i))?.[1];
  return Boolean(before) && !/^(return|async|static|await|in)$/.test(before);
}

/** *(long*)&d: what is read through a pointer. The cast alone says as much. */
function pointers(src) {
  const start = String.raw`^([ \t]*|.{0,300}[;{}][ \t]*|[ \t]*(?:if|while|for)\b.{0,300}\)[ \t]*|[ \t]*else[ \t]+)`;
  const isSet = String.raw`(?=[^;=\n]*[^;=!<>\n]=[^=])`;
  // *(int*)(to + 4) = 1; and *(int*)to = 1; and *to++ = 1; nothing but a name can be written to.
  let out = src.replace(
    new RegExp(String.raw`${start}\*(\s*\(\s*[\w.]+\s*\*+\s*\)\s*&?)([\w(])${isSet}`, 'gm'),
    (all, before, type, next) => `${before}${' '.repeat(type.length)}${next === '(' ? '_' : ' '}${next}`,
  );
  out = out.replace(new RegExp(String.raw`${start}\*(\w+)(\+\+|--)(?=\s*=[^=])`, 'gm'), '$1 $2  ');
  out = out.replace(new RegExp(String.raw`${start}\*(\+\+|--)(?=\w+\s*=[^=])`, 'gm'), '$1   ');
  // *(to + 1) = 2; as _(to + 1) = 2, which `assigned` makes something of
  out = out.replace(new RegExp(String.raw`${start}\*(?=\([^;=\n]*\)\s*(?:[-+*/%&|^]|<<|>>)?=[^=])`, 'gm'), '$1_');
  out = out.replace(/(\bref\s+)\*(?=\s*\()/g, '$1 ');
  // 1 + *(at + 5): the sum in it may be read as one of pointers
  out = out.replace(/([(,=+\-/%&|^<>!?:]\s*|\breturn\s+)\*(?=\((?!\s*[\w.]+\s*\*+\s*\)))/g, '$1 ');
  return out.replace(/\*(?=\s*\(\s*[\w.]+\s*\*+\s*\)\s*[&\w(*])/g, ' ');
}

/** Unsafe.Add(ref all, i) = value: a method may return a place to write to. And all?.Name = value. */
function assigned(src) {
  const at = [];
  for (const m of src.matchAll(/(\)|\?\.\w[\w.]*(?:\[[^\][\n]*\])?)(\s*)(\?\?|[-+*/%&|^]|<<|>>)?=(?![=>])/g)) {
    const isCalled = m[1] === ')';
    const from = isCalled ? opening(src, m.index) : m.index;
    // (a, b) = pair, var (a, b) = pair
    if (from === null || !from || !/[\w>\])]/.test(src[from - 1]) || /\bvar$/.test(src.slice(Math.max(0, from - 4), from)))
      continue;
    // A sum alone is no statement: `_=` in the space before it makes it one.
    const line = src.lastIndexOf('\n', from) + 1;
    const [indent] = /^[ \t]*/.exec(src.slice(line, from)) || [''];
    const before = src.slice(line, from);
    if (indent.length > 1 && !/=|;/.test(before)) at.push([line + indent.length - 2, '_=']);
    else if (!isCalled) {
      // { all?.Name = value; }
      const start = Math.max(before.lastIndexOf('{'), before.lastIndexOf(';')) + 1;
      const gap = /^\s*/.exec(before.slice(start))[0].length;
      if (!start || /=/.test(before.slice(start)) || !gap) continue;
      at.push([line + start + gap - 1, '']);
    }
    const mark = m.index + m[1].length + m[2].length;
    at.push([mark, '|'.padEnd(m[0].length - m[1].length - m[2].length)]);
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
/** The last part of what goes before: b in a ?? b, and in x is a or b. null where a pattern ends with something else. */
function endOf(n) {
  let last = lastOf(n);
  while (LOOSE.has(last.t) || (/_pattern$/.test(last.t) && last.k.length)) {
    if (/^(declaration|recursive|type|var|list)_pattern$/.test(last.t)) return null;
    last = lastOf(last);
  }
  return /_pattern$/.test(last.t) ? null : last;
}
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
/** And the other way round. */
function asType(n) {
  if (n.t !== 'member_access_expression') return n;
  const [on, name] = [asType(field(n, 'expression')), field(n, 'name')];
  return Object.assign(n, { t: 'qualified_name', k: [Object.assign(on, { f: 'qualifier', p: n }), name] });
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

/** In `all?[0].Name` the brackets ask for one of many. The grammar has the same for `[a, b]`, which makes a list. */
function isMaking(n) {
  let c = n;
  while (c.p && headOf(c.p) === c) c = c.p;
  const isAsked = c.p?.t === 'conditional_access_expression';
  const isKey = c === n && c.p?.t === 'assignment_expression' && c.f === 'left' && c.p.p?.t === 'initializer_expression';
  return !isAsked && !isKey;
}
/** `x is not Shop<int> && y`: a pattern ends before `&&`, and what is written with < > in one is a type. */
function matched(n) {
  const [first] = n.k;
  if (first?.t === 'binary_expression') {
    let leaf = first;
    while (leaf.t === 'binary_expression' && field(leaf, 'left')) leaf = field(leaf, 'left');
    let whole = n;
    while (whole.p && whole.t !== 'is_pattern_expression') whole = whole.p;
    const isEnd = whole.t === 'is_pattern_expression' && whole.p && whole.e === n.e;
    if (!isEnd || leaf === first) return;
    const [isIn, f] = [leaf.p, leaf.f];
    put(first, whole, whole.p, whole.f);
    put(leaf, first, n, null);
    put(whole, leaf, isIn, f);
    for (let x = n; x !== isIn; x = x.p) x.e = leaf.e;
    for (let x = isIn; x !== first.p; x = x.p) x.s = whole.s;
  }
  const [said] = n.k;
  if (said?.t === 'generic_name' || (said?.t === 'member_access_expression' && field(said, 'name')?.t === 'generic_name'))
    Object.assign(n, { t: 'type_pattern', k: [asType(said)] });
}
/** `x is > 1 ? a : b` compares x with 1, and not with `1 ? a : b`. */
function asked(n) {
  const [both] = n.k;
  const value = both?.t === 'conditional_expression' && field(both, 'condition');
  let whole = n;
  while (whole.p && /_pattern$/.test(whole.t)) whole = whole.p;
  if (!value || whole.t !== 'is_pattern_expression' || !whole.p || whole.e !== n.e) return;
  put(both, whole, whole.p, whole.f);
  put(value, both, n, null);
  put(whole, value, both, 'condition');
  for (let x = n; x !== both; x = x.p) x.e = value.e;
  both.s = whole.s;
}
/** Shop < T as the type Shop<T> that it is, put in the place of the name. null if it is something else. */
function generic(name, of, src) {
  if (!/^(qualified_name|member_access_expression|identifier)$/.test(name?.t)) return null;
  const last = name.t === 'identifier' ? name : field(name, 'name');
  if (last?.t !== 'identifier' || src.slice(last.e, of.s).trim() !== '<') return null;
  const e = src.indexOf('>', of.e) + 1;
  const whole = { t: 'generic_name', s: last.s, e };
  put(whole, last, last.p, last.f);
  const list = { t: 'type_argument_list', s: src.indexOf('<', last.e), e, f: null, p: whole, k: [asType(of)] };
  Object.assign(of, { p: list, f: null });
  whole.k = [Object.assign(last, { p: whole, f: null }), list];
  return whole;
}
/** `x is Shop<T> && y` is no `((x is Shop) < T) > &&y`. */
function compared(n, src) {
  const [less, both] = [field(n, 'left'), field(n, 'right')];
  if (both?.t !== 'prefix_unary_expression' || both.k[0]?.t !== 'prefix_unary_expression' || src.slice(both.s, both.s + 2) !== '&&') return; // prettier-ignore
  const [whole, of] = less?.t === 'binary_expression' ? [field(less, 'left'), field(less, 'right')] : [];
  if (!of || !/^is_(pattern_)?expression$/.test(whole.t)) return;
  const type = generic(whole.t === 'is_expression' ? field(whole, 'right') : endOf(whole), of, src);
  if (!type) return;
  for (let x = type.p; x !== less; x = x.p) x.e = type.e;
  sum(n, whole, both.k[0].k[0]);
}
/** And in `foreach (Shop<T> shop in all)` nothing is compared. */
function looped(n, src) {
  const both = field(n, 'left');
  const [less, name] = both.t === 'binary_expression' ? [field(both, 'left'), field(both, 'right')] : [];
  if (less?.t !== 'binary_expression' || name?.t !== 'identifier') return;
  const [on, of] = [field(less, 'left'), field(less, 'right')];
  const type = generic(on, of, src);
  if (!type) return;
  // Of A.Shop<T> all is the type, and not only its last name.
  const whole = on === type.k[0] ? type : asType(Object.assign(on, { e: type.e }));
  n.k.splice(n.k.indexOf(both), 1, Object.assign(whole, { p: n, f: 'type' }), Object.assign(name, { p: n, f: 'left' }));
}

/**
 * The grammar reads `a ?? b?.C()` as `(a ?? b)?.C()`, and `!b?.C` as `(!b)?.C`. Here all goes where it belongs. A whole
 * chain with a question mark in it may give null: that is what `isMaybe` says.
 */
export function regroup(root, src) {
  const sums = [];
  const signs = [];
  const loops = [];
  const patterns = [];
  const lists = [];
  const next = [root]; // a list, for long sums are deep trees
  while (next.length) {
    const n = next.pop();
    if (n.t === 'declaration_expression' || n.t === 'cast_expression') sums.push(n);
    if (n.t === 'binary_expression') signs.push(n);
    if (n.t === 'foreach_statement' && !field(n, 'type')) loops.push(n);
    if (n.t === 'constant_pattern' || n.t === 'relational_pattern') patterns.push(n);
    if (n.t === 'element_binding_expression') lists.push(n);
    let c = n;
    let head = headOf(c);
    // *a.b is *(a.b) as well, and `x is Kind.A or Kind.B` is no B of something.
    const isAhead = () => head.t === 'is_pattern_expression' || (c.t === 'conditional_access_expression' ? LOOSE.has(head.t) : head.t === 'prefix_unary_expression' && src[head.s] === '*'); // prettier-ignore
    while (head && !isAhead()) head = headOf((c = head));
    const last = head && n.p && endOf(head);
    if (last) {
      const [isIn, f, headF] = [last.p, last.f, head.f];
      put(head, n, n.p, n.f);
      put(n, last, isIn, f);
      put(last, head, c, headF);
      for (let x = c; x !== isIn; x = x.p) x.s = last.s;
      for (let x = isIn; x !== head.p; x = x.p) x.e = n.e;
      next.push(head); // and once more from there
      continue;
    }
    if (n.t === 'conditional_access_expression') {
      let top = n;
      while (top.p && headOf(top.p) === top) top = top.p;
      top.isMaybe = true;
    }
    for (const k of n.k) next.push(k); // there may be more than fit into one call
  }
  for (const n of sums) summed(n, src);
  for (const n of signs) compared(n, src);
  for (const n of loops) looped(n, src);
  for (const n of patterns) (n.t === 'constant_pattern' ? matched : asked)(n);
  for (const n of lists) if (isMaking(n)) n.t = 'collection_expression';
  return root;
}
