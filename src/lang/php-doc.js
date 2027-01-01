// Comments of PHP code say what the language itself cannot: array<string, Shop>, a class for T, what a closure is given.
// This reads the tags of such a comment and the types in them. What the names mean is settled in php-names.js.

/** The comment right above a place, or ''. Attributes and other comments may stand in between. */
export function docBefore(src, at) {
  let end = at;
  for (let i = 0; i < 20; i++) {
    while (end > 0 && /\s/.test(src[end - 1])) end--;
    if (src[end - 1] === '/' && src[end - 2] === '*') {
      const from = src.lastIndexOf('/*', end - 3);
      const start = src.lastIndexOf('/**', end - 3);
      if (start !== -1 && !src.slice(start + 3, end - 2).includes('*/')) return src.slice(start, end);
      if (from < 0) return '';
      end = from;
      continue;
    }
    // One of these may stand between the comment and what it is about: // phpcs:ignore
    const line = src.lastIndexOf('\n', end - 1) + 1;
    if (end > line && /^\s*(\/\/|#(?!\[))/.test(src.slice(line, end))) end = line;
    else return '';
  }
  return '';
}

const PREFIX = /^(?:phpstan|psalm|phan)-/;
/**
 * The tags of a comment: name -> what stands after it, in order. What is meant for a checker says more than the plain tag,
 * so @phpstan-return goes before @return.
 */
export function tagsOf(doc) {
  const tags = new Map();
  if (!doc || !doc.includes('@')) return tags;
  const text = doc.slice(3, -2).replace(/^[ \t]*\*[ \t]?/gm, '');
  const at = [...text.matchAll(/(?:^|\n)[ \t]*@([\w-]+)/g)];
  at.forEach((m, i) => {
    const said = text.slice(m.index + m[0].length, at[i + 1]?.index).trim();
    const name = m[1].replace(PREFIX, '');
    if (!tags.has(name)) tags.set(name, []);
    if (name === m[1]) tags.get(name).push(said);
    else tags.get(name).unshift(said);
  });
  return tags;
}

const WORD = /[\\\w\x80-\uffff-]+/y;
const BLANK = /\s+/y;
const NUMBER = /[-+]?[\d_]+(?:\.\d+)?/y;

/**
 * Reads types as comments write them. The result is a small tree:
 * { t: 'name', x, args }, { t: 'or' | 'and', all }, { t: 'list', of }, { t: 'fn', takes, gives }, { t: 'shape', parts },
 * { t: 'value' } for 'a' and 12, { t: 'const', on, x } for Shop::OPEN, { t: 'if', about, is, yes, no }.
 */
export class DocType {
  constructor(text, at = 0) {
    this.text = text;
    this.at = at;
  }
  match(re) {
    re.lastIndex = this.at;
    const m = re.exec(this.text);
    if (m) this.at += m[0].length;
    return m?.[0] || '';
  }
  /** Skips blanks, and then `s` if it is there. */
  eat(s) {
    const old = this.at;
    this.match(BLANK);
    if (this.text.startsWith(s, this.at)) {
      this.at += s.length;
      return true;
    }
    this.at = old;
    return false;
  }
  type(depth = 0) {
    if (depth > 30) return null;
    const first = this.both(depth);
    if (!first) return null;
    const all = [first];
    while (this.eat('|')) all.push(this.both(depth) || { t: 'value' });
    const type = all.length > 1 ? { t: 'or', all } : first;
    return this.choice(type, depth);
  }
  /** ($id is class-string<T> ? T : object) */
  choice(type, depth) {
    const old = this.at;
    const about = type;
    if (!this.eat('is ')) return type;
    const isNot = this.eat('not ');
    const is = this.type(depth + 1);
    if (!is || !this.eat('?')) return ((this.at = old), type);
    const yes = this.type(depth + 1);
    if (!this.eat(':')) return ((this.at = old), type);
    const no = this.type(depth + 1);
    return isNot ? { t: 'if', about, is, yes: no, no: yes } : { t: 'if', about, is, yes, no };
  }
  both(depth) {
    const first = this.single(depth);
    if (!first) return null;
    const all = [first];
    // Foo &$x is a Foo that is given by reference.
    while (/^\s*&(?!\s*(\$|\.\.\.))/.test(this.text.slice(this.at, this.at + 20)) && this.eat('&'))
      all.push(this.single(depth) || { t: 'value' });
    return all.length > 1 ? { t: 'and', all } : first;
  }
  single(depth) {
    this.match(BLANK);
    let type = this.plain(depth);
    if (!type) return null;
    while (this.text.startsWith('[', this.at)) {
      if (this.text[this.at + 1] === ']') {
        this.at += 2;
        type = { t: 'list', of: type };
      } else {
        // T['key'], which few checkers can follow either
        const end = this.text.indexOf(']', this.at);
        if (end < 0) break;
        this.at = end + 1;
        type = { t: 'value' };
      }
    }
    return type;
  }
  plain(depth) {
    const c = this.text[this.at];
    if (c === '?') {
      this.at++;
      const type = this.single(depth);
      return type && { t: 'or', all: [type, { t: 'name', x: 'null', args: [] }] };
    }
    if (c === '(') {
      this.at++;
      const type = this.type(depth + 1);
      return type && this.eat(')') ? type : null;
    }
    if (c === "'" || c === '"') {
      const end = this.text.indexOf(c, this.at + 1);
      if (end < 0) return null;
      this.at = end + 1;
      return { t: 'value', x: 'string' };
    }
    if (c === '$') {
      this.at++;
      const x = this.match(WORD);
      return x === 'this' ? { t: 'name', x: 'static', args: [] } : { t: 'var', x: `$${x}` };
    }
    if (this.match(NUMBER)) return { t: 'value', x: 'int' };
    const x = this.match(WORD).replace(/-+$/, '');
    return x ? this.after(x, depth) : null;
  }
  /** What a name is followed by: Shop<T>, callable(Shop): int, array{a: Shop}, Shop::OPEN */
  after(x, depth) {
    if (this.text.startsWith('::', this.at)) {
      this.at += 2;
      return { t: 'const', on: x, x: this.match(/[\w*]+/y) };
    }
    if (this.text[this.at] === '<') {
      this.at++;
      const args = [];
      do {
        this.eat('covariant ') || this.eat('contravariant ');
        if (this.eat('*')) args.push(null);
        else args.push(this.type(depth + 1));
      } while (this.eat(','));
      if (!this.eat('>')) return null;
      return this.after2({ t: 'name', x, args }, depth);
    }
    return this.after2({ t: 'name', x, args: [] }, depth);
  }
  after2(type, depth) {
    const c = this.text[this.at];
    if (c === '{') return this.shape(type.x, depth);
    if (c === '(' && /^\\?(callable|closure|pure-callable|pure-closure)$/i.test(type.x)) return this.callable(depth);
    return type;
  }
  callable(depth) {
    this.at++;
    const takes = [];
    if (!this.eat(')')) {
      do {
        if (this.eat(')')) break;
        const type = this.type(depth + 1);
        if (!type) return null;
        this.eat('&');
        this.eat('...');
        if (this.eat('$')) this.match(WORD);
        this.eat('=');
        takes.push(type);
      } while (this.eat(','));
      if (this.text[this.at - 1] !== ')') this.eat(')');
    }
    const old = this.at;
    let gives = null;
    if (this.eat(':')) gives = this.single(depth + 1);
    if (!gives) this.at = old;
    return { t: 'fn', takes, gives };
  }
  shape(x, depth) {
    this.at++;
    const parts = new Map();
    let next = 0;
    while (!this.eat('}')) {
      if (this.at >= this.text.length) return null;
      if (this.eat('...')) {
        if (this.text[this.at] === '<') this.after('', depth + 1);
        this.eat(',');
        continue;
      }
      const old = this.at;
      this.match(BLANK);
      const quote = /["']/.test(this.text[this.at] || '') ? this.text[this.at] : '';
      if (quote) this.at++;
      const key = quote ? this.match(new RegExp(`[^${quote}]*`, 'y')) : this.match(/[\w\x80-\uffff\\-]+/y);
      if (quote) this.at++;
      this.eat('?');
      if (key !== '' && this.eat(':') && this.text[this.at] !== ':') parts.set(key, this.type(depth + 1));
      else {
        this.at = old;
        const type = this.type(depth + 1);
        if (!type) return null;
        parts.set(String(next++), type);
      }
      if (!this.eat(',') && !/^\s*\}/.test(this.text.slice(this.at, this.at + 40))) return null;
    }
    return { t: 'shape', x, parts };
  }
}

/** The type at the start of what a tag says, and the rest: `Shop|null $shop where it is` */
export function typeAt(said) {
  const reader = new DocType(said);
  const type = reader.type();
  return { type, rest: said.slice(reader.at).trim() };
}
/** @param Shop $shop: name -> type; @var Shop $shop is written the same way. */
export function paramsIn(tags, name = 'param') {
  const out = new Map();
  for (const said of tags.get(name) || []) {
    // @param $shop Shop is the wrong way round, but it is said often enough.
    const turned = /^(\$\w+)\s+(?=[\\\w(?])/.exec(said);
    const { type, rest } = typeAt(turned ? said.slice(turned[0].length) : said);
    const id = turned ? turned[1] : /^&?\s*(?:\.\.\.)?\s*(\$[\w\x80-\uffff]+)/.exec(rest)?.[1] || '';
    if (type && !out.has(id)) out.set(id, type);
  }
  return out;
}
export function returnIn(tags) {
  const said = tags.get('return')?.[0];
  return said ? typeAt(said).type : null;
}
/** @template T of Shop = Corner */
export function templatesIn(tags) {
  const out = [];
  for (const name of ['template', 'template-covariant', 'template-contravariant'])
    for (const said of tags.get(name) || []) {
      const [, x, limit] = /^([\w\x80-\uffff]+)(?:\s+(?:of|as)\s+([\s\S]+))?/.exec(said) || [];
      if (x) out.push({ x, limit: limit ? typeAt(limit).type : null });
    }
  return out;
}
