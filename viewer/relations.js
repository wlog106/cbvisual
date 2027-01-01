// What a node uses and is used by, at its own scale: folders are compared with other areas, files
// with files, symbols with symbols. Pure functions over the graph; the panel and map both use them.
import { CLASS_NAME, CODE, TEST, fileOf, filesIn, holds, siblings, withMembers, within } from './graph.js';
import { isFunction } from './symbols.js';

/** Is this node on the map right now, or in a class of files that is switched off? */
export function isShown(n, root) {
  return within(fileOf(n), root); // also not when it belongs to an older map
}

/**
 * @returns {{ out: [node, count][], in: [node, count][], subs: node[], bases: node[], hidden: number[], away: number[] }}
 * most used first; `hidden` counts users that are not on the map, `away` what it uses there, by class of file */
export function relationsOf(graph, root, n) {
  const out = new Map();
  const inn = new Map();
  const [hidden, away] = [0, 0].map(() => CLASS_NAME.map(() => new Set()));
  const add = (m, node, count) => m.set(node, (m.get(node) || 0) + count);

  if (n.type === 'sym') {
    // A class or interface answers for its members too.
    const own = new Set(withMembers(n));
    for (const s of own) {
      for (const [t, count] of s.out) {
        if (own.has(t)) continue;
        if (isShown(t, root)) add(out, t, count);
        else away[fileOf(t).cls].add(t);
      }
      for (const [t, count] of s.in) {
        if (own.has(t)) continue;
        if (isShown(t, root)) add(inn, t, count);
        else hidden[fileOf(t).cls].add(t);
      }
    }
  } else if (n.type === 'file') {
    for (const [a, b, count] of graph.fileEdges) {
      if (a === n && b.parent) add(out, b, count);
      else if (a === n) away[b.cls].add(b);
      if (b !== n) continue;
      if (a.parent) add(inn, a, count);
      else hidden[a.cls].add(a);
    }
  } else {
    for (const [a, b, count] of graph.fileEdges) {
      if (!a.parent && within(b, n) && !a.path.startsWith(`${n.path}/`)) hidden[a.cls].add(a);
      if (!b.parent && within(a, n) && !b.path.startsWith(`${n.path}/`)) away[b.cls].add(b);
      if (!a.parent || !b.parent) continue;
      const from = within(a, n);
      const to = within(b, n);
      if (from && !to) add(out, areaOf(b, n), count);
      if (to && !from) add(inn, areaOf(a, n), count);
    }
  }
  const sorted = (m) => [...m].sort((a, b) => b[1] - a[1]);
  const whole = n.parts?.[0] || n;
  const kin = (list) => (list || []).filter((s) => isShown(s, root));
  const [users, used] = [hidden, away].map((sets) => sets.map((s) => s.size));
  return { out: sorted(out), in: sorted(inn), subs: kin(whole.subs), bases: kin(whole.bases), hidden: users, away: used };
}

/** The box that stands for a file when seen from folder n: its coloured area, or a sibling of n. */
function areaOf(f, n) {
  const area = f.region;
  if (area !== n.region && !within(n, area) && !within(area, n)) return area;
  return siblings(n, f)[1];
}

/** The files of a node, and every file on the map that uses it or that it uses. */
export function neighbourhood(graph, n) {
  const files = new Set(n.type === 'sym' ? [n.file] : filesIn(n));
  const near = new Set(files);
  if (n.type === 'sym') {
    const { out, in: users, subs, bases } = relationsOf(graph, topOf(n.file), n);
    for (const x of [...out.map((e) => e[0]), ...users.map((e) => e[0]), ...subs, ...bases]) near.add(fileOf(x));
    return near;
  }
  for (const [a, b] of graph.fileEdges) {
    if (!a.parent || !b.parent) continue;
    if (files.has(a)) near.add(b);
    if (files.has(b)) near.add(a);
  }
  return near;
}

function topOf(n) {
  while (n.parent) n = n.parent;
  return n;
}

/** Symbols of a folder that code outside it uses, most used first. */
export function publicFace(folder) {
  const files = new Set(filesIn(folder)); // of a file: itself
  const face = [];
  for (const f of files) {
    if (f.cls === TEST) continue;
    for (const s of f.syms) {
      let count = 0;
      for (const [user, n] of s.in) {
        const uf = fileOf(user);
        if (uf.parent && !files.has(uf)) count += n;
      }
      if (count) face.push([s, count]);
    }
  }
  return face.sort((a, b) => b[1] - a[1]);
}

/**
 * How far a change to n may be felt: who uses it through others, not counting tests nor those that use it directly.
 * @returns {{ others: number, folders: number }} `folders` counts those of all users
 */
export function reachOf(graph, root, n) {
  const own = n.type === 'sym' ? withMembers(n) : filesIn(n).flatMap((f) => [f, ...f.syms]);
  const seen = new Map([...own].map((x) => [x, 0]));
  const places = new Set();
  let others = 0;
  for (const [x, way] of seen) {
    // Whoever calls a method of an interface may well end up in what implements it. Who uses a class does not use its heirs.
    for (const user of [...x.in.map(([u]) => u), ...(isFunction(x) ? x.bases : [])]) {
      const f = fileOf(user);
      if (seen.has(user) || f.cls === TEST || !isShown(user, root)) continue;
      seen.set(user, way + 1);
      places.add(f.dir);
      if (way > 0) others++;
    }
  }
  return { others, folders: places.size };
}

/** What a folder or file is for, in a few words: { doc } as it says itself, or { names } that others use, or null. */
export function purposeOf(n) {
  const said = n.doc && (/^.{12,}?(?<!\s\p{Lu})[.!?。](?=\s|$)/su.exec(n.doc)?.[0] || n.doc).replace(/\s+/g, ' ');
  if (said) return { doc: said };
  const plain = (name) =>
    name
      .replace(/\.\w+$/, '')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .toLowerCase();
  const offered = publicFace(n)
    .map(([s]) => s)
    .filter((s) => s.up < 0 && s.kind !== 'proto');
  const names = [...new Set(offered.map((s) => s.name))].slice(0, 3);
  return names.length > 1 || (names.length && plain(names[0]) !== plain(n.name)) ? { names } : null;
}

/**
 * Areas ranked by how many folders of code use them, whatever is switched on. Where the code lies in
 * a handful of folders that says nothing, and files are counted instead.
 * @returns {{ areas: [node, count][], byFile: boolean }}
 */
export function mostLeanedOn(graph) {
  const users = new Map(); // area -> files that use it
  for (const [a, b] of graph.fileEdges) {
    if (!b.region || b.region === a.region || a.cls !== CODE) continue;
    if (!users.has(b.region)) users.set(b.region, new Set());
    users.get(b.region).add(a);
  }
  const ranked = (size) =>
    [...users].map(([r, files]) => [r, size(files)]).sort((a, b) => b[1] - a[1] || b[0].weight - a[0].weight);
  const byFolder = ranked((files) => new Set([...files].map((f) => f.dir)).size);
  const isFew = new Set(graph.files.filter((f) => f.cls === CODE).map((f) => f.dir)).size < 6;
  const byFile = isFew || (byFolder[0]?.[1] ?? 0) < 5;
  return { areas: byFile ? ranked((files) => files.size) : byFolder, byFile };
}

/**
 * What an arrow from a to b stands for: the things of b that are used, and who in a uses them.
 * @returns {{ total: number, targets: [node, count][], users: [node, target, count][] }}
 */
export function between(graph, a, b) {
  const inside = a.type === 'sym' ? withMembers(a) : filesIn(a).flatMap((f) => [f, ...f.syms]);
  const targets = new Map();
  const users = [];
  let total = 0;
  for (const user of inside) {
    for (const [t, count] of user.out) {
      if (!holds(b, t) || holds(a, t)) continue;
      total += count;
      targets.set(t, (targets.get(t) || 0) + count);
      users.push([user, t, count]);
    }
  }
  return { total, targets: [...targets].sort((x, y) => y[1] - x[1]), users: users.sort((x, y) => y[2] - x[2]) };
}

/** Third-party packages imported below a node, most imported first. */
export function librariesOf(n) {
  const total = new Map();
  for (const f of filesIn(n)) {
    if (f.cls === TEST) continue;
    for (const [name, count] of Object.entries(f.ext)) {
      if (!name.startsWith('std/')) total.set(name, (total.get(name) || 0) + count);
    }
  }
  return [...total].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** The files below a node that import this package, the ones that name it most first. */
export function importersOf(n, name) {
  const files = filesIn(n).filter((f) => f.cls !== TEST && f.ext[name]);
  return files.sort((a, b) => b.ext[name] - a.ext[name] || a.id - b.id);
}

const WAYS = 40; // programs whose way through the code is looked at; a repository can have hundreds
/**
 * Where a program starts: what the repository itself says, and every main function. Those from which the most code is
 * reached come first: beside the program there is often a file that can be run to try it out. Then what a library gives to
 * those who import it, the most used first: the one that reaches the most would be the outermost of its wrappers.
 */
export function entryPoints(graph) {
  if (graph.entries) return graph.entries;
  const size = (n) => (fileOf(n).parent ? fileOf(n).parent.lines : 0);
  const mains = graph.syms.filter((s) => s.name === 'main' && s.kind === 'func' && s.file.cls === CODE && s.file.lang !== 'bash');
  const named = graph.files.filter((f) => f.entry && f.cls === CODE);
  const said = new Set(named);
  const all = [...named, ...mains.filter((s) => !said.has(s.file))];
  const bySize = all.toSorted((a, b) => isAside(a) - isAside(b) || size(b) - size(a));
  const reach = new Map(bySize.slice(0, WAYS).map((n) => [n, filesFrom(n)]));
  const users = new Map();
  for (const [, b] of graph.fileEdges) users.set(b, (users.get(b) || 0) + 1);
  const level = (n) => n.entry || RUNS; // a main function
  const score = (n) => (level(n) === LIBRARY ? users : reach).get(n) ?? 0;
  return (graph.entries = bySize.sort(
    (a, b) => isAside(a) - isAside(b) || level(b) - level(a) || score(b) - score(a) || size(b) - size(a),
  ));
}
const [LIBRARY, RUNS] = [1, 2];
export const SAID = 3;
const EXAMPLE = /(^|\/)([\w.-]*[-_.])?(examples?|samples?|demos?|bench(marks?)?|docs?|perf([-_][\w-]*)?)\//i;
const TOOLING = /^x?tasks?\/|(^|\/)(tools?|scripts?|build|ci|hack|extra)\//i;
/** Is it a tool or an example, and not what the project is for? */
export function isAside(n) {
  const path = n.type === 'dir' ? `${n.path}/` : fileOf(n).path;
  return EXAMPLE.test(path) || (fileOf(n).entry !== SAID && TOOLING.test(path));
}
/** How many files of code are reached from a file or function, through whatever is used on the way. */
export function filesFrom(n) {
  const seen = new Set(n.type === 'sym' ? [n] : [n, ...n.syms]);
  const files = new Set();
  for (const x of seen)
    for (const [t] of x.out) {
      const f = fileOf(t);
      if (f.cls !== CODE) continue;
      files.add(f);
      seen.add(t);
      for (const s of t.subs || []) seen.add(s);
    }
  return files.size;
}

const INTO_ONE = 3;
/**
 * The first links of a list, heaviest first, but no more than a few into the same box: that everything uses tmux.h
 * is said with three arrows, and eight of them say nothing about the rest. Only when there is nothing else, more.
 * `fits` is asked of as few links as possible, as this is done for every frame.
 */
export function spreadOut(links, limit, { isSpread = true, fits = () => true } = {}) {
  const into = new Map();
  const [first, left] = [[], []];
  for (const link of links) {
    if (first.length >= limit) break;
    if (!fits(link)) continue;
    const n = into.get(link[1]) || 0;
    into.set(link[1], n + 1);
    (n < INTO_ONE || !isSpread ? first : left).push(link);
  }
  return [...first, ...left.slice(0, Math.max(0, limit - first.length))].sort((a, b) => b[2] - a[2]);
}
