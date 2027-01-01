// Pieces of source text shown in the panel: a symbol's signature and the comment above it.
import { isFunction } from './symbols.js';

const COMMENT =
  /^(\/\/|\/\*|\*|--|#(?!\s*(include|define|if|ifdef|ifndef|endif|elif|else|pragma|undef|region|endregion|nullable|\[)))/;
const NOT_PROSE = /^(\/\/go:|\/\/\s*nolint|#\[|(\/\/|#)\s*[-=*#]{4})/;
const MARKS = /^(\/\*+!?|\/\/[/!]?|\*(?!\/)|#+|--)\s?|\*+\/$/g;
const MAX_LINES = 14;
const MAX_TAGGED = 80; // lines of a comment in C#, whose first part is what is wanted
const MAX_WIDTH = 300; // a bundled file may hold a megabyte in one line

/** The line where a file imports a package, or the first that names it. */
export function importLine(src, name) {
  const plain = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const whole = new RegExp(`(^|[^\\w])${plain}([^\\w]|$)`);
  const isImport = new RegExp(`\\b(import|from|require|include|use|using|extern)\\b|["'<]${plain}`);
  const lines = src.split('\n');
  const at = lines.findIndex((l) => whole.test(l) && isImport.test(l) && !/^\s*(\/\/|#(?!\s*include)|\*)/.test(l));
  return Math.max(0, at < 0 ? lines.findIndex((l) => whole.test(l)) : at);
}
export function signature(s) {
  const lines = s.file.src.split('\n');
  // A class in C# is long, and what is in it is listed anyway: its first line says what it is.
  if (/^(csharp|php)$/.test(s.file.lang) && /^(class|struct|interface|record|trait|enum)$/.test(s.kind)) {
    const head = lines.slice(s.line, Math.min(s.l1, s.line + MAX_LINES) + 1).join('\n');
    return dedent(/^[^{;]*/.exec(head)[0].trimEnd().split('\n'));
  }
  if (!isFunction(s) && !/^(macro|proto|delegate)$/.test(s.kind)) {
    const all = lines.slice(s.l0, s.l1 + 1).filter((l) => !/^\s*\/\/\//.test(l));
    const own = s.file.lang === 'python' ? withoutDocstring(all) : all; // that is shown above it
    return dedent(own.slice(0, MAX_LINES)) + (own.length > MAX_LINES ? '\n…' : '');
  }
  const out = [];
  let first = s.l0;
  // [Fact], #[Test], @Override: what stands above a method is not what it is called with.
  while (first < s.line && /^\s*(#?\[|@\w)/.test(lines[first])) {
    let open = 0;
    do {
      const code = lines[first].replace(/"([^"\\]|\\.)*"|'([^'\\]|\\.)*'/g, '');
      open += (code.match(/[([{]/g) || []).length - (code.match(/[)\]}]/g) || []).length;
      first++;
    } while (open > 0 && first < s.line);
  }
  for (let i = Math.min(first, s.line); i <= Math.min(s.l1, first + MAX_LINES); i++) {
    out.push(lines[i]);
    if (i >= s.line && /[{:;]\s*(\/\/.*|#.*)?$/.test(lines[i])) break;
  }
  return dedent(out).replace(/\s*\{\s*$/, '');
}

function withoutDocstring(lines) {
  const from = lines.findIndex((l) => /:\s*(#.*)?$/.test(l)) + 1;
  const open = /^\s*[ru]?("""|''')/.exec(lines[from] || '');
  if (!from || !open) return lines;
  const rest = lines.slice(from).join('\n');
  const close = rest.indexOf(open[1], open[0].length);
  if (close < 0) return lines;
  const length = rest.slice(0, close).split('\n').length;
  while (from + length < lines.length && !lines[from + length].trim()) lines.splice(from + length, 1);
  return [...lines.slice(0, from), ...lines.slice(from + length)];
}

function dedent(lines) {
  const pads = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length);
  const pad = pads.length ? Math.min(...pads) : 0;
  return lines
    .map((l) => `${l.slice(pad, pad + MAX_WIDTH)}${l.length > pad + MAX_WIDTH ? '…' : ''}`.replace(/\t/g, '  '))
    .join('\n');
}

export function docOf(s) {
  const lines = s.file.src.split('\n');
  if (s.file.lang === 'python') return docstring(lines.slice(s.line, s.line + 20).join('\n'));
  const isPhp = s.file.lang === 'php';
  const isJava = s.file.lang === 'java';
  const isTagged = isPhp || isJava || s.file.lang === 'csharp';
  const out = [];
  for (let i = s.l0 - 1; i >= 0 && out.length < (isTagged ? MAX_TAGGED : MAX_LINES); i--) {
    const l = lines[i].trim();
    if (!COMMENT.test(l) && !l.endsWith('*/')) break;
    if (!NOT_PROSE.test(l)) out.unshift(l.replace(MARKS, '').replace(/^[@\\]brief\s+/, ''));
  }
  // @param and the like are for tools, and there may be many of them.
  if (isPhp)
    return shorten(
      flow(
        out
          .join('\n')
          .replace(/\{@inheritdoc\}|^\s*@inheritdoc\b/gi, '')
          .replace(/\{@(?:see|link)\s+(\S+?)(?:\s+([^}]*))?\}/g, (_, what, said) => said || what)
          .split(/^\s*@\w/m)[0]
          .split('\n'),
      ),
    );
  if (isJava)
    return shorten(
      flow(
        out
          .join('\n')
          .replace(/\{@(?:link|linkplain|code|literal|value)\s+([^{}]*)\}/g, '$1')
          .split(/^\s*@\w|<pre>/m)[0]
          .replace(/<\/?[a-z][^<>]*>/gi, '')
          .split('\n'),
      ),
    );
  return shorten(flow(isTagged ? untagged(out.join('\n')).split('\n') : out));
}

/** What a comment in C# says, without the tags that it says it in. */
export function untagged(text) {
  const [, summary = text] = /<summary>([\s\S]*?)(?:<\/summary>|$)/.exec(text) || [];
  return summary
    .replace(/<(see|seealso|paramref|typeparamref)\s+\w+="(?:\w:)?([^"]*)"\s*\/>/g, (_, tag, what) =>
      /^https?:/.test(what)
        ? what
        : what
            .replace(/[{(`].*/, '')
            .split('.')
            .at(-1),
    )
    .replace(/<\/?(para|list)\b[^<>]*>/g, '\n\n')
    .replace(/<\/?(item|code|br)\b[^<>]*>/g, '\n')
    .replace(/<\/?[a-z]+\b[^<>]*>/g, '')
    .replace(/&(lt|gt|amp|quot|apos);/g, (_, name) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[name]);
}

function docstring(text) {
  const m = /^[^\n]*(?:\n(?!\s*(?:[ru]?"""|'''))[^\n]*)*?:\s*\n\s*[ru]?("""|''')([\s\S]*?)(?:\1|$)/.exec(text);
  return m
    ? shorten(
        flow(
          m[2]
            .trim()
            .split(/\n\s*\n/)[0]
            .split('\n'),
        ),
      )
    : '';
}

/** Join wrapped lines, but keep the breaks that mean something: blank lines, lists, short lines. */
function flow(lines) {
  let out = '';
  const long = Math.max(...lines.map((l) => l.trim().length)) * 0.7;
  lines.forEach((line, i) => {
    const l = line.trim();
    const last = lines[i - 1]?.trim() ?? '';
    const starts = /^([-*•]|\d+[.)]|[@\\]\w)/.test(l) || (last.length < long && /^\p{Lu}/u.test(l));
    out += (!l || !last || starts ? '\n' : ' ') + l;
  });
  return out;
}

function shorten(s, max = 400) {
  s = s
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
