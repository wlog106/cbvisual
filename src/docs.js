// One-line summaries for files and folders, taken from what the authors wrote.
import { untagged } from '../viewer/excerpt.js';

// A licence, not a program that is about licences.
const LEGAL =
  /copyright\s*(\(c\)|©|\d{4}|holder|notice)|\(c\)\s*(copyright|\d{4})|©|spdx-|all rights reserved|redistribution|permission is hereby granted|\blicensed (under|to|by)|\bunder (the|an?) [^\n]{0,40}licen[sc]e|\b(see|read) [^\n]{0,30}licen[sc]e|\b(mit|bsd|apache|isc|mozilla|gnu)\b[^\n]{0,30}licen[sc]e/i;
const DIRECTIVE =
  /code generated|^\W*(this (file|code) (is|was|has been) )?auto(matically |-)?generated|do not edit|go:build|^\s*\+build|eslint|prettier|\bcoding[:=]|-\*-|vim:|@ts-|shellcheck|^!|\bpragma\b|language-server|<reference |USER CODE (BEGIN|END)/i;
const EMPTY_WORDS =
  /^(private |public |standard |system |local )?(includes?|imports?|defines?|header( files?)?|globals?|constants|macros|types|variables|dependenc(y|ies)|compiler specifics?|(tuning|compile[- ]time) parameters?|configuration|utilit(y|ies)|helpers?|prototypes?|declarations?|definitions?|implementations?|interfaces?|typedefs?|debug(ging)?)\W*$/i;
const CODE_LINE = /[;{}]\s*$|^(use|import|from|#\s*include|const|let|var|return)\b.*[;:({]/;
const DECLARATION =
  /^(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|const|let|var|enum|struct|union|static|public|pub|fn|impl|trait|template|typedef|inline|void|int|bool|char)\b/;
// Ends of words that end no sentence: e.g. and U.S.
const SHORT_FORM = /(^|[\s(])(e\.g|i\.e|cf|vs|approx|incl|resp|dr|mr|mrs|ms|st|[A-Z](\.[A-Z])*)\.$/i;
const PLEA = /coffee|sponsor|donat|patreon|star this|star us|follow us|join (us|our)|badge|\bappreciate\b/i;
const REPORT =
  /^(please )?(send|e?-?mail|report|direct|address|submit)\b[^.]{0,30}\b(bugs?|comments|questions|patches)\b[^.]{0,30}\bto\b/i;
const ABOUT_ITSELF =
  /^this (document|read ?me|page|guide|file) (is|was|serves|describes|explains|contains|reflects|covers|lists|provides|shows)\b/i;
const NO_SUMMARY = /^\W*status\b|no longer|unmaintained|deprecated|looking for|hiring|^["“]/i; // what else is quoted at the top
const TAG =
  /<\/?(p|a|b|i|u|em|code|pre|tt|strong|ul|ol|li|dl|dt|dd|br|hr|h\d|div|span|table|tr|td|th|blockquote|sup|sub|img)\b[^<>]*>/gi;
const ENTITY = { nbsp: ' ', lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
/** A comment without what only its reader for web pages understands: {@link Foo}, <p>, &nbsp; */
const plain = (s) =>
  s
    .replace(
      /\{@\w+\s+([^{}]*)\}/g,
      (_, what) => /^[\w.#]+(?:\([^)]*\))?\s+(\S.*)$/s.exec(what)?.[1] ?? what.replace(/^#/, '').replace('#', '.'),
    )
    .replace(TAG, '')
    .replace(/&(\w+);/g, (all, name) => ENTITY[name] ?? all);
const HTML_FILE = /^(?:\s*<!--[\s\S]*?-->)?/;
const MAX = 220;

const stemOf = (f) => f.path.split('/').pop().replace(/\..*$/, '');
const sameWord = (a, b) => a.replace(/_/g, '').toLowerCase() === b.replace(/_/g, '').toLowerCase();

export function summarise(f) {
  const src = f.src.slice(0, 6000);
  if (/\.(md|markdown)$/i.test(f.path)) return markdown(src);
  if (f.lang === 'python') {
    const m = /^(?:#[^\n]*\n|\s)*[ru]?("""|''')([\s\S]*?)\1/.exec(src);
    return m ? firstOf(m[2]) : '';
  }
  if (f.lang === 'java') {
    // The package comes first; what the file is about stands above its class.
    const m =
      /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|final|abstract|sealed|strictfp)\s+)*(?:class|interface|enum|record|@interface)\b/.exec(
        src,
      );
    return m ? comment(`/**${m[1]}*/`) : '';
  }
  if (f.lang === 'php') {
    // Licence, namespace and imports come first; what the file is about stands above its class.
    const all = f.src.slice(0, 20000);
    for (const m of all.matchAll(/\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*/g))
      if (
        /^(?:(?:final|abstract|readonly)\s+)*(?:class|interface|trait|enum)\s/i.test(afterAttributes(all, m.index + m[0].length))
      )
        return comment(m[0].trimEnd());
    return '';
  }
  if (f.lang === 'csharp') return ofType(src, stemOf(f));
  if (f.lang === 'go') {
    const m = /((?:^\/\/[^\n]*\n)+|\/\*[\s\S]*?\*\/\n)package /m.exec(src);
    return m ? comment(m[1]) : '';
  }
  const block = f.lang && f.lang !== 'bash' ? /^(?:\/\/[^\n]*\n)+|^\/\*[\s\S]*?\*\// : /^(?:#[^\n]*\n?)+/;
  let rest = src.replace(/^#![^\n]*\n/, '');
  if (f.lang === 'vue' || f.lang === 'svelte')
    rest = rest.replace(/^\s*<!--([\s\S]*?)-->/, '/*$1*/').replace(/^\s*<script[^>]*>/, '');
  // The first comment is often the licence, so look at a few.
  for (let i = 0; i < 3; i++) {
    rest = rest.trimStart();
    const m = block.exec(rest);
    if (!m) return '';
    const after = rest.slice(m[0].length);
    // Right above a declaration, in a file with more to it, a comment is about that declaration only,
    // unless the file has its name. In Rust, /// always is about what comes next, and //! about the file.
    const isNext =
      f.lang === 'rust'
        ? /^(\/\/\/[^/]|\/\*\*[^*])/.test(m[0])
        : f.src.length > 1500 && DECLARATION.test(after.replace(/^\n/, ''));
    const isNamesake = (after.slice(0, 300).split(/[({=]/)[0].match(/\w+/g) || []).some((w) => sameWord(w, stemOf(f)));
    const text = isNext && !isNamesake ? '' : comment(m[0], f.lang === 'rust');
    if (text) return text;
    rest = after;
  }
  return '';
}

/** What comes after #[Route('/a')] #[Quiet], which may go over several lines. */
function afterAttributes(src, from) {
  let at = from;
  while (src.startsWith('#[', at)) {
    let open = 0;
    for (; at < src.length; at++) {
      if (src[at] === '[') open++;
      else if (src[at] === ']' && --open === 0) break;
    }
    at++;
    while (/\s/.test(src[at] || '')) at++;
  }
  return src.slice(at, at + 200);
}

/** In C# a comment is about the type below it. Of several, the one that the file is named after counts. */
function ofType(src, stem) {
  let about = [];
  let first = null;
  let open = 0; // brackets of an attribute that goes over several lines
  const count = (text) => (text.match(/\[/g)?.length || 0) - (text.match(/\]/g)?.length || 0);
  for (const line of src.split('\n')) {
    const text = line.trim();
    if (open > 0 || /^\[/.test(text)) {
      open = Math.max(0, open + count(text));
      if (open > 0 || /\]$/.test(text)) continue;
    }
    if (text.startsWith('///')) about.push(text.replace(/^\/\/\/ ?/, ''));
    else if (text && !/^(\/\/|#|\[)/.test(text)) {
      const [, indent, name] =
        /^(\s*)(?:[a-z]+\s+)*?(?:class|interface|enum|struct|record|delegate)\s+(?:(?:class|struct)\s+)?(\w+)/.exec(line) || [];
      const found = { indent, name, about };
      if (name && sameWord(name, stem)) return ofComment(found);
      if (name && (!first || indent.length < first.indent.length)) first = found;
      about = [];
    }
  }
  return first ? ofComment(first) : '';
}
function ofComment({ about }) {
  const text = about.join('\n');
  return /<summary>/.test(text) ? comment(untagged(text)) : '';
}

const MARK = /\$([A-Z]\w+:[^$\n]*|Id|Header|Rev|Revision|Date|Author|Source|RCSfile|Log|URL|\w+BSD)\$/g;
/** Without what CVS and Subversion write, $OpenBSD$ or $Id: a.c 12 $, and the few words before it: "Last modified: $Date$" */
function withoutMarks(text) {
  return text.replace(/^.*\$[A-Z].*$/gm, (line) => {
    const rest = line.replace(MARK, '');
    return rest === line || (rest.match(/\p{L}{2,}/gu) || []).length > 4 ? rest : rest.replace(/[\p{L}\d:,.]+/gu, '');
  });
}

/** The first paragraph of a docstring that is not about rights. */
function firstOf(all) {
  // In many a docstring the first thing is a title with a line under it, often only the name of the module.
  const text = withoutMarks(all)
    .replace(/^[^\n]+\n([=~^*#-])\1{2,}[ \t]*$/gm, '')
    .replace(/^([=~^*#-])\1{2,}[ \t]*$/gm, '');
  const title = /^[^\n]+(?=\n([=~^*#-])\1{2,}[ \t]*$)/m.exec(all)?.[0] || '';
  const p = (text.trim() || title)
    .trim()
    .split(/\n\s*\n/)
    .slice(0, 2)
    .find((t) => !LEGAL.test(t));
  return p ? sentence(p) : '';
}

/** The first paragraph of a comment, unless the comment is a licence. `isLinked`: [this] is a link in it, as in Rust. */
function comment(raw, isLinked = false) {
  if (LEGAL.test(raw)) return '';
  const lines = withoutMarks(raw)
    .replace(/^\/\*+!?|\*+\/\s*$/g, '')
    .split('\n')
    .map((l) => l.replace(/^\s*(\/\/[/!]?|\*(?!\/)|#+)\s?/, '').trim())
    .map((l) => l.replace(/^[@\\]brief\s+/, '').replace(/^[\s|_\\/]*[|_\\/]{2,}[\s|_\\/]*/, '')) // big letters made of lines
    .map((l) => (isLinked ? l.replace(/\[(`?[a-z][^\]]*)\](?:\([^)]*\)|\[[^\]]*\])?/gi, '$1').replace(/`/g, '') : l))
    .filter((l) => !/^[@\\]\w+/.test(l)); // @file, @author, @date
  if (lines.some((l) => DIRECTIVE.test(l)) || lines.filter((l) => CODE_LINE.test(l)).length * 2 > lines.length) return '';
  for (const p of lines.join('\n').split(/\n\s*\n/)) {
    const text = plain(p).replace(/^[-=*#~_\\\s]+|[-=*#~_\\\s]+$/g, '');
    if (REPORT.test(text)) continue;
    if (/\p{L}{3}/u.test(text) && !EMPTY_WORDS.test(text) && !CODE_LINE.test(text)) return sentence(text);
  }
  return '';
}

const ALPHABETS = [/\p{Script=Latin}/u, /\p{Script=Han}/u, /\p{Script=Cyrillic}/u, /\p{Script=Arabic}/u, /\p{Script=Hangul}/u];
/** The first paragraph that reads like a description. */
function markdown(src) {
  const text = src
    .replace(HTML_FILE, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<h([1-6])\b[\s\S]*?<\/h\1>/gi, '\n\n')
    .replace(/<\/p>/gi, '$&\n\n')
    .replace(/```[\s\S]*?(```|$)/g, '')
    .replace(/^::: *(warning|danger|caution|attention)[\s\S]*?(^:::[ \t]*$|$(?![\s\S]))/gim, '\n')
    .replace(/^:::.*$/gm, '\n') // ::: tip
    .replace(/^ {0,3}>[^\w\n]*(note|warning|caution|important|tip|attention|deprecated)\b.*(\n {0,3}>.*)*/gim, '') // > [!NOTE]
    .replace(/^ {0,3}>[ \t]*$/gm, '') // between two paragraphs of a quotation
    .replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm, ''); // [logo]: https://x
  for (const p of text.split(/\n\s*\n/)) {
    // Many a README begins with what the project is, as a quotation.
    const isQuoted = /^\s*>/.test(p);
    const words = plain(isQuoted ? p.replace(/^[ \t]*>[ \t]?/gm, '') : p)
      .replace(/^#{1,6}[^\n]*\n?/gm, '')
      .replace(/^[^\n]+\n(={3,}|-{3,})[ \t]*(\n|$)/gm, '') // a title with a line under it
      .replace(/!\[[^\]]*\](\([^)]*\)|\[[^\]]*\])/g, '')
      .replace(/\[([^\]]*)\](\([^)]*\)|\[[^\]]*\])/g, '$1')
      .replace(/\[([\p{L}\d `_.-]+)\]/gu, '$1') // [WSGI], with the address at the end of the file
      .replace(/<[^>]+>/g, '')
      .replace(/[*_`]/g, '')
      .trim();
    if (/^[\p{Script=Latin}\P{L}]+$/u.test(words) && !/(^|\s)(?!(and|by)\b)\p{Ll}{2,}/u.test(words)) continue; // names of authors
    if (ABOUT_ITSELF.test(words) || (isQuoted && NO_SUMMARY.test(words))) continue;
    if (/^([\p{L} ]+:\s*)?https?:\S+$/u.test(words)) continue; // an address says nothing by itself
    if (ALPHABETS.filter((a) => a.test(words)).length > 2) continue; // names of languages: Deutsch 中文 Русский
    if (
      words.length < 20 ||
      /^[|>$\-=[+\d]/.test(words) ||
      sentence(words).endsWith(':') ||
      PLEA.test(words) ||
      REPORT.test(words) ||
      LEGAL.test(words)
    )
      continue;
    return sentence(words);
  }
  return '';
}

function sentence(s) {
  const flat = s.replace(/\s+/g, ' ').trim();
  let first = flat;
  for (const m of flat.matchAll(/[.!?。！？](?=\s|$)/g)) {
    const head = flat.slice(0, m.index + 1);
    if (head.length < 13 || SHORT_FORM.test(head) || /\s\d+\.$/.test(head)) continue; // also not at `1.` of a list
    first = head;
    break;
  }
  return first.length > MAX ? `${first.slice(0, MAX - 1).trimEnd()}…` : first;
}
