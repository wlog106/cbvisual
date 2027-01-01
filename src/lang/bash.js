// Shell scripts: functions and what sources what.
import { field, parse } from '../parse.js';
import { each } from './walk.js';

/** `load test_helper` means test_helper.bash, so does `load common.bash`. */
const nameOf = (spec, word) => (word === 'load' && !/\.(ba)?sh$/.test(spec) ? `${spec}.bash` : spec);

const BEGINS = /^([ \t]*)(?:function[ \t]+[\w:.@+-]+|[\w:.@+-]+[ \t]*\(\))[ \t]*(?:\(\))?[ \t]*\n?[ \t]*\{/gm;
const under = (s) => s.replace(/[^\n]/g, '_');
/** What zsh has and the grammar of bash does not know, as long as it was: ${(f)x}, ${+commands[x]}, ${${x}%y}, *.zsh(N) */
function asBash(src) {
  let text = src
    .replace(/\$\{[+=~^]+(?=[\w(])|\$\+(?=\w)/g, (all) => (all[1] === '{' ? `\${${under(all.slice(2))}` : '$_'))
    .replace(/\$\{\((?:[^()\n]|\([^()\n]*\))*\)[=~^]*/g, (all) => `\${${under(all.slice(2))}`)
    .replace(/(\*[\w./-]*)(\([#\w^.:/@-]+\))/g, (_, glob, flags) => glob + under(flags));
  // name() { command }, without a semicolon at the end
  text = text.replace(/^([ \t]*(?:function[ \t]+)?[\w:.@+-]+[ \t]*(?:\(\))?[ \t]*\{.*[^\s;]) (?=\}[ \t]*$)/gm, '$1;');
  for (let i = 0; i < 4; i++)
    text = text.replace(
      /(\$\{[^{}\n]*?"?)\$\{([^{}\n]*)\}/g,
      (_, before, inner) => `${before}__${inner.includes('$(') ? inner : under(inner)}_`, // from the inside
    );
  return text;
}
/** The places of the names of all functions in a tree. */
function definitions(n, found = new Set()) {
  if (n.t === 'function_definition') found.add(field(n, 'name')?.s);
  for (const c of n.k) definitions(c, found);
  return found;
}
/** Where a '...', "..." or $(...) that begins at `i` ends, or -1. They may stand in one another: "$(echo "it's")". */
function endOf(src, i, depth = 0) {
  if (depth > 20) return -1;
  if (src[i] === "'") return src.indexOf("'", i + 1);
  const isText = src[i] === '"';
  for (let at = isText ? i + 1 : i + 2; at < src.length; at++) {
    const c = src[at];
    if (c === '\\') at++;
    else if (c === (isText ? '"' : ')')) return at;
    else if ((c === '$' && src[at + 1] === '(') || (!isText && /['"]/.test(c))) {
      at = endOf(src, at, depth + 1);
      if (at < 0) return -1;
    } else if (c === '#' && !isText && /\s/.test(src[at - 1])) at = (src.indexOf('\n', at) + 1 || src.length + 1) - 1;
  }
  return -1;
}
/** A script without what is text for others: <<EOF ... EOF, and '...' or "..." that goes over several lines. */
function withoutTexts(src) {
  const ends = new Map(); // a word that has a line of its own -> where such lines begin
  for (const m of src.matchAll(/^[ \t]*(\w+)[ \t]*$/gm)) {
    if (!ends.has(m[1])) ends.set(m[1], []);
    ends.get(m[1]).push(m.index);
  }
  const texts = [];
  let open = 0; // quotes without an end: with many of them this is not what it seems to be
  let [from, to] = [-1, -1]; // the text that <<EOF has announced
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '\n' && from > -1) {
      texts.push([i + 1, to]);
      [i, from] = [to, -1];
    }
    const c = src[i];
    if (c === '\\') i++;
    else if (c === '#' && /^$|[\s;]/.test(src[i - 1] ?? '')) i = (src.indexOf('\n', i) + 1 || src.length + 1) - 2;
    else if (c === '<' && src[i + 1] === '<' && from < 0) {
      const [all, , word] = /^<<-?[ \t]*(\\|["']?)(\w+)\b["']?/.exec(src.slice(i, i + 80)) || [];
      const end = word && ends.get(word)?.find((at) => at > i);
      if (end) [from, to] = [i, end];
      i += (all || '<<').length - 1;
    } else if (/['"]/.test(c) && open < 20) {
      const end = endOf(src, i);
      if (end < 0) open++;
      else {
        if (src.slice(i, end).includes('\n')) texts.push([i, end]);
        i = end;
      }
    }
  }
  let plain = '';
  for (const [a, b] of texts) plain += src.slice(plain.length, a) + src.slice(a, b).replace(/[^\n]/g, ' ');
  return plain + src.slice(plain.length);
}
function moved(n, by) {
  n.s += by;
  n.e += by;
  for (const c of n.k) moved(c, by);
  return n;
}

/** A function as a tree, also where the grammar does not see one: what is in it may still be of use. */
function asFunction(src, at) {
  const root = moved(parse('bash', src), at);
  if (root.k[0]?.t === 'function_definition') return root.k;
  const name = /[\w:.@+-]+/.exec(src.replace(/^\s*function(?=\s)/, (all) => ' '.repeat(all.length)));
  const s = at + name.index;
  const body = { t: 'compound_statement', f: 'body', s: s + name[0].length, e: root.e, k: root.k };
  return [{ ...root, t: 'function_definition', s, k: [{ t: 'word', f: 'name', s, e: body.s, k: [] }, body] }];
}

/** The tree of a script. Where the grammar loses its way it takes functions down with it: then each is read by itself. */
export function parseShell(f) {
  const isZsh =
    /\.(zsh|zsh-theme)$|(^|\/)\.?z(shrc|shenv|profile|login)$/.test(f.path) || /^#!.*\bzsh\b|^#(compdef|autoload)\b/.test(f.src);
  const text = isZsh ? asBash(f.src) : f.src;
  const root = parse('bash', text);
  const plain = withoutTexts(text);
  const begins = [...plain.matchAll(BEGINS)];
  const known = definitions(root);
  if (begins.every((m) => known.has(m.index + /^\s*(function[ \t]+)?/.exec(m[0])[0].length))) return root;
  const parts = [];
  let rest = '';
  for (const { index, 0: head, 1: indent } of begins) {
    if (index < rest.length) continue; // in a function
    const line = plain.indexOf('\n', index + head.length - 1);
    const isOneLine = line < 0 || /\}\s*(#.*)?$/.test(text.slice(index + head.length, line));
    const close = isOneLine ? line : plain.indexOf(`\n${indent}}`, index + head.length - 1) + indent.length + 2;
    const end = close <= index ? text.length : close;
    rest += text.slice(rest.length, index) + text.slice(index, end).replace(/[^\n]/g, ' ');
    parts.push(...asFunction(text.slice(index, end), index));
  }
  return { ...root, k: [...parse('bash', rest + text.slice(rest.length)).k, ...parts] };
}

export function walkBash(root, x) {
  const loads = /\.(bats|bash)$/.test(x.f.path); // `load` is a word of the test framework bats
  /** trap cleanup EXIT, trap 'cleanup; exit 1' INT */
  const handler = (n) => {
    const quote = /^["']/.test(x.text(n)) ? 1 : 0;
    for (const m of x
      .text(n)
      .slice(quote)
      .matchAll(/(^\s*|[;&|]\s*)([\w:.-]+)/g)) {
      const s = n.s + quote + m.index + m[1].length;
      x.want({ s, e: s + m[2].length });
    }
  };
  const go = (n) => {
    if (n.t === 'function_definition') {
      const id = field(n, 'name');
      const s = x.def(x.text(id), 'func', n, id);
      return x.within(s, () => go(field(n, 'body')));
    }
    if (n.t === 'command') {
      const nm = field(n, 'name'),
        w = nm?.k[0],
        t = x.text(nm);
      if ((t === 'source' || t === '.' || (t === 'load' && loads)) && n.k[1])
        x.f.star.push({ spec: nameOf(x.text(n.k[1]).replace(/^["']|["']$/g, ''), t), node: n.k[1] });
      else if (w?.t === 'word' && !/^\s*\(\)/.test(x.f.src.slice(w.e, w.e + 9))) x.want(w);
      if (t === 'trap' && n.k.length > 2) handler(n.k[1]);
    }
    each(n, go);
  };
  go(root);
}
