// Vue and Svelte: one file with a script, markup and styles. What the markup names is turned into code that
// follows the script, every letter at its own place, so that the walker for JavaScript finds it all:
//   <Card title={$t('hi')} on:click={open} />   becomes    ;Card;      (  t('hi'))         (open)
import { Unreadable, limits } from '../parse.js';
import { blank, closing, outside, partsOf, pastText, tagsOf } from './markup.js';

export const isComponent = (f) => f.lang === 'vue' || f.lang === 'svelte';
const NAME = /[A-Za-z_$][\w$]*/y;

/** The text that is being made: blanks, and what is put in their place. */
class Sheet {
  constructor(src) {
    this.src = src;
    this.out = blank(src).split('');
    this.end = Date.now() + limits.patience;
    this.own = []; // names that the markup itself gives, like the item of a loop, and the block they hold in
    this.tagsAt = new Set(); // where a tag names a component
    this.partsAt = new Map(); // <Card ref="card">: card -> Card
    this.aliases = []; // <my-card> for MyCard: [place, as it is written, name]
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
    const { src, out } = this;
    let [a, b] = [from, to];
    while (a < b && /\s/.test(src[a])) a++;
    while (b > a && /\s/.test(src[b - 1])) b--;
    if (src.startsWith('...', a)) a += 3;
    if (a >= b) return;
    this.keep(a, b);
    const isStatement =
      /^(if|for|const|let|return|throw)\b/.test(src.slice(a, a + 8)) || outside(src, a, b, (i) => src[i] === ';') < b;
    if (out[a - 1] === ' ' && (out[b] ?? ' ') === ' ' && b < src.length) {
      // What is declared in a statement is known in there alone.
      out[a - 1] = isStatement ? '{' : '(';
      out[b] = isStatement ? '}' : ')';
      a--;
      b++;
    }
    for (const at of [a - 1, b]) if (out[at] === ' ') out[at] = ';';
  }
  name(from, to) {
    this.keep(from, to);
    for (const at of [from - 1, to]) if (this.out[at] === ' ') this.out[at] = ';';
  }

  past(i, to) {
    while (i < to && /\s/.test(this.src[i])) i++;
    return i;
  }
  /** `= value` after a name that is given. */
  orElse(i, to) {
    i = this.past(i, to);
    if (this.src[i] !== '=' || /[=>]/.test(this.src[i + 1])) return i;
    const end = outside(this.src, i + 1, to, (at) => this.src[at] === ',');
    this.code(i + 1, end);
    return end;
  }
  /** One name, or { id, name: title = 1, ...rest }, or [first, second]. Gives the place after it. */
  pattern(i, to, block) {
    const { src } = this;
    i = this.past(i, to);
    if (src.startsWith('...', i)) i += 3;
    const opens = src[i];
    if (opens !== '{' && opens !== '[') {
      NAME.lastIndex = i;
      const name = NAME.exec(src)?.[0];
      if (!name || i >= to) return i;
      this.own.push({ name, block });
      return i + name.length;
    }
    const end = closing(src, i, to);
    for (let j = this.past(i + 1, end); j < end; j = this.past(j, end)) {
      const key = opens === '{' ? this.key(j, end) : -1;
      const at = this.past(key, end);
      j = this.orElse(key > j && src[at] === ':' ? this.pattern(at + 1, end, block) : this.pattern(j, end, block), end);
      j = outside(src, j, end, (x) => src[x] === ',') + 1;
    }
    return Math.min(end + 1, to);
  }
  /** Where the name of a property ends. */
  key(i, to) {
    if (this.src[i] === '[') {
      const end = closing(this.src, i, to);
      this.code(i + 1, end);
      return end + 1;
    }
    NAME.lastIndex = i;
    return i + (NAME.exec(this.src)?.[0].length ?? pastText(this.src, i) - i);
  }
  /** What is given from `i` on, with types and commas between: `{ id, name }: Item, index`. Gives the place after it. */
  gives(i, to, block = { from: 0, to: this.src.length }) {
    const { src } = this;
    for (;;) {
      this.hurry();
      i = this.past(this.pattern(i, to, block), to);
      if (src[i] === '?') i++;
      if (src[i] === ':')
        i = outside(src, i + 1, to, (x) => src[x] === ',' || (src[x] === '=' && src[x + 1] !== '>' && x > i), true);
      i = this.past(this.orElse(i, to), to);
      if (i >= to || src[i] !== ',') return i;
      i++;
    }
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

/** Tags that Vue takes for what they are, whatever the components are called. */
const NATIVE =
  /^(a|abbr|address|area|article|aside|audio|b|base|blockquote|body|br|button|canvas|caption|cite|code|col|colgroup|content|data|datalist|dd|del|details|dfn|dialog|div|dl|dt|element|em|embed|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hgroup|hr|html|i|iframe|img|input|ins|kbd|label|legend|li|link|main|map|mark|menu|menuitem|meta|meter|nav|noscript|object|ol|optgroup|option|output|p|param|picture|pre|progress|q|rp|rt|rtc|ruby|s|samp|script|section|select|shadow|small|source|span|strong|style|sub|summary|sup|table|tbody|td|template|textarea|tfoot|th|thead|time|title|tr|track|u|ul|var|video|svg|animate|circle|clippath|cursor|defs|desc|ellipse|filter|font-face|foreignobject|g|glyph|image|line|marker|mask|missing-glyph|path|pattern|polygon|polyline|rect|switch|symbol|text|textpath|tspan|use|view|slot|component|keep-alive)$/;
/** Tags of components, as names: <Card>, <my-card> in Vue, <Form.Row>. */
function components(sheet, tags, isVue, script) {
  for (const { name, from, nameEnd, to } of tags) {
    const ref = isVue && /\sref\s*=\s*["'](\w+)["']/.exec(sheet.src.slice(nameEnd, to))?.[1];
    if (ref) {
      const isPart = !NATIVE.test(name) && !sheet.partsAt.has(ref); // <form> is no Form
      const whole = name.replace(/(^|-)(\w)/g, (_, _dash, letter) => letter.toUpperCase());
      sheet.partsAt.set(ref, isPart && script.has(whole) ? whole : null);
    }
    if (/^[A-Z][\w.]*$/.test(name) || (/^[a-z]\w*(\.\w+)+$/.test(name) && !isVue)) {
      sheet.tagsAt.add(from + 1);
      sheet.name(from + 1, nameEnd);
    } else if (isVue && !NATIVE.test(name)) {
      const whole = name.replace(/(^|-)(\w)/g, (_, _dash, letter) => letter.toUpperCase());
      if (script.has(whole)) sheet.aliases.push([from + 1, name, whole]);
    }
  }
}

const SVELTE_HEAD =
  /^\s*(?:#(if|key|await|each|snippet)|:(else if|then|catch|else)|@(html|render|const|debug|attach)|\/\w+)(?=[\s}]|$)/;
/** items as item, i (key) */
function each(sheet, from, to, block) {
  const { src } = sheet;
  let as = -1;
  const isAs = (i) => src[i] === 'a' && src[i + 1] === 's' && /\s/.test(src[i - 1]) && /\s/.test(src[i + 2]);
  for (let i = outside(src, from, to, isAs); i < to; i = outside(src, i + 2, to, isAs)) as = i; // (x as Item[]) as item
  const list = as < 0 ? outside(src, from, to, (i) => src[i] === ',') : as;
  sheet.code(from, list);
  if (list >= to) return;
  block.from = list;
  const key = sheet.gives(list + (as < 0 ? 1 : 2), to, block);
  if (src[key] === '(') sheet.code(key + 1, closing(src, key, to));
}
function svelte(sheet, markup, tags) {
  const open = []; // blocks that have begun
  for (let i = markup.indexOf('{'); i >= 0; i = markup.indexOf('{', i + 1)) {
    const to = closing(markup, i);
    const head = SVELTE_HEAD.exec(markup.slice(i + 1, Math.min(to, i + 200)));
    const word = head && (head[1] || head[2] || head[3] || 'end');
    const from = i + 1 + (head ? head[0].length : 0);
    if (head?.[1]) open.push({ from: to, to: markup.length });
    const block = open.at(-1);
    if (word === 'end') {
      if (open.length) open.pop().to = i;
    } else if (word === 'each') each(sheet, from, to, block);
    else if (word === 'then' || word === 'catch') sheet.gives(from, to, block);
    else if (word === 'await') {
      const then = outside(markup, from, to, (at) => /^\s(then|catch)(\s|\}|$)/.test(markup.slice(at, at + 7)));
      sheet.code(from, then);
      if (then < to) sheet.gives(then + (markup.startsWith('then', then + 1) ? 5 : 6), to, block);
    } else if (word === 'snippet') {
      const list = markup.indexOf('(', from);
      if (list > -1 && list < to) sheet.gives(list + 1, closing(markup, list, to), block);
    } else if (word === 'const') {
      const is = outside(markup, from, to, (at) => markup[at] === '=' && markup[at + 1] !== '>');
      sheet.gives(from, is, block);
      sheet.code(is + 1, to);
    } else sheet.code(from, to);
    i = to;
  }
  for (const tag of tags) {
    const attrs = markup.slice(tag.nameEnd, tag.to);
    for (const m of attrs.matchAll(/\s(?:use|transition|in|out|animate):([A-Za-z_$][\w$]*)/g)) {
      const end = tag.nameEnd + m.index + m[0].length;
      sheet.name(end - m[1].length, end);
    }
    for (const m of attrs.matchAll(/\slet:([\w$]+)(=\{)?/g)) {
      const end = tag.nameEnd + m.index + m[0].length;
      const block = { from: tag.from, to: tag.end };
      if (m[2]) {
        const closes = closing(markup, end - 1);
        for (let at = end - 1; at <= closes; at++) sheet.out[at] = ' '; // what was taken for an expression
        sheet.gives(end, closes, block);
      } else sheet.gives(end - m[1].length, end, block);
    }
  }
}

function vue(sheet, markup, tags) {
  for (let from = markup.indexOf('{{'); from >= 0;) {
    const to = markup.indexOf('}}', from + 2);
    if (to < 0) break;
    sheet.code(from + 2, to);
    from = markup.indexOf('{{', to + 2);
  }
  for (const tag of tags)
    for (const m of markup.slice(tag.nameEnd, tag.to).matchAll(/\s([v:@#][^\s=>"']*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const end = tag.nameEnd + m.index + m[0].length - 1;
      let from = end - (m[2] ?? m[3]).length;
      const block = { from: tag.from, to: tag.end };
      if (/^(#|v-slot\b)/.test(m[1])) {
        sheet.gives(from, end, block);
        continue;
      }
      if (!/^(v-|[:@])/.test(m[1])) continue;
      if (m[1] === 'v-for') {
        const inOf = outside(markup, from, end, (at) => /^\s(in|of)\s/.test(markup.slice(at, at + 4)));
        const at = sheet.past(from, inOf);
        if (markup[at] === '(') sheet.gives(at + 1, closing(markup, at, inOf), block);
        else sheet.gives(at, inOf, block);
        from = inOf + 3;
      }
      sheet.code(from, end);
    }
}

/** Nothing in an element with v-pre is read by Vue. */
function withoutPre(markup, tags) {
  for (const { from, nameEnd, to, end } of tags)
    if (/\sv-pre(?=[\s/>=])/.test(markup.slice(nameEnd, to)))
      markup = markup.slice(0, from) + blank(markup.slice(from, end)) + markup.slice(end);
  return markup;
}

/** Names of Svelte 5 that begin with a dollar and stand for themselves. */
const RUNE = /^(state|derived|effect|props|bindable|inspect|host|restProps|slots)$/;

/** @returns {string} the code in a component, as long as the file, each part where it stands in it */
export function codeOf(f) {
  const isVue = f.lang === 'vue';
  const sheet = new Sheet(f.src);
  const { scripts, markup: written } = partsOf(f.src, isVue);
  let markup = written;
  let tags = tagsOf(markup, isVue);
  if (isVue) {
    markup = withoutPre(markup, tags);
    tags = tags.filter((t) => markup[t.from] === '<');
  }
  const words = new Set(scripts.flatMap(({ from, to }) => f.src.slice(from, to).match(/\w+/g) || []));
  components(sheet, tags, isVue, words);
  if (!isVue) svelte(sheet, markup, tags);
  else vue(sheet, markup, tags);
  let out = sheet.text();
  // Without <script setup> a template sees what the component has, and nothing of what the script imports.
  f.byThis = isVue && !scripts.some((s) => /\ssetup\b/.test(s.attrs));
  f.scripts = scripts;
  f.tagsAt = sheet.tagsAt;
  f.partsAt = sheet.partsAt;
  f.aliases = sheet.aliases;
  f.dialect = scripts.some((s) => /\slang\s*=\s*["']?[jt]sx\b/.test(s.attrs)) ? 'tsx' : f.lang;
  for (const { from, to } of scripts)
    // What comes before and after it is the end of one tag and the start of another.
    out = `${out.slice(0, from - 1)};${f.src.slice(from, to)}${to < out.length ? `;${out.slice(to + 1)}` : ''}`;
  // $user is what the store `user` holds.
  return isVue
    ? out
    : out.replace(/(?<![\w$'"`/]|(?<!\.\.)\.)\$([A-Za-z_]\w*)/g, (all, name) => (RUNE.test(name) ? all : ` ${name}`));
}
