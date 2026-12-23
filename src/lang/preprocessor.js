// The C preprocessor, as far as a map needs it: which #if branch counts, and which words are there
// only for the compiler. The map shows one build, the most common one: Linux, gcc, C11.
import { field } from '../parse.js';

const NO = 0;
const MAYBE = 1;
const YES = 2;
const ELSEWHERE =
  /WIN32|WIN64|WINDOWS|_MSC_|MINGW|CYGWIN|__APPLE__|__MACH__|BORLANDC|SUNPRO|WATCOM|__OS2__|__VMS|AMIGA|MSDOS|__arm|ARM64|__aarch64__|BIG_ENDIAN/;
const HERE =
  /^(__GNUC__|__STDC__|__STDC_VERSION__|__STDC_HOSTED__|__linux__|__unix__|__x86_64__|__LP64__|__ELF__|__SIZE_TYPE__|__has_\w+|__SIZEOF_\w+)$/;
const VALUE = { __STDC_VERSION__: 201112, __GNUC__: 13, __cplusplus: 201703 };

const DECORATION = /^(extern|static|inline|const|register|volatile|restrict|far|__?\w+|\[\[.*|"C")(?=[\s(]|$)/;

/**
 * What the files of the repository define: all names, and the `noise` among them, words that
 * expand to nothing or to an attribute, such as ZEXPORT or GIT_FORMAT_PRINTF(1, 2).
 */
export function macrosDefinedIn(files) {
  const names = new Set();
  const meaning = new Set();
  const calls = new Set();
  for (const f of files) {
    for (const [, name, params, rest] of f.src.matchAll(/#[ \t]*define[ \t]+(\w+)(\([^)\n]*\))?([^\n]*)/g)) {
      names.add(name);
      if (params) calls.add(name);
      const text = rest.replace(/\/\*.*?(\*\/|$)|\/\/.*/g, '').trim();
      if (text && !DECORATION.test(text)) meaning.add(name);
    }
  }
  const noise = [...names].filter((n) => !meaning.has(n) && n.length > 2);
  const either = (list) => (list.length ? new RegExp(`(?<!\\w)(${list.join('|')})(?!\\w)`, 'g') : null);
  return { names, words: either(noise.filter((n) => !calls.has(n))), calls: either(noise.filter((n) => calls.has(n))) };
}

/** Is this node in a branch that is compiled? 0 no, 1 cannot tell, 2 yes. */
export function isTaken(node, src, defined, cpp) {
  let sure = YES;
  for (let n = node; n?.p; n = n.p) {
    const up = n.p;
    if (!/^preproc_(if|ifdef|elif|else)$/.test(up.t) || n.f === 'condition' || n.f === 'name') continue;
    const own = up.t === 'preproc_else' ? YES : holdsTrue(up, src, defined, cpp);
    sure = Math.min(sure, n.f === 'alternative' ? YES - own : own);
  }
  return sure;
}

function holdsTrue(n, src, defined, cpp) {
  const text = (e) => src.slice(e.s, e.e);
  const isDefined = (w) => {
    if (w === '__cplusplus') return cpp ? YES : NO;
    if (ELSEWHERE.test(w)) return NO;
    return HERE.test(w) ? YES : defined.names.has(w) ? MAYBE : NO;
  };
  const name = field(n, 'name');
  if (name) return /^#\s*ifndef/.test(src.slice(n.s, n.s + 12)) ? YES - isDefined(text(name)) : isDefined(text(name));
  const value = (e) => {
    if (!e) return MAYBE;
    switch (e.t) {
      case 'parenthesized_expression':
        return value(e.k[0]);
      case 'preproc_defined':
      case 'identifier':
        return isDefined(text(e.t === 'identifier' ? e : e.k[0]));
      case 'number_literal':
        return Number.parseInt(text(e), 0) ? YES : NO;
      case 'unary_expression':
        return text(e)[0] === '!' ? YES - value(e.k[0]) : MAYBE;
      case 'binary_expression': {
        const [a, b] = e.k;
        const op = src
          .slice(a.e, b.s)
          .replace(/\/\*.*?\*\//gs, '')
          .trim();
        if (op === '&&') return Math.min(value(a), value(b));
        if (op === '||') return Math.max(value(a), value(b));
        const v = VALUE[text(a)];
        const w = Number.parseInt(text(b), 10);
        if (v === undefined || Number.isNaN(w)) return ELSEWHERE.test(text(a)) ? NO : MAYBE;
        return { '>=': v >= w, '>': v > w, '<': v < w, '<=': v <= w, '==': v === w, '!=': v !== w }[op] ? YES : NO;
      }
      default:
        return MAYBE;
    }
  };
  return value(field(n, 'condition'));
}

/**
 * Words such as GIT_BEGIN_DECL on a line of their own, LUA_API before a type, or ZEXPORT before a
 * name make the parser lose its way. Blank them out, and call note(name, start) for each. Offsets
 * stay the same.
 */
export function hideMacroWords(src, defined, note) {
  const directive = (text, at) => /^[ \t]*#/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at + 1));
  const cuts = []; // [from, to, name]
  if (defined.words)
    for (const m of src.matchAll(defined.words)) if (!directive(src, m.index)) cuts.push([m.index, m.index + m[1].length, m[1]]);
  if (defined.calls) {
    for (const m of src.matchAll(defined.calls)) {
      const end = closing(src, m.index + m[1].length);
      if (end && !directive(src, m.index)) cuts.push([m.index, end, m[1]]);
    }
  }
  const spots = [
    /^()([A-Z][A-Z0-9_]{2,})[ \t]*$/gm,
    /^((?:(?:static|extern|inline)[ \t]+)*)([A-Z][A-Z0-9_]{2,})(?=[ \t]+(?:\w+[ \t*]+)+\(?\w+\)?[ \t]*\()/gm,
  ];
  for (const re of spots) {
    for (const m of src.matchAll(re)) {
      const from = m.index + m[1].length;
      if (!m[1] && /[,({=|&?:+*\\-]\s*$/.test(src.slice(Math.max(0, from - 200), from))) continue; // part of an expression
      cuts.push([from, from + m[2].length, m[2]]);
    }
  }
  if (!cuts.length) return src;
  cuts.sort((a, b) => a[0] - b[0]);
  let out = '';
  let at = 0;
  for (const [from, to, name] of cuts) {
    if (from < at) continue;
    note(name, from);
    out += src.slice(at, from) + src.slice(from, to).replace(/[^\n]/g, ' ');
    at = to;
  }
  return out + src.slice(at);
}

/** Where the brackets that open after `at` close, or 0. */
function closing(src, at) {
  while (src[at] === ' ' || src[at] === '\t') at++;
  if (src[at] !== '(') return 0;
  for (let i = at, depth = 0; i < Math.min(src.length, at + 400); i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i + 1;
  }
  return 0;
}
