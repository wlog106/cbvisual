// Vue and Svelte: one file with a script, markup and styles. What the markup names is turned into code that
// follows the script, every letter at its own place, so that the walker for JavaScript finds it all:
//   <Card title={$t('hi')} on:click={open} />   becomes    ;Card;      (  t('hi'))         (open)
import { Unreadable, limits } from '../parse.js';

const SCRIPT = /<script\b(?:"[^"]*"|'[^']*'|[^<>"'])*>([\s\S]*?)<\/script\s*>/dgi;
const NO_CODE = /<!--[\s\S]*?(?:-->|$)|<style\b[\s\S]*?(?:<\/style\s*>|$)/gi;
export const isComponent = (f) => f.lang === 'vue' || f.lang === 'svelte';
const blank = (s) => s.replace(/[^\n\r]/g, ' ');

/** Where a string, a template or a comment that begins at `i` ends; `i` itself if none does. */
function pastText(src, i) {
  const c = src[i];
  if (c === '/' && src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2);
    return end < 0 ? src.length : end + 2;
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
/** The bracket that closes the one at `from`, or the end of the text. */
function closing(src, from) {
  let open = 0;
  for (let i = from; i < src.length; i++) {
    const to = pastText(src, i);
    if (to > i) i = to - 1;
    else if (src[i] === '{') open++;
    else if (src[i] === '}' && --open === 0) return i;
  }
  return src.length;
}

/** The text that is being made: blanks, and what is put in their place. */
class Sheet {
  constructor(src) {
    this.src = src;
    this.out = [...blank(src)];
    if (this.out.length !== src.length) this.out = blank(src).split('');
    this.end = Date.now() + limits.patience;
    this.own = []; // names that the markup itself gives, like the item of a loop: { name, from, to }
  }
  /** Text that was made to be awkward is not worth waiting for. */
  hurry() {
    if (Date.now() > this.end) throw new Unreadable('takes too long to parse');
  }
  keep(from, to) {
    this.hurry();
    for (let i = from; i < to; i++) this.out[i] = this.src[i];
  }
  /** Code from a to b, as a statement of its own if it can be one. There is a sign before it and one after it. */
  code(from, to) {
    let [a, b] = [from, to];
    while (a < b && /\s/.test(this.src[a])) a++;
    while (b > a && /\s/.test(this.src[b - 1])) b--;
    if (this.src.startsWith('...', a)) a += 3;
    if (a >= b) return;
    this.keep(a, b);
    const isStatement = /;|^(if|for|const|let|return|throw)\b/.test(this.src.slice(a, b));
    if (!isStatement && this.out[a - 1] === ' ' && this.out[b] === ' ') {
      this.out[a - 1] = '(';
      this.out[b] = ')';
    }
    for (const at of isStatement ? [a - 1, b] : [a - 2, b + 1]) if (this.out[at] === ' ') this.out[at] = ';';
  }
  name(from, to) {
    this.keep(from, to);
    for (const at of [from - 1, to]) if (this.out[at] === ' ') this.out[at] = ';';
  }
  /** { id, name: title }, index: what these call something, from one place on, up to where `block` ends. */
  gives(pattern, block = { from: 0, to: this.src.length }) {
    for (const [name] of pattern.replace(/[\w$]+\s*:(?=\s*[\w$[{])/g, '').matchAll(/[A-Za-z_$][\w$]*/g))
      this.own.push({ name, block });
  }
  /** The item of a loop is not the `item` of the script, so that name is made unreadable as long as the loop goes on. */
  text() {
    let text = this.out.join('');
    for (const { name, block } of this.own) {
      this.hurry();
      const from = Math.max(0, block.from);
      const to = Math.max(from, block.to);
      const plain = name.replaceAll('$', '\\$');
      const inside = text
        .slice(from, to)
        .replace(new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${plain}(?![\\w$])`, 'g'), '_'.repeat(name.length));
      text = text.slice(0, from) + inside + text.slice(to);
    }
    return text;
  }
}

/** Tags of components, as names: <Card>, <my-card> in Vue, <Form.Row>. */
function tags(sheet, markup, isVue, script) {
  for (const m of markup.matchAll(/<([A-Za-z][\w.-]*)/g)) {
    const [from, name] = [m.index + 1, m[1]];
    if (/^[A-Z][\w.]*$/.test(name) || (/^[a-z]\w*(\.\w+)+$/.test(name) && !isVue)) sheet.name(from, from + name.length);
    else if (isVue && name.includes('-')) {
      const whole = name.replace(/(^|-)(\w)/g, (_, _dash, letter) => letter.toUpperCase());
      if (new RegExp(`\\b${whole}\\b`).test(script)) sheet.aliases.push([from, name, whole]);
    }
  }
}

const SVELTE_HEAD =
  /^\s*(?:#(if|key|await|each|snippet)|:(else if|then|catch|else)|@(html|render|const|debug|attach)|\/\w+)(?=[\s}]|$)/;
function svelte(sheet, markup) {
  const open = []; // blocks that have begun
  for (let i = markup.indexOf('{'); i >= 0; i = markup.indexOf('{', i + 1)) {
    const end = closing(markup, i);
    const inside = markup.slice(i + 1, end);
    const head = SVELTE_HEAD.exec(inside);
    const word = head && (head[1] || head[2] || head[3] || 'end');
    let [from, to] = [i + 1 + (head ? head[0].length : 0), end];
    const rest = markup.slice(from, to);
    if (head?.[1]) open.push({ from: end, to: markup.length });
    const block = open.at(-1);
    if (word === 'end') {
      if (open.length) open.pop().to = i;
      to = from;
    } else if (word === 'each') {
      const as = / as (?![\s\S]* as )([\s\S]*)$/.exec(rest);
      if (as) {
        to = from + as.index;
        const key = /\(([\s\S]*)\)\s*$/.exec(as[1]);
        block.from = to;
        sheet.gives(key ? as[1].slice(0, key.index) : as[1], block);
        if (key) sheet.code(end - key[0].length + 1, end - key[0].length + 1 + key[1].length);
      }
    } else if (word === 'await') {
      const then = /\s(?:then|catch)\s+([\s\S]*)$/.exec(rest);
      if (then) {
        to = from + then.index;
        sheet.gives(then[1], block);
      }
    } else if (word === 'then' || word === 'catch' || word === 'snippet') {
      const names = word === 'snippet' ? rest.replace(/^[^(]*/, '').replace(/:[^,)]*/g, '') : rest; // (item: Item)
      sheet.gives(names, block);
      from = to;
    } else if (word === 'const') {
      const [whole, name] = /^([^=]*)=/.exec(rest) || [rest, rest];
      sheet.gives(name, block);
      from += whole.length;
    }
    sheet.code(from, to);
    i = end;
  }
  for (const m of markup.matchAll(/\s(?:use|transition|in|out|animate):([A-Za-z_$][\w$]*)/g))
    sheet.name(m.index + m[0].length - m[1].length, m.index + m[0].length);
  for (const m of markup.matchAll(/\slet:([\w$]+)(?:=\{([^}]*)\})?/g)) sheet.gives(m[2] || m[1], elementAt(markup, m.index));
}

function vue(sheet, markup) {
  for (let from = markup.indexOf('{{'); from >= 0;) {
    const to = markup.indexOf('}}', from + 2);
    if (to < 0) break;
    sheet.code(from + 2, to);
    from = markup.indexOf('{{', to + 2);
  }
  for (const m of markup.matchAll(/\s(v-[\w-]+|(?=[:@#]))([^\s=>"']*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const value = m[3] ?? m[4];
    const end = m.index + m[0].length - 1;
    let from = end - value.length;
    if (m[1] === 'v-slot' || m[2][0] === '#') {
      sheet.gives(value, elementAt(markup, m.index));
      continue;
    }
    if (m[1] === 'v-for') {
      const [head, names] = /^([\s\S]*?)\s(?:in|of)\s/.exec(value) || ['', ''];
      sheet.gives(names, elementAt(markup, m.index));
      from += head.length;
    }
    sheet.code(from, end);
  }
}

/** Where the element ends in whose first tag `at` lies. */
function elementAt(markup, at) {
  const from = markup.lastIndexOf('<', at);
  const [name] = /^[\w.-]*/.exec(markup.slice(from + 1)) || [''];
  const shape = new RegExp(`<(/?)${name.replaceAll('.', '\\.')}(?![\\w.-])(?:"[^"]*"|'[^']*'|[^<>"'])*>`, 'g');
  shape.lastIndex = from;
  let open = 0;
  for (let m = shape.exec(markup); m; m = shape.exec(markup)) {
    if (m[1]) open--;
    else if (!m[0].endsWith('/>')) open++;
    if (open <= 0) return { from, to: m.index + m[0].length };
  }
  return { from, to: markup.length };
}

/** Names of Svelte 5 that begin with a dollar and stand for themselves. */
const RUNE = /^(state|derived|effect|props|bindable|inspect|host|restProps|slots)$/;

/** @returns {string} the code in a component, as long as the file, each part where it stands in it */
export function codeOf(f) {
  const isVue = f.lang === 'vue';
  const sheet = new Sheet(f.src);
  sheet.aliases = [];
  const scripts = [...f.src.matchAll(SCRIPT)];
  const script = scripts.map((m) => m[1]).join('\n');
  const markup = f.src.replace(SCRIPT, blank).replace(NO_CODE, blank);
  tags(sheet, markup, isVue, script);
  (isVue ? vue : svelte)(sheet, markup);
  const text = sheet.text();
  f.aliases = sheet.aliases;
  let out = text;
  for (const { 1: code, indices } of scripts) {
    const [from, to] = indices[1]; // what comes before and after it is the end of one tag and the start of another
    out = `${out.slice(0, from - 1)};${code};${out.slice(to + 1)}`;
  }
  // $user is what the store `user` holds.
  return isVue
    ? out
    : out.replace(/(?<![\w$'"`/]|(?<!\.\.)\.)\$([A-Za-z_]\w*)/g, (all, name) => (RUNE.test(name) ? all : ` ${name}`));
}
