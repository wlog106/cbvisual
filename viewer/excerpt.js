// Pieces of source text shown in the panel: a symbol's signature and the comment above it.
const COMMENT = /^(\/\/|\/\*|\*|--|#(?!\s*(include|define|if|ifdef|ifndef|endif|elif|else|pragma|undef|\[)))/;
const NOT_PROSE = /^(\/\/go:|\/\/\s*nolint|#\[|(\/\/|#)\s*[-=*#]{4})/;
const MARKS = /^(\/\*+!?|\/\/[/!]?|\*(?!\/)|#+|--)\s?|\*+\/$/g;
const MAX_LINES = 14;

export function signature(s) {
  const lines = s.file.src.split('\n');
  if (!/^(func|method|macro|proto)$/.test(s.kind)) {
    const end = Math.min(s.l1 + 1, s.l0 + MAX_LINES);
    return dedent(lines.slice(s.l0, end)) + (s.l1 + 1 > end ? '\n…' : '');
  }
  const out = [];
  for (let i = s.l0; i <= Math.min(s.l1, s.l0 + MAX_LINES); i++) {
    out.push(lines[i]);
    if (i >= s.line && /[{:;]\s*(\/\/.*|#.*)?$/.test(lines[i])) break;
  }
  return dedent(out).replace(/\s*\{\s*$/, '');
}

function dedent(lines) {
  const pads = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length);
  const pad = pads.length ? Math.min(...pads) : 0;
  return lines.map((l) => l.slice(pad).replace(/\t/g, '  ')).join('\n');
}

export function docOf(s) {
  const lines = s.file.src.split('\n');
  if (s.file.lang === 'python') return docstring(lines.slice(s.line, s.line + 20).join('\n'));
  const out = [];
  for (let i = s.l0 - 1; i >= 0 && out.length < MAX_LINES; i--) {
    const l = lines[i].trim();
    if (!COMMENT.test(l) && !l.endsWith('*/')) break;
    if (!NOT_PROSE.test(l)) out.unshift(l.replace(MARKS, '').replace(/^[@\\]brief\s+/, ''));
  }
  return shorten(out.join(' '));
}

function docstring(text) {
  const m = /^[^\n]*(?:\n(?!\s*(?:[ru]?"""|'''))[^\n]*)*?:\s*\n\s*[ru]?("""|''')([\s\S]*?)(?:\1|$)/.exec(text);
  return m ? shorten(m[2].trim().split(/\n\s*\n/)[0]) : '';
}

function shorten(s, max = 400) {
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
