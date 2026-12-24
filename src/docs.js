// One-line summaries for files and folders, taken from what the authors wrote.
const LEGAL = /copyright|licen[sc]e|spdx|all rights reserved|redistribution/i;
const DIRECTIVE =
  /code generated|do not edit|go:build|^\s*\+build|eslint|prettier|\bcoding[:=]|-\*-|vim:|@ts-|shellcheck|^!|\bpragma\b|language-server|USER CODE (BEGIN|END)/i;
const EMPTY_WORDS =
  /^(private |public |standard |system |local )?(includes?|imports?|defines?|header( files?)?|globals?|constants|macros|types|variables|dependenc(y|ies)|compiler specifics?|(tuning|compile[- ]time) parameters?|configuration|utilit(y|ies)|helpers?|prototypes?|declarations?|definitions?|implementations?|interfaces?|typedefs?|debug(ging)?)\W*$/i;
const CODE_LINE = /[;{}]\s*$|^(use|import|from|#\s*include|const|let|var|return)\b.*[;:({]/;
const DECLARATION =
  /^(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|const|let|var|enum|struct|union|static|public|pub|fn|impl|trait|template|typedef|inline|void|int|bool|char)\b/;
// Ends of words that end no sentence: e.g. and U.S.
const SHORT_FORM = /(^|[\s(])(e\.g|i\.e|cf|vs|approx|incl|resp|dr|mr|mrs|ms|st|[A-Z](\.[A-Z])*)\.$/i;
const PLEA = /coffee|sponsor|donat|patreon|star this|star us|follow us|join (us|our)|badge/i;
const HTML_FILE = /^(?:\s*<!--[\s\S]*?-->)?/;
const MAX = 220;

export function summarise(f) {
  const src = f.src.slice(0, 6000);
  if (/\.(md|markdown)$/i.test(f.path)) return markdown(src);
  if (f.lang === 'python') {
    const m = /^(?:#[^\n]*\n|\s)*[ru]?("""|''')([\s\S]*?)\1/.exec(src);
    return m && !LEGAL.test(m[2]) ? sentence(m[2].trim().split(/\n\s*\n/)[0]) : '';
  }
  if (f.lang === 'java') {
    // The package comes first; what the file is about stands above its class.
    const m =
      /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|final|abstract|sealed|strictfp)\s+)*(?:class|interface|enum|record|@interface)\b/.exec(
        src,
      );
    return m ? comment(`/**${m[1]}*/`) : '';
  }
  if (f.lang === 'go') {
    const m = /((?:^\/\/[^\n]*\n)+|\/\*[\s\S]*?\*\/\n)package /m.exec(src);
    return m ? comment(m[1]) : '';
  }
  const block = f.lang && f.lang !== 'bash' ? /^(?:\/\/[^\n]*\n)+|^\/\*[\s\S]*?\*\// : /^(?:#[^\n]*\n?)+/;
  let rest = src.replace(/^#![^\n]*\n/, '');
  // The first comment is often the licence, so look at a few.
  for (let i = 0; i < 3; i++) {
    rest = rest.trimStart();
    const m = block.exec(rest);
    if (!m) return '';
    const after = rest.slice(m[0].length);
    // Right above a declaration, in a file with more to it, a comment is about that declaration only.
    const about = f.src.length > 1500 && DECLARATION.test(after.replace(/^\n/, ''));
    const text = about ? '' : comment(m[0]);
    if (text) return text;
    rest = after;
  }
  return '';
}

/** The first paragraph of a comment, unless the comment is a licence. */
function comment(raw) {
  if (LEGAL.test(raw)) return '';
  const lines = raw
    .replace(/^\/\*+!?|\*+\/\s*$/g, '')
    .split('\n')
    .map((l) => l.replace(/^\s*(\/\/[/!]?|\*(?!\/)|#+)\s?/, '').trim())
    .map((l) => l.replace(/^[@\\]brief\s+/, ''))
    .filter((l) => !/^[@\\]\w+/.test(l)); // @file, @author, @date
  if (lines.some((l) => DIRECTIVE.test(l)) || lines.filter((l) => CODE_LINE.test(l)).length * 2 > lines.length) return '';
  for (const p of lines.join('\n').split(/\n\s*\n/)) {
    const text = p.replace(/^[-=*#~_\s]+|[-=*#~_\s]+$/g, '');
    if (/\p{L}{3}/u.test(text) && !EMPTY_WORDS.test(text) && !CODE_LINE.test(text)) return sentence(text);
  }
  return '';
}

/** The first paragraph that reads like a description. */
function markdown(src) {
  const text = src
    .replace(HTML_FILE, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?(```|$)/g, '');
  for (const p of text.split(/\n\s*\n/)) {
    const plain = p
      .replace(/^#{1,6}[^\n]*\n?/gm, '')
      .replace(/^[^\n]+\n(={3,}|-{3,})[ \t]*(\n|$)/gm, '') // a title with a line under it
      .replace(/!\[[^\]]*\](\([^)]*\)|\[[^\]]*\])/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[*_`]/g, '')
      .trim();
    if (plain.length < 20 || /^[|>\-=[+\d]/.test(plain) || PLEA.test(plain) || LEGAL.test(plain)) continue;
    return sentence(plain);
  }
  return '';
}

function sentence(s) {
  const flat = s.replace(/\s+/g, ' ').trim();
  let first = flat;
  for (const m of flat.matchAll(/[.!?。！？](?=\s|$)/g)) {
    const head = flat.slice(0, m.index + 1);
    if (head.length < 13 || SHORT_FORM.test(head)) continue;
    first = head;
    break;
  }
  return first.length > MAX ? `${first.slice(0, MAX - 1).trimEnd()}…` : first;
}
