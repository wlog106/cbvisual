// What is code in a C# file, and what is text or a comment. The grammar knows that as well, but these are the questions
// that come before it: where a line with `#if` counts, and where something has to be written in another way.

const CHARACTER = /'(?:\\[^\n]?[^'\n]*|[^'\\\n])'/y;
const QUOTES = /[$@]*"+/y;
const SIGNS = /[$@]*/y;
const RUN = /"+/y;
const BRACES = /\{+/y;
const at = (re, src, i) => {
  re.lastIndex = i;
  return re.exec(src)?.[0] || '';
};

/**
 * Goes over a file from a place on that is code. It calls `told.comment(from, to)`, `told.text(from, to)` for what is
 * neither code nor the marks around it, `told.twice(from, to)` for "" and {{ and }} in a text, with the text it is in, and
 * `told.directive(at)` for a line that begins with #. Where that gives true, it stops and returns the place.
 */
export function lex(src, from, told) {
  const open = []; // the texts around, each with a hole that is being read
  let isStart = true; // nothing but blanks so far in this line
  let i = from;
  while (i < src.length) {
    const c = src[i];
    const hole = open.at(-1);
    if (c === '\n') {
      isStart = true;
      i++;
    } else if (c === ' ' || c === '\t' || c === '\r') i++;
    else if (c === '#' && isStart && !hole) {
      if (told.directive?.(i)) return i;
      const end = endOfLine(src, i);
      told.comment?.(i, end);
      i = end;
    } else {
      isStart = false;
      const next = src[i + 1];
      if (c === '/' && (next === '/' || next === '*')) {
        const close = next === '/' ? endOfLine(src, i) : src.indexOf('*/', i + 2) + 2;
        const end = close < 2 ? src.length : close;
        told.comment?.(i, end);
        i = end;
      } else if (c === "'") i += at(CHARACTER, src, i).length || 1;
      else if (c === '"' || c === '$' || c === '@') {
        const start = at(QUOTES, src, i);
        if (start) i = text(src, i, start, open, told);
        else i += at(SIGNS, src, i).length; // all of them: a file may be full of these
      } else if (hole && (c === '{' || c === '(' || c === '[')) {
        hole.inside.push(c);
        i++;
      } else if (hole && c === ':' && !hole.inside.length) {
        if (next === ':') i += 2;
        else {
          const end = formatEnd(src, i + 1, hole);
          if (end > i + 1) told.text?.(i + 1, end);
          i = end;
        }
      } else if (hole && (c === ')' || c === ']')) {
        if (hole.inside.at(-1) !== '{') hole.inside.pop();
        i++;
      } else if (hole && c === '}' && hole.inside.includes('{')) {
        hole.inside.length = hole.inside.lastIndexOf('{');
        i++;
      } else if (hole && c === '}') {
        open.pop();
        i = rest(src, i + hole.marks, hole, open, told);
      } else i++;
    }
  }
  return i;
}
/** $"{at:h\"h \"m}": where what follows the : ends. It is text, whatever it looks like. */
function formatEnd(src, from, { isWhole, quotes }) {
  let i = from;
  while (i < src.length && src[i] !== '}') {
    if (src[i] === '\n' && !isWhole && !quotes) return i;
    if (src[i] === '"' && !quotes) {
      if (!isWhole || src[i + 1] !== '"') return i; // it was never closed
      i++;
    } else if (src[i] === '\\' && !isWhole && !quotes) i++;
    i++;
  }
  return Math.min(i, src.length);
}
const endOfLine = (src, i) => {
  const end = src.indexOf('\n', i);
  return end < 0 ? src.length : end;
};

/** Reads a text from its first quote on, up to its end or its first hole. Returns the place after that. */
function text(src, from, start, open, told) {
  const mark = start.replace(/"+/, '');
  const quotes = start.length - mark.length;
  const isWhole = mark.includes('@'); // @"C:\": nothing in it is written with \
  const isRaw = quotes > 2 && !isWhole;
  const isOpen = mark.includes('$');
  if (quotes === 2 && !isWhole) return from + start.length;
  const kind = { isWhole, quotes: isRaw ? quotes : 0, marks: isOpen ? (isRaw ? mark.length : 1) : 0 };
  return rest(src, from + mark.length + (isRaw ? quotes : 1), kind, open, told);
}
/** The same for what follows a hole. */
function rest(src, from, kind, open, told) {
  const last = from;
  let i = from;
  const end = (to) => {
    if (to > last) told.text?.(last, to);
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      const many = at(RUN, src, i).length;
      if (kind.quotes) {
        if (many >= kind.quotes) return (end(i + many - kind.quotes), i + many);
        i += many;
      } else if (kind.isWhole && many > 1) {
        told.twice?.(i, i + 2, kind);
        i += 2;
      } else return (end(i), i + 1);
    } else if (c === '{' && kind.marks) {
      const many = at(BRACES, src, i).length;
      const isHole = kind.quotes ? many >= kind.marks : many % 2 > 0;
      if (!kind.quotes) for (let k = 0; k + 1 < many; k += 2) told.twice?.(i + k, i + k + 2, kind);
      i += many;
      if (!isHole) continue;
      end(i - kind.marks);
      open.push({ ...kind, inside: [] });
      return i;
    } else if (c === '}' && src[i + 1] === '}' && kind.marks && !kind.quotes) {
      told.twice?.(i, i + 2, kind);
      i += 2;
    } else if (c === '\\' && !kind.isWhole && !kind.quotes) i += 2;
    else if (c === '\n' && !kind.isWhole && !kind.quotes)
      return (end(i), i); // it was never closed
    else i++;
  }
  end(src.length);
  return src.length;
}

const INSIDE = '\u0001';
/** The code alone, with everything where it was: comments are blanks, and what texts say is one mark after another. */
export function codeOf(src, told = {}) {
  const out = [];
  let last = 0;
  const cover = (from, to, mark) => {
    out.push(src.slice(last, from), src.slice(from, to).replace(/[^\n]/g, mark));
    last = to;
  };
  lex(src, 0, { ...told, comment: (from, to) => cover(from, to, ' '), text: (from, to) => cover(from, to, INSIDE) });
  return out.join('') + src.slice(last);
}
