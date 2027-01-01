// A small line-aware tokenizer. It only needs to look right, so it knows comments, strings,
// numbers and keywords, and nothing about grammar. Output per line: [column, text, class].
import { charWidth, expandTabs, widthOf } from './layout.js';

export const TOKENS = ['text', 'key', 'str', 'com', 'num', 'link', 'def'];
const T = Object.fromEntries(TOKENS.map((name, i) => [name, i]));

const words = (s) => new Set(s.trim().split(/\s+/));
const C_WORDS = words(`
  auto break case char const constexpr continue default do double else enum extern float for goto if inline int long
  register return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false
  NULL nullptr class public private protected virtual override final template typename namespace using new delete this
  operator try catch throw friend explicit noexcept`);
const JS_WORDS = words(`
  async await break case catch class const continue debugger default delete do else export extends finally for from
  function get if import in instanceof interface let new null of return set static super switch this throw true false
  try type typeof undefined var void while with yield enum implements private protected public readonly abstract as
  declare namespace keyof infer never unknown any string number boolean`);
const KEYWORDS = {
  c: C_WORDS,
  cpp: C_WORDS,
  javascript: JS_WORDS,
  typescript: JS_WORDS,
  tsx: JS_WORDS,
  vue: JS_WORDS,
  svelte: JS_WORDS,
  go: words(`
    break case chan const continue default defer else fallthrough for func go goto if import interface map package range
    return select struct switch type var nil true false iota`),
  python: words(`
    and as assert async await break class continue def del elif else except finally for from global if import in is
    lambda nonlocal not or pass raise return try while with yield None True False self match case`),
  rust: words(`
    as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut
    pub ref return self Self static struct super trait true type unsafe use where while`),
  java: words(`
    abstract assert boolean break byte case catch char class const continue default do double else enum extends final
    finally float for if implements import instanceof int interface long native new null package private protected
    public record return short static super switch synchronized this throw throws transient true false try var void
    volatile while yield`),
  csharp: words(`
    abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do
    double else enum event explicit extern false finally fixed float for foreach get global goto if implicit in init int
    interface internal is lock long nameof namespace new null object operator out override params partial private
    protected public readonly record ref required return sbyte sealed set short sizeof stackalloc static string struct
    switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile when where while
    with yield`),
  php: words(`
    abstract and array as bool break callable case catch class clone const continue declare default do echo else elseif
    empty enddeclare endfor endforeach endif endswitch endwhile enum extends false final finally float fn for foreach
    function global goto if implements include include_once instanceof insteadof int interface isset iterable list match
    mixed namespace never new null object or parent print private protected public readonly require require_once return
    self static string switch throw trait true try unset use var void while xor yield`),
  bash: words(`
    if then else elif fi for while until do done case esac in function select return exit local export readonly declare
    unset shift set source trap`),
};

const rules = (comment, string, punctuation, outside = '') =>
  new RegExp(`${outside}(?<com>${comment})|(?<str>${string})|(?<num>\\b\\d[\\w.]*)|(?<word>[A-Za-z_$][\\w$]*)|(?<gap>[^\\S\\n]+)|(?:${punctuation})|(?<end>\\n)`, 'g'); // prettier-ignore
const SLASH = '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)';
const DOUBLE = '"(?:\\\\.|[^"\\\\\\n])*"?';
const SINGLE = "'(?:\\\\.|[^'\\\\\\n])*'?";
const BACKTICK = '`(?:\\\\[\\s\\S]|[^`\\\\])*`?';
const TRIPLE = '"""[\\s\\S]*?(?:"""|$)|\'\'\'[\\s\\S]*?(?:\'\'\'|$)';
const SLASH_RULES = rules(SLASH, `${DOUBLE}|${SINGLE}|${BACKTICK}`, '[^\\w\\s"\'`/$]+|\\/|\\$');
// @"C:\" ends at the second quote, and "" in it is one quote.
const CSHARP_RULES = rules(
  `${SLASH}|(?<=^|\\n)[ \\t]*#[^\\n]*`,
  `\\$*"""[\\s\\S]*?(?:"""|$)|(?:@\\$?|\\$@)"(?:[^"]|"")*"?|\\$?${DOUBLE}|'(?:\\\\[^\\n]+?|[^'\\\\\\n])'|'`,
  '[^\\w\\s"\'/$@]+|\\/|\\$|@',
);
const GO_RULES = rules(SLASH, `${DOUBLE}|${SINGLE}|\`[^\`]*\`?`, '[^\\w\\s"\'`/$]+|\\/|\\$');
// Rust lifetimes ('a) would open a string that never closes.
const RUST_RULES = rules(SLASH, `${DOUBLE}|'(?:\\\\[^\\n]+?|[^'\\\\\\n])'|'`, '[^\\w\\s"\'/$]+|\\/|\\$');
const HASH_RULES = rules('#[^\\n]*', `${TRIPLE}|"(?:\\\\[\\s\\S]|[^"\\\\\\n])*"?|${SINGLE}`, '[^\\w\\s"\'#$]+|\\$');
// # starts a comment in PHP, and #[ an attribute. A text that starts with <<<END goes on to a line with END. What stands
// outside of <?php ... ?> is no code, and an apostrophe there no string.
const PHP_RULES = rules(
  `(?:\\/\\/|#(?!\\[))(?:(?!\\?>)[^\\n])*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)`,
  `<<<[ \\t]*(?<quote>["']?)(?<label>\\w+)\\k<quote>\\n(?:[\\s\\S]*?\\n)?[ \\t]*\\k<label>\\b|"(?:\\\\[\\s\\S]|[^"\\\\])*"?|'(?:\\\\[\\s\\S]|[^'\\\\])*'?`,
  '\\?(?!>)|[^\\w\\s"\'/$#<?]+|\\/|\\$|#|<',
  '(?<out>(?:(?<![\\s\\S])|\\?>)[\\s\\S]*?(?:<\\?(?:php\\b|=)|(?![\\s\\S])))|',
);
// Around the script of a component: only what stands after = in quotes is a text there, and // is part of an address.
const MARKUP_RULES = rules('<!--[\\s\\S]*?(?:-->|$)', '(?<==)"[^"]*"?|(?<==)\'[^\']*\'?', '[^\\w\\s$"\'<]+|["\'<$]');
const STYLE_RULES = rules('\\/\\*[\\s\\S]*?(?:\\*\\/|$)', `${DOUBLE}|${SINGLE}`, '[^\\w\\s$"\'/<]+|["\'/<$]');
const RULES = {
  python: HASH_RULES,
  bash: HASH_RULES,
  '': HASH_RULES,
  rust: RUST_RULES,
  csharp: CSHARP_RULES,
  php: PHP_RULES,
  go: GO_RULES,
};
const PROSE = /\.(md|markdown|txt|rst|adoc)$|LICENSE/;

export function tokenize(f) {
  f.tokens ||= !f.lang && PROSE.test(f.name) ? plainLines(f.src) : codeLines(f);
  return f.tokens;
}

function plainLines(src) {
  return src.split('\n').map((l) => (l.trim() ? [[0, expandTabs(l), T.text]] : []));
}

const INSIDE = /<(script|style)\b(?:"[^"]*"|'[^']*'|[^>"'])*>([\s\S]*?)<\/\1\s*>|<!--[\s\S]*?-->/dgi;
/** Which rules hold from which letter on: [from, rules][]; a component is written in three languages. */
function zonesOf(f) {
  if (f.lang !== 'vue' && f.lang !== 'svelte') return [[0, RULES[f.lang] || SLASH_RULES]];
  const parts = [[0, MARKUP_RULES]];
  for (const { 1: kind, indices } of f.src.matchAll(INSIDE)) {
    if (!kind) continue;
    const [from, to] = indices[2];
    parts.push([from, kind.toLowerCase() === 'style' ? STYLE_RULES : SLASH_RULES], [to, MARKUP_RULES]);
  }
  return parts;
}
/** In markup only names of tags are words of the language, and what follows {# in Svelte. */
const BEFORE_TAG = /(?:<\/?|\{[#:/@])$/;

function codeLines(f) {
  const known = KEYWORDS[f.lang];
  const zones = zonesOf(f);
  let [[, re]] = zones;
  const defs = new Set(f.syms.map((s) => `${s.line}:${s.col}`));
  const lines = [[]];
  let bol = 0; // offset of the start of the current line
  let col = 0; // visual column
  let next = 0; // next reference
  const push = (text, cls) => {
    if (text) lines[lines.length - 1].push([col, text, cls]);
    col += widthOf(text, col);
  };
  const newline = (at) => {
    lines.push([]);
    bol = at;
    col = 0;
  };
  /** What stands inside a string may lead somewhere: `${total(order)} left` */
  function* holes(from, to) {
    for (let done = from; f.refAt[next] < to; next++) {
      if (f.refAt[next] < done) continue;
      done = Math.min(to, f.refAt[next] + f.refLen[next]);
      yield [f.refAt[next], done];
    }
  }
  re.lastIndex = 0;
  const read = (at) => {
    while (zones.length > 1 && zones[1][0] <= at) zones.shift();
    [[, re]] = zones;
    re.lastIndex = at;
    return re.exec(f.src);
  };
  const isKey = (word, at) => {
    if (re === MARKUP_RULES) return BEFORE_TAG.test(f.src.slice(Math.max(0, at - 3), at));
    return re !== STYLE_RULES && Boolean(known?.has(word));
  };
  for (let m = read(0); m; m = read(re.lastIndex)) {
    const at = m.index;
    const text = m[0];
    while (next < f.refAt.length && f.refAt[next] < at) next++;
    const linked = f.refAt[next] === at;
    const { out, com, str, num, word, gap, end: isEnd } = m.groups;
    if (isEnd) newline(at + 1);
    else if (gap) col += widthOf(text, col);
    else if (out || com || str) {
      let start = at;
      for (const [i, part] of text.split('\n').entries()) {
        if (i) newline(start);
        const lead = /^[\t ]*/.exec(part)[0];
        col += widthOf(lead, col);
        const end = start + part.length;
        let done = start + lead.length;
        const write = (to, cls) => {
          push(expandTabs(f.src.slice(done, to), col), cls);
          done = to;
        };
        if (str && !linked) {
          for (const [from, to] of holes(start, end)) {
            write(from, T.str);
            write(to, T.link);
          }
        }
        write(end, out ? T.text : com ? T.com : linked ? T.link : T.str);
        start = end + 1;
      }
    } else if (word) {
      push(text, linked ? T.link : defs.has(`${lines.length - 1}:${at - bol}`) ? T.def : isKey(text, at) ? T.key : T.text);
    } else push(text, num ? T.num : T.text);
  }
  return lines;
}

/** Per line [indent, end], for the picture of a file seen from afar. */
export function silhouette(f) {
  if (!f.sil) {
    const lines = f.src.split('\n');
    f.sil = new Uint8Array(lines.length * 2);
    lines.forEach((l, i) => {
      f.sil[i * 2] = Math.min(255, widthOf(/^\s*/.exec(l)[0]));
      f.sil[i * 2 + 1] = Math.min(255, widthOf(l.trimEnd()));
    });
  }
  return f.sil;
}

function lineStarts(f) {
  if (!f.starts) {
    f.starts = [0];
    for (let i = f.src.indexOf('\n'); i >= 0; i = f.src.indexOf('\n', i + 1)) f.starts.push(i + 1);
  }
  return f.starts;
}

/** One line of a file, as written. */
export function lineText(f, line) {
  const starts = lineStarts(f);
  return f.src.slice(starts[line], starts[line + 1] ?? f.src.length).trimEnd();
}

/** The reference under a visual column: { to, line, v0, v1 }, or null. */
export function refAtPoint(f, line, column) {
  const starts = lineStarts(f);
  const bol = starts[line];
  const eol = line + 1 < starts.length ? starts[line + 1] - 1 : f.src.length;
  let col = 0;
  let at = bol;
  for (; at < eol; at++) {
    const w = charWidth(f.src.charCodeAt(at), col);
    if (col + w > column) break;
    col += w;
  }
  if (at >= eol || !f.refAt.length) return null;
  let lo = 0;
  let hi = f.refAt.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (f.refAt[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  const start = f.refAt[lo];
  const end = start + f.refLen[lo];
  if (start > at || end <= at) return null;
  const v0 = widthOf(f.src.slice(bol, start));
  return { to: f.refTo[lo], line, v0, v1: v0 + widthOf(f.src.slice(start, end), v0) };
}
