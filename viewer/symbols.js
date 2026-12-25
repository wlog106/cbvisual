// What kind of thing a symbol is, and what to call it where its name alone does not tell it from another.
const FUNCTION = /^(func|method|constructor|property)$/;
const TYPE_KIND = /^(type|class|interface|enum|struct|record|delegate|trait)$/;
const TYPE_FIRST = /^(c|cpp|csharp|java)$/; // int n, where others have n: int
const MODIFIERS = /^(?:(?:this|ref|out|in|params|final|scoped|readonly)\s+|\[[^\]]*\]\s*|@\w+(?:\([^)]*\))?\s*)+/;
const LONGEST = 60;

export const isFunction = (s) => s.type === 'sym' && FUNCTION.test(s.kind);
export const isTypeSymbol = (s) => s.type === 'sym' && TYPE_KIND.test(s.kind);

export function fullName(s) {
  return s.recv ? `${s.recv}.${s.name}` : s.name;
}

/** The full name, with more to it where a file has several of that name: Log.Write(string, int) or main:12. */
export function titleOf(n) {
  return n.type === 'sym' ? fullName(n) + signOf(n) : n.name;
}

/** What tells a symbol from its namesakes in the same file; nothing if it has none. */
export function signOf(s) {
  s.file.signs ||= signsIn(s.file);
  return s.file.signs.get(s) || '';
}

function signsIn(f) {
  const groups = new Map();
  for (const s of f.syms) {
    const key = `${s.kind === 'proto'} ${fullName(s)}`;
    if (groups.has(key)) groups.get(key).push(s);
    else groups.set(key, [s]);
  }
  const signs = new Map();
  const twins = [...groups.values()].filter((all) => all.length > 1);
  if (!twins.length) return signs;
  const lines = f.src.split('\n');
  for (const all of twins) {
    const written = all.map((s) => writtenAfter(s, lines));
    all.forEach((s, i) => {
      const isAlone = written.every((w, k) => k === i || w !== written[i]);
      signs.set(s, isAlone ? written[i] : `${written[i]}:${s.line + 1}`);
    });
  }
  return signs;
}

/** (string, int) after the name of a function, <T> after that of a type. */
function writtenAfter(s, lines) {
  if (!TYPE_FIRST.test(s.file.lang)) return '';
  const text = lines
    .slice(s.line, s.line + 40)
    .join('\n')
    .slice(s.col + s.name.length)
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '')
    .trimStart();
  const generic = text[0] === '<' ? partsOf(text) : null;
  if (!isFunction(s)) return generic ? `<${generic.parts.join(', ')}>` : '';
  const rest = generic ? text.slice(generic.end).trimStart() : text;
  const list = rest[0] === '(' ? partsOf(rest) : null;
  if (!list) return '';
  const types = list.parts.map(typeOfParam).join(', ');
  return `(${types.length > LONGEST ? `${types.slice(0, LONGEST).trimEnd()}…` : types})`;
}

/** What stands between a bracket and the one that closes it, cut at the commas. */
function partsOf(text) {
  const parts = [];
  let depth = 0;
  let from = 1;
  for (let i = 0; i < text.length; i++) {
    if ('(<[{'.includes(text[i])) depth++;
    else if (')>]}'.includes(text[i]) && text[i - 1] !== '=') depth--;
    const isEnd = depth === 0;
    if (!isEnd && !(depth === 1 && text[i] === ',')) continue;
    parts.push(text.slice(from, i).replace(/\s+/g, ' ').trim());
    from = i + 1;
    if (isEnd) return { parts: parts.filter(Boolean), end: i + 1 };
  }
  return null;
}
function typeOfParam(param) {
  const plain = param
    .replace(/\s*=[^=>].*$/, '')
    .replace(MODIFIERS, '')
    .trim();
  return plain.replace(/(?<=[\w>\])?*&])\s*(?<![\w])[A-Za-z_]\w*(\s*\[\w*\])*$/, (_, array) => array || '').trim() || plain;
}
