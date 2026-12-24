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
    const end = c === '[' ? word.indexOf(']', i + 2) : -1;
    if (c === '\\' && i + 1 < word.length) out.push(word[++i]);
    else if (c === '*') out.push({ many: true });
    else if (c === '?') out.push({ any: true });
    else if (end !== -1) {
      const not = /[!^]/.test(word[i + 1]);
      out.push({ not, set: word.slice(i + (not ? 2 : 1), end) });
      i = end;
    } else out.push(c);
  }
  return out;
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
const isWord = (word, name) => fits(word, name, isStar, isLetter);
const ANYWHERE = '**';

function parse(line) {
  const not = line.startsWith('!');
  const text = line.slice(not ? 1 : 0).replace(/^\.\//, '');
  const isFolder = text.endsWith('/');
  const words = text.split('/').filter(Boolean);
  // A name alone means that name in any folder; with a slash before or in it, it counts from the top.
  if (!text.replace(/\/+$/, '').includes('/')) words.unshift(ANYWHERE);
  return { not, isFolder, words: words.map((w) => (w === ANYWHERE ? w : parts(w))) };
}

/** Lines of a file in the manner of .gitignore. */
export const patternsIn = (text) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

/** A test for paths: a pattern means what it names and all that is inside. The last one that fits decides. */
export function matcher(patterns) {
  const rules = patterns.map(parse).filter((r) => r.words.length);
  const isMeant = ({ words, isFolder }, names) => {
    for (let n = isFolder ? names.length - 1 : names.length; n > 0; n--)
      if (fits(words, names.slice(0, n), (w) => w === ANYWHERE, isWord)) return true;
    return false;
  };
  return (file) => {
    const names = file.split('/');
    const rule = rules.findLast((r) => isMeant(r, names));
    return rule !== undefined && !rule.not;
  };
}
