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
/** [a-z], [!abc], []x] and [a\]]: a bracket counts as a letter when it comes first or after a \. */
function setAt(word, start) {
  let i = start + 1;
  const not = /[!^]/.test(word[i]);
  if (not) i++;
  const letters = [];
  for (const first = i; i < word.length; i++) {
    if (word[i] === ']' && i > first) return { not, set: letters, end: i };
    if (word[i] === '\\') i++;
    letters.push(word[i]);
  }
  return null; // never closed: a bracket like any other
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
const isLetter = (p, c) => p === c || p.any === true || (p.set !== undefined && inSet(p.set, c) !== p.not);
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
const isWord = ({ list, end, isPlain }, name) =>
  isPlain ? end === name : name.endsWith(end) && fits(list, name, isStar, isLetter);

/** Lines of a file in the manner of .gitignore. */
export const patternsIn = (text) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l && !l.startsWith('#'));

/** A test for paths: a pattern means what it names and all that is inside. The last one that fits decides. */
export function matcher(patterns) {
  const rules = patterns.map(parse);
  const isMeant = ({ words, isInside }, names) => {
    if (words.length === 2 && words[0] === ANYWHERE && !isInside) return isWord(words[1], names.at(-1)); // most are like this
    return fits(isInside ? words.slice(0, -1) : words, isInside ? names.slice(0, -1) : names, (w) => w === ANYWHERE, isWord);
  };
  /** The last rule from `least` on that means this very path, or -1. */
  const last = (names, isFolder, least) => {
    for (let i = rules.length - 1; i > least; i--) if ((isFolder || !rules[i].isFolder) && isMeant(rules[i], names)) return i;
    return least;
  };
  const known = new Map([['', -1]]); // folder -> the last rule that means it or a folder around it
  const ofFolder = (dir) => {
    if (!known.has(dir)) known.set(dir, last(dir.split('/'), true, ofFolder(dir.slice(0, Math.max(0, dir.lastIndexOf('/'))))));
    return known.get(dir);
  };
  return (file) => {
    const rule = rules[last(file.split('/'), false, ofFolder(file.slice(0, Math.max(0, file.lastIndexOf('/')))))];
    return rule !== undefined && !rule.not;
  };
}
