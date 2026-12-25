// Which paths a list of patterns means, written as in .gitignore. No regular expressions are made of
// them: a repository may bring its own list, and `*a*a*a*a*` must not take minutes.

/**
 * Does the list `text` fit the list `pattern`, in which some items stand for any number of others?
 * Going back to the last such item is enough, so this takes no more than one length times the other.
 */
function fits(pattern, text, isMany, isSame) {
  let [p, t] = [0, 0];
  let [many, from] = [-1, 0];
  while (t < text.length) {
    if (p < pattern.length && isMany(pattern[p])) [many, from] = [p++, t];
    else if (p < pattern.length && isSame(pattern[p], text[t])) {
      p++;
      t++;
    } else if (many !== -1) [p, t] = [many + 1, ++from];
    else return false;
  }
  while (p < pattern.length && isMany(pattern[p])) p++;
  return p === pattern.length;
}

/** `a[bc]?*` as a list: letters, { set, not }, '?' and '*' as { any } and { many }. */
function parts(word) {
  const out = [];
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    const set = c === '[' ? setAt(word, i) : null;
    if (c === '\\' && i + 1 < word.length) out.push(word[++i]);
    else if (c === '*') out.push({ many: true });
    else if (c === '?') out.push({ any: true });
    else if (set) {
      out.push(set);
      i = set.end;
    } else out.push(c);
  }
  return out;
}
const KINDS = {
  alnum: /[A-Za-z\d]/,
  alpha: /[A-Za-z]/,
  blank: /[ \t]/,
  digit: /\d/,
  lower: /[a-z]/,
  punct: /[!-/:-@[-`{-~]/,
  space: /\s/,
  upper: /[A-Z]/,
  xdigit: /[\dA-Fa-f]/,
};
/** [a-z], [!abc], []x] and [a\]]: a bracket counts as a letter when it comes first or after a \. */
function setAt(word, start) {
  let i = start + 1;
  const not = /[!^]/.test(word[i]);
  if (not) i++;
  const letters = [];
  const kinds = [];
  for (const first = i; i < word.length; i++) {
    if (word[i] === ']' && i > first) return { not, set: letters, kinds, end: i };
    const kind = /^\[:(\w+):\]/.exec(word.slice(i, i + 12))?.[1];
    if (kind) {
      kinds.push(KINDS[kind] || /[^\s\S]/);
      i += kind.length + 3;
      continue;
    }
    if (word[i] === '\\') i++;
    letters.push(word[i]);
  }
  return { set: [], kinds: [], not: false, end: word.length }; // never closed: means nothing, as in git
}

function inSet(set, c) {
  for (let i = 0; i < set.length; i++) {
    if (set[i + 1] === '-' && i + 2 < set.length) {
      if (set[i] <= c && c <= set[i + 2]) return true;
      i += 2;
    } else if (set[i] === c) return true;
  }
  return false;
}
const isLetter = (p, c) =>
  p === c || p.any === true || (p.set !== undefined && (inSet(p.set, c) || p.kinds.some((k) => k.test(c))) !== p.not);
const isStar = (p) => p.many === true;
const ANYWHERE = '**';

function parse(line) {
  const not = line.startsWith('!');
  const text = line.slice(not ? 1 : 0).replace(/^\.(\/|$)/, '');
  const isFolder = text.endsWith('/');
  const names = text.split('/').filter(Boolean);
  const words = names.map((w) => (/^\*{2,}$/.test(w) ? ANYWHERE : w));
  if (!text) return { not, words: [ANYWHERE] }; // . and ./ mean all there is
  // A name alone means that name in any folder; with a slash before or in it, it counts from the top.
  if (!text.replace(/\/+$/, '').includes('/')) words.unshift(ANYWHERE);
  const isInside = words.length > 1 && words.at(-1) === ANYWHERE; // a/** is what is in a, not a
  return { not, isFolder, isInside, words: words.map((w) => (w === ANYWHERE ? w : wordOf(w))) };
}
/** A word with what makes it quick to say no: the letters that it has to end with. */
function wordOf(text) {
  const list = parts(text);
  const from = list.findLastIndex((p) => typeof p !== 'string') + 1;
  return { list, end: list.slice(from).join(''), isPlain: from === 0 };
}

/** A test for paths by a pattern as project files of .NET have it, with *, ** and ?, where a capital is as good as a small letter. */
export function fitsPath(pattern) {
  const words = pattern
    .toLowerCase()
    .replaceAll('[', '\\[')
    .split('/')
    .map((w) => (/^\*{2,}$/.test(w) ? ANYWHERE : parts(w)));
  const isWord = (word, name) => fits(word, name, isStar, isLetter);
  return (path) => fits(words, path.toLowerCase().split('/'), (w) => w === ANYWHERE, isWord);
}

/** A blank at the end counts only when a \ stands before it. */
function withoutBlanks(line) {
  let end = line.length;
  while (/[ \t]/.test(line[end - 1]) && line[end - 2] !== '\\') end--;
  return line.slice(0, end);
}
/** Lines of a file in the manner of .gitignore. */
export const patternsIn = (text) =>
  text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(withoutBlanks)
    .filter((l) => l && !l.startsWith('#'));

const MOST_WORK = 3e9; // some seconds

/**
 * A test for paths: a pattern means what it names and all that is inside; the last one that fits decides.
 * For lists of what to leave out, as in git, nothing in a folder that is left out can be taken back with
 * a `!`. Where a list says what to take, `src/` and then `!src/gen/` does what one expects.
 */
export function matcher(patterns, { isChoice = false } = {}) {
  const rules = patterns.map(parse);
  let work = 0;
  const isMeant = ({ words, isInside }, names) => {
    if (words.length === 2 && words[0] === ANYWHERE && !isInside) return isWord(words[1], names.at(-1)); // most are like this
    return fits(isInside ? words.slice(0, -1) : words, isInside ? names.slice(0, -1) : names, (w) => w === ANYWHERE, isWord);
  };
  const isWord = ({ list, end, isPlain }, name) => {
    if (isPlain || !name.endsWith(end)) return isPlain && end === name;
    work += list.length * name.length;
    if (work > MOST_WORK) throw new Error('The patterns for what to leave out take too long to compare with all files.');
    return fits(list, name, isStar, isLetter);
  };
  /** The last rule that means this very path, or -1. */
  const last = (names, isFolder) => {
    for (let i = rules.length - 1; i >= 0; i--) if ((isFolder || !rules[i].isFolder) && isMeant(rules[i], names)) return i;
    return -1;
  };
  const above = (p) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
  const known = new Map([['', -1]]); // folder -> the rule that decides about it
  const ruleOf = (p, isFolder) => {
    const outer = ofFolder(above(p));
    if (!isChoice && outer >= 0 && !rules[outer].not) return outer;
    return Math.max(isChoice ? outer : -1, last(p.split('/'), isFolder));
  };
  const ofFolder = (dir) => {
    if (!known.has(dir)) known.set(dir, ruleOf(dir, true));
    return known.get(dir);
  };
  return (file) => {
    const rule = rules[ruleOf(file, false)];
    return rule !== undefined && !rule.not;
  };
}
