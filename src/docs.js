// One-line summaries for files and folders, taken from what the authors wrote.
const LEGAL = /copyright|licen[sc]e|spdx|all rights reserved|redistribution/i;
const DIRECTIVE =
  /code generated|do not edit|go:build|^\s*\+build|eslint|prettier|coding[:=]|-\*-|vim:|@ts-|shellcheck|^!|pragma/i;
const PLEA = /coffee|sponsor|donat|patreon|star this|star us|follow us|join (us|our)|badge/i;
const HTML_FILE = /^(?:\s*<!--[\s\S]*?-->)?/;
const MAX = 220;

export function summarise(f) {
  const src = f.src.slice(0, 6000);
  if (/\.(md|markdown)$/i.test(f.path)) return markdown(src);
  if (f.lang === 'python') {
    const m = /^(?:#[^\n]*\n|\s)*[ru]?("""|''')([\s\S]*?)\1/.exec(src);
    return m ? sentence(m[2].trim().split(/\n\s*\n/)[0]) : '';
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
    const text = comment(m[0]);
    if (text) return text;
    rest = rest.slice(m[0].length);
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
  if (lines.some((l) => DIRECTIVE.test(l))) return '';
  for (const p of lines.join('\n').split(/\n\s*\n/)) {
    const text = p.replace(/^[-=*#~_\s]+|[-=*#~_\s]+$/g, '');
    if (/\p{L}{3}/u.test(text)) return sentence(text);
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
  const m = /^(.{12,}?[.!?。！？])(\s|$)/.exec(flat);
  const first = m ? m[1] : flat;
  return first.length > MAX ? `${first.slice(0, MAX - 1).trimEnd()}…` : first;
}
