// Ranking for the search box: exact beats prefix beats word start beats anywhere beats scattered.
import { dirsIn } from './graph.js';

export function fullName(s) {
  return s.recv ? `${s.recv}.${s.name}` : s.name;
}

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

export function search(graph, root, query, limit = 40) {
  const p = query.trim().toLowerCase();
  if (!p) return [];
  const hits = [];
  const add = (node, text, bonus) => {
    const v = score(text, p);
    if (v >= 0) hits.push([node, v + bonus]);
  };
  const byPath = p.includes('/');
  const byOwner = p.includes('.');
  for (const d of dirsIn(root)) add(d, byPath ? d.path : d.name, 14);
  for (const f of graph.files) add(f, byPath ? f.path : f.name, f.cls ? -17 : 8);
  if (!byPath) {
    for (const s of graph.syms) {
      const known = Math.min(15, Math.log2(1 + s.weight) * 2);
      add(s, byOwner ? fullName(s) : s.name, known - (s.file.cls ? 25 : 0) - (s.kind === 'proto' ? 30 : 0));
    }
  }
  return hits
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([node]) => node);
}
