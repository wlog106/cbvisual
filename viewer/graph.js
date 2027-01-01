// The code graph: a tree (folders > files > symbols) plus counted references between files.

export const CLASS_NAME = ['code', 'test', 'generated', 'docs', 'vendor'];
export const CODE = 0;
export const TEST = 1;
export const GENERATED = 2;
const VENDOR = 4; // written by others, and kept here

const PAIR = 1 << 20; // two file ids packed into one map key

export class Graph {
  constructor(model) {
    this.model = model;
    const S = model.syms;
    this.files = model.files.map((f, id) => {
      const slash = f.p.lastIndexOf('/');
      return {
        type: 'file',
        id,
        name: f.p.slice(slash + 1),
        path: f.p,
        dir: slash < 0 ? '' : f.p.slice(0, slash),
        lang: model.langs[f.l],
        cls: f.c,
        doc: f.d || '',
        entry: f.e || 0, // 3: the project says that it starts here, 2: the file can be run, 1: what those get who import it
        ext: f.x || {},
        history: f.h || null, // [days since its last change, or -1 if that is not known; commits]
        src: f.s,
        lines: countLines(f.s),
        syms: [],
        in: [],
        out: [],
        parent: null,
        region: null,
      };
    });
    this.syms = S.n.map((name, id) => ({
      type: 'sym',
      id,
      name,
      kind: model.kinds[S.k[id]],
      file: this.files[S.f[id]],
      l0: S.a[id],
      l1: S.b[id],
      line: S.l[id],
      col: S.c[id],
      up: S.p[id],
      recv: S.o[id] || '',
      in: [],
      out: [],
      subs: [], // what implements or extends it
      bases: [], // what it implements or extends
      weight: 0,
      parts: null, // of a class that is written in several files: all of them, the main one first
    }));
    for (const ids of model.parts || []) {
      const parts = ids.map((id) => this.syms[id]);
      for (const s of parts) s.parts = parts;
    }
    for (const s of this.syms) s.file.syms.push(s);
    this.readChanges(model.changes);
    this.readReferences(model);
    for (let i = 0; i < model.kin.length; i += 2) {
      const sub = this.syms[model.kin[i]];
      const base = this.syms[model.kin[i + 1]];
      sub.bases.push(base);
      base.subs.push(sub);
    }
  }

  /** Lines that differ from an earlier revision, when the map was made with --since. */
  readChanges(changes) {
    this.changes = changes || null;
    for (const f of this.files) {
      f.changed = changes?.lines[f.id] || null;
      f.changedLines = f.changed ? f.changed.reduce((t, [a, b]) => t + b - a + 1, 0) : 0;
    }
    for (const s of this.syms) s.changed = Boolean(s.file.changed?.some(([a, b]) => a <= s.l1 && b >= s.l0));
  }

  /** Decode every reference once: per symbol, and summed per pair of files. */
  readReferences(model) {
    const pair = new Map();
    const users = new Map(); // target -> Map(user -> count)
    for (const f of this.files) {
      const r = model.files[f.id].r;
      const n = r.length / 4;
      f.refAt = new Int32Array(n);
      f.refLen = new Uint16Array(n);
      f.refTo = new Int32Array(n);
      f.refFrom = new Int32Array(n); // the symbol it stands in, or -1
      let at = 0;
      for (let i = 0; i < n; i++) {
        at += r[i * 4];
        const to = r[i * 4 + 2];
        const from = r[i * 4 + 3];
        f.refAt[i] = at;
        f.refLen[i] = r[i * 4 + 1];
        f.refTo[i] = to;
        f.refFrom[i] = from;
        const target = this.target(to);
        const user = from >= 0 ? this.syms[from] : f;
        const tf = fileOf(target);
        if (tf !== f) pair.set(f.id * PAIR + tf.id, (pair.get(f.id * PAIR + tf.id) || 0) + 1);
        if (user === target) continue;
        let m = users.get(target);
        if (!m) users.set(target, (m = new Map()));
        m.set(user, (m.get(user) || 0) + 1);
      }
    }
    for (const [target, m] of users) {
      for (const [user, n] of m) {
        target.in.push([user, n]);
        user.out.push([target, n]);
        if (target.type === 'sym') target.weight += n;
      }
    }
    this.fileEdges = [...pair].map(([k, n]) => [this.files[Math.floor(k / PAIR)], this.files[k % PAIR], n]);
  }

  /** A reference points at a symbol id, or at ~fileId for a whole file. */
  target(to) {
    return to >= 0 ? this.syms[to] : this.files[-to - 1];
  }

  /** Folder tree of the classes switched on, or of the `only` files given. */
  tree(show, only = null) {
    const root = newDir(this.model.name, '', null);
    const dirs = new Map([['', root]]);
    const dirAt = (path) => {
      if (dirs.has(path)) return dirs.get(path);
      const cut = path.lastIndexOf('/');
      const up = dirAt(cut < 0 ? '' : path.slice(0, cut));
      const d = newDir(path.slice(cut + 1), path, up);
      up.kids.push(d);
      dirs.set(path, d);
      return d;
    };
    for (const f of this.files) {
      f.parent = null;
      f.region = null;
      if (only ? !only.has(f) : !show[f.cls]) continue;
      f.parent = dirAt(f.dir);
      f.parent.kids.push(f);
    }
    joinChains(root); // src/main/java becomes one folder
    findNames(root, usualEnding(this.files));
    this.total(root);
    for (const [a, b, n] of this.fileEdges) {
      if (!a.parent || !b.parent) continue;
      const [x, y] = siblings(a, b);
      if (x === y) continue;
      addTo(x.parent.edges, x, y, n);
      // Tests and docs take no part in the order, so switching them on does not reshuffle the code.
      if (isProgram(a) && isProgram(b)) addTo(x.parent.order, x, y, n);
    }
    root.fileEdges = this.fileEdges;
    return root;
  }

  total(d) {
    d.doc = Object.hasOwn(this.model.dirDocs, d.path) ? this.model.dirDocs[d.path] : '';
    for (const k of d.kids) {
      if (k.type === 'dir') this.total(k);
      d.lines += k.lines;
      d.count += k.type === 'dir' ? k.count : 1;
    }
  }
}

function newDir(name, path, parent) {
  return {
    type: 'dir',
    name,
    path,
    kids: [],
    parent,
    region: null,
    lines: 0,
    count: 0,
    edges: new Map(),
    order: new Map(),
    links: [],
  };
}

function joinChains(d) {
  for (let i = 0; i < d.kids.length; i++) {
    let k = d.kids[i];
    while (k.type === 'dir' && k.kids.length === 1 && k.kids[0].type === 'dir') {
      const only = k.kids[0];
      only.name = `${k.name}/${only.name}`; // the whole of it, until the last is found
      only.parent = d;
      d.kids[i] = k = only;
    }
    if (k.type !== 'dir') continue;
    k.name = shortOf(k.name);
    joinChains(k);
  }
}
/**
 * cli/src is cli, and servlet/src/com/google/inject/servlet is servlet: what comes after src is the habit of a language.
 * Of a long way without that, src/main/java/com/google/gson, the ends are enough. The panel has all of it.
 */
function shortOf(way) {
  const parts = way.split('/');
  const at = parts.indexOf('src');
  if (at > 0) return parts.slice(0, at).join('/');
  return parts.length > 3 ? `${parts[0]}/…/${parts.at(-1)}` : way;
}

/** Siblings that begin alike are told apart by the rest: notification-http, -email, -file. */
function findNames(d, ending) {
  const names = namesOf(
    d.kids.map((k) => k.name),
    ending,
  );
  for (const k of d.kids) {
    k.names = names.get(k.name);
    // src/…/servlet is cut already. Where there is no room for it, its end says more than its start.
    const end = k.name.includes('/…/') && k.name.split('/').pop();
    if (end && !d.kids.some((x) => x !== k && x.name.split('/').pop() === end)) k.names = [...k.names, end];
    if (k.type === 'dir') findNames(k, ending);
  }
}
/** The ending that nearly all code files have. It tells nothing, so it is the first to go where there is little room. */
function usualEnding(files) {
  const count = new Map();
  const code = files.filter((f) => f.cls === 0);
  for (const f of code) {
    const ending = /.(\.\w+)$/.exec(f.name)?.[1];
    if (ending) count.set(ending, (count.get(ending) || 0) + 1);
  }
  const [most] = [...count].sort((a, b) => b[1] - a[1]);
  return most && most[1] > code.length * 0.8 ? most[0] : null;
}
/** For each name its shorter versions, itself first: without the usual ending, then without what it shares with others. */
export function namesOf(names, ending = null) {
  const bare = (s) => (ending && s.endsWith(ending) && s.length > ending.length + 1 ? s.slice(0, -ending.length) : s);
  return new Map([...tailsOf(names)].map(([name, tails]) => [name, [...new Set([name, ...tails].flatMap((s) => [s, bare(s)]))]]));
}

/** For each name what is left of it without the words it shares with others, from the longest rest to the shortest. */
export function tailsOf(names) {
  const cuts = new Map();
  const shared = new Map();
  const ends = new Map(); // how many names end in this: Breaker is no name for AsyncBreaker beside FastBreaker
  const restOf = (name, i) => name.slice(i).replace(/^[._-]+/, '');
  for (const name of new Set(names)) {
    const at = [...name.matchAll(/(?<=.)[-_](?=.)|\.(?=[A-Z])|(?<=[a-z\d])(?=[A-Z])/g)].map((m) => m.index).filter((i) => i > 3);
    cuts.set(name, at);
    for (const i of new Set([0, ...at])) ends.set(restOf(name, i), (ends.get(restOf(name, i)) || 0) + 1);
    for (const i of at) shared.set(name.slice(0, i), (shared.get(name.slice(0, i)) || 0) + 1);
  }
  const rest = ([name, at]) => [
    name,
    at.filter((i) => shared.get(name.slice(0, i)) > 2 && ends.get(restOf(name, i)) === 1).map((i) => `…${restOf(name, i)}`),
  ];
  return new Map([...cuts].map(rest));
}

function countLines(s) {
  let n = 1;
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n++;
  return n;
}

/** Code, whoever or whatever wrote it, as opposed to tests and docs. */
export function isProgram(f) {
  return f.cls === CODE || f.cls === GENERATED || f.cls === VENDOR;
}

export function fileOf(n) {
  return n.type === 'sym' ? n.file : n;
}

function depthOf(n) {
  let d = 0;
  for (let p = n.parent; p; p = p.parent) d++;
  return d;
}

/** The children of the lowest common folder that hold a and b. */
export function siblings(a, b) {
  let da = depthOf(a);
  let db = depthOf(b);
  for (; da > db; da--) a = a.parent;
  for (; db > da; db--) b = b.parent;
  while (a !== b && a.parent !== b.parent) {
    a = a.parent;
    b = b.parent;
  }
  return [a, b];
}

export function within(n, box) {
  for (; n; n = n.parent) if (n === box) return true;
  return false;
}

/** Every file below a folder, or the file itself. */
export function filesIn(d) {
  return d.type === 'file' ? [d] : d.kids.flatMap(filesIn);
}

/** Is x this very thing, or part of it? */
export function holds(n, x) {
  if (n.type === 'sym') return (n.parts || [n]).some((p) => x === p || (x.type === 'sym' && x.up === p.id));
  return within(fileOf(x), n);
}

/** A symbol and what is in it. A class may stand in several files, and is all of them. */
export function withMembers(s) {
  return (s.parts || [s]).flatMap((p) => [p, ...p.file.syms.filter((x) => x.up === p.id)]);
}

export function dirsIn(d) {
  return d.kids.flatMap((k) => (k.type === 'dir' ? [k, ...dirsIn(k)] : []));
}

/**
 * Order siblings so that users come before what they use, breaking as little weight as possible
 * when there are cycles. `edges` is a Map of Maps: user -> used -> count.
 */
export function arrange(kids, edges) {
  const index = new Map(kids.map((k, i) => [k, i]));
  const out = kids.map(() => new Map());
  const inn = kids.map(() => new Map());
  for (const [a, m] of edges) {
    for (const [b, w] of m) {
      out[index.get(a)].set(index.get(b), w);
      inn[index.get(b)].set(index.get(a), w);
    }
  }
  const linked = [];
  const loose = [];
  kids.forEach((_, i) => (out[i].size || inn[i].size ? linked : loose).push(i));
  const byLayer = layers(feedbackOrder(linked, out, inn), out, inn, kids);
  const kind = (k) => (k.type === 'dir' ? 0 : 1 + (k.cls || 0));
  loose.sort((a, b) => kind(kids[a]) - kind(kids[b]) || kids[b].lines - kids[a].lines);
  return [...byLayer.flat(), ...loose].map((i) => kids[i]);
}

const HEADER = /\.(h|hh|hpp|hxx|h\+\+)$/;
const WITH_HEADER = /\.(c|cc|cpp|cxx|c\+\+|m|mm)$/;
/** server.c and server.h are one thing in two files. */
export function isOwnHeader(a, b) {
  if (a.type !== 'file' || b.type !== 'file') return false;
  const [h, c] = HEADER.test(a.name) ? [a, b] : [b, a];
  return HEADER.test(h.name) && WITH_HEADER.test(c.name) && h.name.replace(HEADER, '') === c.name.replace(WITH_HEADER, '');
}

/**
 * Arrows as [user, used, count, lesser], heaviest first. `lesser` marks the weaker way between two
 * that use each other. That a file uses its own header goes without saying.
 */
export function linksOf(edges) {
  const out = [];
  for (const [a, m] of edges)
    for (const [b, count] of m) if (!isOwnHeader(a, b)) out.push([a, b, count, (edges.get(b)?.get(a) || 0) > count]);
  return out.sort((p, q) => q[2] - p[2]);
}

export function addTo(edges, a, b, count) {
  if (!edges.has(a)) edges.set(a, new Map());
  edges.get(a).set(b, (edges.get(a).get(b) || 0) + count);
}

/** Eades, Lin and Smyth: peel off sinks and sources, else take the best net giver. */
function feedbackOrder(nodes, out, inn) {
  const left = new Set(nodes);
  const given = out.map(sumOf);
  const taken = inn.map(sumOf);
  const outs = out.map((m) => m.size);
  const ins = inn.map((m) => m.size);
  const head = [];
  const tail = [];
  const drop = (i) => {
    left.delete(i);
    for (const [j, w] of out[i]) {
      taken[j] -= w;
      ins[j]--;
    }
    for (const [j, w] of inn[i]) {
      given[j] -= w;
      outs[j]--;
    }
  };
  while (left.size) {
    let moved = false;
    for (const i of left) {
      if (outs[i] === 0) {
        tail.push(i);
        drop(i);
        moved = true;
      }
    }
    for (const i of left) {
      if (ins[i] === 0) {
        head.push(i);
        drop(i);
        moved = true;
      }
    }
    if (moved || !left.size) continue;
    let best = -1;
    let bestGain = -Infinity;
    for (const i of left) {
      if (given[i] - taken[i] > bestGain) {
        bestGain = given[i] - taken[i];
        best = i;
      }
    }
    head.push(best);
    drop(best);
  }
  return [...head, ...tail.reverse()];
}

/** Longest-path layers over the forward edges, each layer sorted to sit near what uses it. */
function layers(seq, out, inn, kids) {
  const rank = new Map(seq.map((i, r) => [i, r]));
  const layer = new Map(seq.map((i) => [i, 0]));
  for (const i of seq) {
    for (const j of out[i].keys()) if (rank.get(j) > rank.get(i)) layer.set(j, Math.max(layer.get(j), layer.get(i) + 1));
  }
  const byLayer = [];
  for (const i of seq) (byLayer[layer.get(i)] ||= []).push(i);
  const pos = new Map();
  for (const ls of byLayer) {
    const score = new Map();
    for (const i of ls) {
      let sum = 0;
      let total = 0;
      for (const [j, v] of inn[i]) {
        if (!(layer.get(j) < layer.get(i))) continue;
        const u = Math.log2(1 + v);
        sum += pos.get(j) * u;
        total += u;
      }
      score.set(i, total ? sum / total : 0.5);
    }
    ls.sort((a, b) => score.get(a) - score.get(b) || kids[b].lines - kids[a].lines);
    ls.forEach((i, r) => pos.set(i, (r + 0.5) / ls.length));
  }
  return byLayer;
}

function sumOf(m) {
  let t = 0;
  for (const v of m.values()) t += v;
  return t;
}
