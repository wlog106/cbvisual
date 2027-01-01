// Reads the markup of Vue and Svelte components letter by letter: where a tag, an expression or a block ends.

const CLOSES = new Map(['{}', '()', '[]'].map(([a, b]) => [a, b]));
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
export const blank = (s) => s.replace(/[^\n\r]/g, ' ');

/** Where a regular expression that begins at `i` ends, or `i` if there is a division. */
function pastPattern(src, i) {
  let before = i - 1;
  while (before > -1 && /\s/.test(src[before])) before--;
  const isArrow = src[before] === '>' && src[before - 1] === '=';
  if (before > -1 && !isArrow && !'({[,=:?!&|;'.includes(src[before])) return i;
  if (/^\/(if|each|await|key|snippet)\s*\}/.test(src.slice(i, i + 20))) return i; // the end of a block of Svelte
  let inSet = false;
  for (let j = i + 1; j < src.length && src[j] !== '\n'; j++) {
    if (src[j] === '\\') j++;
    else if (src[j] === '[') inSet = true;
    else if (src[j] === ']') inSet = false;
    else if (src[j] === '/' && !inSet) return j + 1;
  }
  return i;
}

/** Where a string, a template, a comment or a regular expression that begins at `i` ends; `i` itself if none does. */
export function pastText(src, i) {
  const c = src[i];
  if (c === '/') {
    if (src[i + 1] !== '*' && src[i + 1] !== '/') return pastPattern(src, i);
    const [end, length] = src[i + 1] === '*' ? [src.indexOf('*/', i + 2), 2] : [src.indexOf('\n', i), 0];
    return end < 0 ? src.length : end + length;
  }
  if (c !== '"' && c !== "'" && c !== '`') return i;
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') j++;
    else if (src[j] === c) return j + 1;
    else if (c === '`' && src[j] === '$' && src[j + 1] === '{') j = closing(src, j + 1);
    else if (c !== '`' && src[j] === '\n') return i + 1; // no string, as in <p>don't</p>
  }
  return i + 1;
}

/** The bracket that closes the one at `from`, or `limit`. */
export function closing(src, from, limit = src.length) {
  const [opens, closes] = [src[from], CLOSES.get(src[from])];
  let open = 0;
  for (let i = from; i < limit; i++) {
    const c = src[i];
    if (c === opens) open++;
    else if (c === closes && --open === 0) return i;
    else if (c === '"' || c === "'" || c === '`' || c === '/') i = Math.max(i, pastText(src, i) - 1);
  }
  return limit;
}

/** The first place from `i` on, outside of brackets and text, where `is(i)` holds; else `to`. Types have brackets like <this>. */
export function outside(src, i, to, is, isType = false) {
  let angles = 0;
  for (; i < to; i++) {
    const c = src[i];
    if (!angles && is(i)) return i;
    if (isType && c === '<') angles++;
    else if (isType && c === '>' && src[i - 1] !== '=') angles--;
    else if (CLOSES.has(c)) i = closing(src, i, to);
    else i = Math.max(i, pastText(src, i) - 1);
  }
  return to;
}

/**
 * Where the tag ends in which `i` lies, behind its name.
 * @returns {number} -1 if it does not, as another one begins before; Infinity if nothing after it can be read
 */
function pastTag(src, i, isVue) {
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '>') return j + 1;
    if (c === '<') return -1;
    if (c === '{' && !isVue) j = closing(src, j);
    else if (c === '"' || c === "'") {
      for (j++; j < src.length && src[j] !== c; j++) if (src[j] === '{' && !isVue) j = closing(src, j); // title="a {b ? "c" : d}"
    }
  }
  return Infinity;
}

/**
 * All tags that begin something: { name, from, nameEnd, to: the end of the tag, end: that of the element }
 * @param {string} src markup without comments, scripts and styles
 */
export function tagsOf(src, isVue) {
  const tags = [];
  const open = new Map(); // name -> those that wait for their end
  const next = isVue ? /<(\/?)([A-Za-z][\w.:-]*)|\{\{/g : /<(\/?)([A-Za-z][\w.:-]*)|\{/g;
  for (let m = next.exec(src); m; m = next.exec(src)) {
    const [, isEnd, name] = m;
    if (!name) {
      const end = isVue ? src.indexOf('}}', m.index) + 1 : closing(src, m.index);
      if (end <= 0) break;
      next.lastIndex = end + 1;
    } else if (isEnd) {
      const end = src.indexOf('>', m.index);
      const tag = open.get(name)?.pop();
      if (tag) tag.end = end < 0 ? src.length : end + 1;
    } else {
      const nameEnd = next.lastIndex;
      const to = pastTag(src, nameEnd, isVue);
      if (to === Infinity) break;
      if (to < 0) continue;
      next.lastIndex = to;
      const isWhole = src[to - 2] === '/' || VOID.test(name);
      const tag = { name, from: m.index, nameEnd, to, end: isWhole ? to : src.length };
      tags.push(tag);
      if (isWhole) continue;
      if (!open.has(name)) open.set(name, []);
      open.get(name).push(tag);
    }
  }
  return tags;
}

/** Scripts and markup of a Svelte component. Scripts in <svelte:head> are the page's. */
function svelteParts(src) {
  const [scripts, no] = [[], []];
  let isHead = false;
  const next = /<!--[\s\S]*?(?:-->|$)|<(script|style|\/?svelte:head)(?![\w-])|\{/gi;
  for (let m = next.exec(src); m; m = next.exec(src)) {
    if (m[0] === '{') {
      next.lastIndex = closing(src, m.index) + 1;
      continue;
    }
    if (m[1] && /head$/i.test(m[1])) {
      isHead = m[1][0] !== '/';
      continue;
    }
    if (m[1]) {
      const to = pastTag(src, next.lastIndex, true);
      if (to < 0) continue;
      if (to === Infinity) break;
      if (src[to - 2] === '/') continue;
      const [end, past] = rawEnd(src, to, m[1]);
      if (/^script$/i.test(m[1]) && !isHead) scripts.push({ from: to, to: end, attrs: src.slice(next.lastIndex, to - 1) });
      next.lastIndex = past;
    }
    no.push([m.index, next.lastIndex]);
  }
  let markup = '';
  let at = 0;
  for (const [from, to] of no) {
    markup += src.slice(at, from) + blank(src.slice(from, to));
    at = to;
  }
  return { scripts, markup: markup + src.slice(at) };
}
/** Where the text of <script> or <style> ends, and where the tag after it does. */
function rawEnd(src, from, name) {
  const end = new RegExp(`</${name}\\s*>`, 'gi');
  end.lastIndex = from;
  const m = end.exec(src);
  return m ? [m.index, end.lastIndex] : [src.length, src.length];
}

/** Scripts and template of a Vue component. What other blocks say, such as <docs> and <i18n>, is no code. */
function vueParts(src) {
  const scripts = [];
  let markup = '';
  const next = /<!--[\s\S]*?(?:-->|$)|<([A-Za-z][\w-]*)/g;
  for (let m = next.exec(src); m; m = next.exec(src)) {
    if (!m[1]) continue;
    const to = pastTag(src, next.lastIndex, true);
    if (to < 0) continue;
    if (to === Infinity) break;
    const attrs = src.slice(next.lastIndex, to - 1);
    next.lastIndex = to;
    if (attrs.endsWith('/')) continue;
    if (m[1] === 'template' && !/\slang\s*=\s*["']?(?!html\b)\w/.test(attrs)) {
      const rest = src.slice(to).replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
      const end = templateEnd(rest);
      markup += blank(src.slice(markup.length, to)) + rest.slice(0, end);
      next.lastIndex = to + end;
    } else {
      const [end, past] = rawEnd(src, to, m[1]);
      if (m[1] === 'script') scripts.push({ from: to, to: end, attrs });
      next.lastIndex = past;
    }
  }
  return { scripts, markup: markup + blank(src.slice(markup.length)) };
}
/** Templates may hold templates. */
function templateEnd(rest) {
  let open = 1;
  const next = /<(\/?)template(?![\w-])/g;
  for (let m = next.exec(rest); m; m = next.exec(rest)) {
    if (m[1]) open--;
    else {
      const to = pastTag(rest, next.lastIndex, true);
      if (to > 0 && to !== Infinity && rest[to - 2] !== '/') open++;
    }
    if (!open) return m.index;
  }
  return rest.length;
}

/** @returns {{ scripts: { from, to, attrs }[], markup: string }} the markup is as long as the file */
export const partsOf = (src, isVue) => (isVue ? vueParts : svelteParts)(src);
