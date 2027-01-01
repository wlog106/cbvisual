// Ranking for the search box: exact beats prefix beats word start beats anywhere beats scattered. And search in the text.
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
  if (!line)
    for (const d of dirsIn(root)) {
      // servlet/src/com/google/inject/servlet is called servlet, and may be looked for by any part of that.
      const way = d.parent?.path ? d.path.slice(d.parent.path.length + 1) : d.path;
      const isShort = words.length === 1 && d.name.toLowerCase().includes(words[0]);
      add(d, pathed ? d.path : isShort ? d.name : way, d.path, 14);
    }
  for (const f of graph.files) {
    // README is what people type for README.md; of several with one name the largest is meant.
    const isNamed = words.length === 1 && f.name.replace(/\.[^.]+$/, '').toLowerCase() === words[0];
    const size = Math.min(6, Math.log2(1 + f.lines) / 2);
    const depth = Math.min(4, f.path.split('/').length - 1); // the README of the whole before that of a part
    add(f, pathed ? f.path : f.name, f.path, (f.cls ? -17 : 8) + (isNamed ? 50 - depth * 2 : 0) + size);
  }
  if (!pathed && !line) {
    for (const s of graph.syms) {
      if (s.parts?.indexOf(s) > 0) continue; // the first part stands for the class
      const known = Math.min(15, Math.log2(1 + s.weight) * 2);
      const name = dotted ? `${s.file.dir.slice(s.file.dir.lastIndexOf('/') + 1)}.${fullName(s)}` : s.name;
      add(s, name, s.file.path, known - (s.file.cls ? 25 : 0) - (s.kind === 'proto' ? 30 : 0));
    }
  }
  const isLoose = !solid.length;
  const found = (isLoose ? scattered : solid).sort((a, b) => b[1] - a[1]).map(([node]) => node);
  if (!line) return found.slice(0, limit).map((node) => ({ node, line: null, isLoose }));
  return found
    .filter((f) => line >= 1 && line <= f.lines)
    .slice(0, limit)
    .map((node) => ({ node, line: line - 1, isLoose }));
}

export const LEAST_TEXT = 3; // letters: less than that is everywhere
const MOST = 5000; // lines, after which nobody counts
const AROUND = 24; // letters shown before a hit

/**
 * Lines that hold the query, whatever its capitals: code first, then the order of the files. "In quotes" means only this.
 * @returns {{ hits: { node, line, before, hit, after }[], lines: number, files: number, isAll: boolean }}
 */
export function searchText(graph, query, limit = 8) {
  const text = query.trim().replace(/^"(.*?)"?$/s, '$1');
  const out = { hits: [], lines: 0, files: 0, isAll: true };
  if (text.length < LEAST_TEXT) return out;
  const shape = new RegExp(text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), 'gi');
  for (const f of graph.files.toSorted((a, b) => a.cls - b.cls || a.id - b.id)) {
    const { src } = f;
    let line = 0;
    let from = 0; // where that line begins
    let last = -1;
    shape.lastIndex = 0;
    for (let m = shape.exec(src); m; m = shape.exec(src)) {
      for (let end = src.indexOf('\n', from); end !== -1 && end < m.index; end = src.indexOf('\n', from)) {
        line++;
        from = end + 1;
      }
      if (line === last) continue;
      if (last < 0) out.files++;
      last = line;
      out.lines++;
      if (out.hits.length < limit) out.hits.push({ node: f, line, ...cutAround(src, from, m.index, m[0]) });
      if (out.lines >= MOST) return { ...out, isAll: false };
    }
  }
  return out;
}
function cutAround(src, from, at, hit) {
  const end = src.indexOf('\n', at + hit.length);
  const before = src.slice(from, at).trimStart();
  return {
    before: before.length > AROUND ? `…${before.slice(-AROUND)}` : before,
    hit,
    after: src.slice(at + hit.length, Math.min(end < 0 ? src.length : end, at + hit.length + 160)),
  };
}
