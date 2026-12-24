// Ranking for the search box: exact beats prefix beats word start beats anywhere beats scattered.
import { dirsIn } from './graph.js';
import { fullName } from './symbols.js';

/** Higher is better; below zero means no match. `p` is lower case. */
export function score(s, p) {
  const l = s.toLowerCase();
  const at = l.indexOf(p);
  if (at >= 0) {
    const word = at > 0 && (/[^a-z0-9]/i.test(s[at - 1]) || (s[at] !== l[at] && s[at - 1] === l[at - 1]));
    return 100 - (s.length - p.length) * 0.6 + (l === p ? 60 : 0) + (at === 0 ? 40 : word ? 22 : 0);
  }
  let matched = 0;
  let run = 0;
  let longest = 0;
  for (let i = 0; i < l.length && matched < p.length; i++) {
    if (l[i] === p[matched]) {
      matched++;
      longest = Math.max(longest, ++run);
    } else run = 0;
  }
  return matched === p.length ? Math.max(0, 10 + longest * 5 - s.length * 0.5) : -1;
}

/**
 * Nodes that match, best first, as { node, line }. `leaky bucket` is two words that must both occur
 * in the name or the path, `config.Load` may be a package and a name, `bucket.go:65` is a line.
 */
export function search(graph, root, query, limit = 40) {
  const [, text, line] = /^(.*?)(?::(\d+))?$/s.exec(query.trim()) || [];
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const solid = [];
  const scattered = []; // the letters occur, but not together: only when nothing else matches
  const add = (node, name, path, bonus) => {
    const low = name.toLowerCase();
    if (words.length === 1) {
      const v = score(name, words[0]);
      if (v >= 0) (low.includes(words[0]) ? solid : scattered).push([node, v + bonus]);
      return;
    }
    const where = path.toLowerCase();
    if (!words.some((w) => low.includes(w)) || !words.every((w) => low.includes(w) || where.includes(w))) return;
    const v = words.reduce((sum, w) => sum + (low.includes(w) ? score(name, w) : 10), 0) / words.length;
    solid.push([node, v + bonus]);
  };
  const pathed = words[0].includes('/');
  const dotted = words[0].includes('.');
  if (!line) for (const d of dirsIn(root)) add(d, pathed ? d.path : d.name, d.path, 14);
  for (const f of graph.files) add(f, pathed ? f.path : f.name, f.path, f.cls ? -17 : 8);
  if (!pathed && !line) {
    for (const s of graph.syms) {
      if (s.parts?.indexOf(s) > 0) continue; // the first part stands for the class
      const known = Math.min(15, Math.log2(1 + s.weight) * 2);
      const name = dotted ? `${s.file.dir.slice(s.file.dir.lastIndexOf('/') + 1)}.${fullName(s)}` : s.name;
      add(s, name, s.file.path, known - (s.file.cls ? 25 : 0) - (s.kind === 'proto' ? 30 : 0));
    }
  }
  const found = (solid.length ? solid : scattered).sort((a, b) => b[1] - a[1]).map(([node]) => node);
  if (!line) return found.slice(0, limit).map((node) => ({ node, line: null }));
  return found
    .filter((f) => line >= 1 && line <= f.lines)
    .slice(0, limit)
    .map((node) => ({ node, line: line - 1 }));
}
