// What a node uses and is used by, at its own scale: folders are compared with other areas, files
// with files, symbols with symbols. Pure functions over the graph; the panel and map both use them.
import { TEST, fileOf, filesIn, siblings, within } from './graph.js';

/** Is this node on the map right now, or in a class of files that is switched off? */
export function isShown(n, root) {
  const f = fileOf(n);
  return f.type === 'file' ? f.parent !== null : within(f, root);
}

/** @returns {{ out: [node, count][], in: [node, count][], subs: node[], bases: node[], hidden: number }} most used first */
export function relationsOf(graph, root, n) {
  const out = new Map();
  const inn = new Map();
  let hidden = 0;
  const add = (m, node, count) => m.set(node, (m.get(node) || 0) + count);

  if (n.type === 'sym') {
    // A class or interface answers for its members too.
    const own = new Set([n, ...n.file.syms.filter((s) => s.up === n.id)]);
    for (const s of own) {
      for (const [t, count] of s.out) if (!own.has(t) && isShown(t, root)) add(out, t, count);
      for (const [t, count] of s.in) {
        if (own.has(t)) continue;
        if (isShown(t, root)) add(inn, t, count);
        else hidden++;
      }
    }
  } else if (n.type === 'file') {
    for (const [a, b, count] of graph.fileEdges) {
      if (a === n && b.parent) add(out, b, count);
      if (b !== n) continue;
      if (a.parent) add(inn, a, count);
      else hidden++;
    }
  } else {
    for (const [a, b, count] of graph.fileEdges) {
      if (!a.parent || !b.parent) continue;
      const from = within(a, n);
      const to = within(b, n);
      if (from && !to) add(out, areaOf(b, n), count);
      if (to && !from) add(inn, areaOf(a, n), count);
    }
  }
  const sorted = (m) => [...m].sort((a, b) => b[1] - a[1]);
  const kin = (list) => (list || []).filter((s) => isShown(s, root));
  return { out: sorted(out), in: sorted(inn), subs: kin(n.subs), bases: kin(n.bases), hidden };
}

/** The box that stands for a file when seen from folder n: its coloured area, or a sibling of n. */
function areaOf(f, n) {
  const area = f.region;
  if (area !== n.region && !within(n, area) && !within(area, n)) return area;
  return siblings(n, f)[1];
}

/** Symbols of a folder that code outside it uses, most used first. */
export function publicFace(folder) {
  const files = new Set(filesIn(folder));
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

/** Areas ranked by how many other areas use them. */
export function mostLeanedOn(graph) {
  const users = new Map();
  for (const [a, b] of graph.fileEdges) {
    if (!a.region || !b.region || a.region === b.region || a.cls === TEST) continue;
    if (!users.has(b.region)) users.set(b.region, new Set());
    users.get(b.region).add(a.region);
  }
  return [...users].map(([r, s]) => [r, s.size]).sort((a, b) => b[1] - a[1] || b[0].weight - a[0].weight);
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

export function entryPoints(graph) {
  const size = (s) => (s.file.parent ? s.file.parent.lines : 0);
  return graph.syms
    .filter((s) => s.name === 'main' && s.kind === 'func' && s.file.cls === 0 && s.file.lang !== 'bash')
    .sort((a, b) => size(b) - size(a));
}
