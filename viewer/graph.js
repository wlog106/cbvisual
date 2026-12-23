// The code graph: a tree (folders > files > symbols) plus counted references between files.

export const CLASS_NAME = ['code', 'test', 'generated', 'docs'];
export const CODE = 0;
export const TEST = 1;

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
        ext: f.x || {},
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
    }));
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
      let at = 0;
      for (let i = 0; i < n; i++) {
        at += r[i * 4];
        const to = r[i * 4 + 2];
        const from = r[i * 4 + 3];
        f.refAt[i] = at;
        f.refLen[i] = r[i * 4 + 1];
        f.refTo[i] = to;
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

  /** Folder tree of the classes switched on. Chains of single folders are joined: src/main/java. */
  tree(show) {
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
      if (!show[f.cls]) continue;
      f.parent = dirAt(f.dir);
      f.parent.kids.push(f);
    }
    joinChains(root);
    this.total(root);
    for (const [a, b, n] of this.fileEdges) {
      if (!a.parent || !b.parent) continue;
      const [x, y] = siblings(a, b);
      if (x === y) continue;
      const m = x.parent.edges;
      if (!m.has(x)) m.set(x, new Map());
      m.get(x).set(y, (m.get(x).get(y) || 0) + n);
    }
    return root;
  }

  total(d) {
    d.doc = this.model.dirDocs[d.path] || '';
    for (const k of d.kids) {
      if (k.type === 'dir') this.total(k);
      d.lines += k.lines;
      d.count += k.type === 'dir' ? k.count : 1;
    }
  }
}

function newDir(name, path, parent) {
  return { type: 'dir', name, path, kids: [], parent, region: null, lines: 0, count: 0, edges: new Map(), links: [] };
}

function joinChains(d) {
  for (let i = 0; i < d.kids.length; i++) {
    let k = d.kids[i];
    while (k.type === 'dir' && k.kids.length === 1 && k.kids[0].type === 'dir') {
      const only = k.kids[0];
      only.name = `${k.name}/${only.name}`;
      only.parent = d;
      d.kids[i] = k = only;
    }
    if (k.type === 'dir') joinChains(k);
  }
}

function countLines(s) {
  let n = 1;
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n++;
  return n;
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

export function dirsIn(d) {
  return d.kids.flatMap((k) => (k.type === 'dir' ? [k, ...dirsIn(k)] : []));
}

/**
 * Order siblings so that users come before what they use, breaking as little weight as possible
 * when there are cycles. Also returns the edges worth drawing: a>c is dropped when a>b>c already
 * says it. Each edge is [from, to, count, against], `against` marking one that closes a cycle.
 */
export function arrange(kids, edges) {
  const n = kids.length;
  const index = new Map(kids.map((k, i) => [k, i]));
  const out = kids.map(() => new Map());
  const inn = kids.map(() => new Map());
  for (const [a, m] of edges) {
    for (const [b, w] of m) {
      const i = index.get(a);
      const j = index.get(b);
      out[i].set(j, w);
      inn[j].set(i, w);
    }
  }
  const linked = [];
  const loose = [];
  for (let i = 0; i < n; i++) (out[i].size || inn[i].size ? linked : loose).push(i);

  const seq = feedbackOrder(linked, out, inn);
  const byLayer = layers(seq, out, inn, kids);
  loose.sort((a, b) => (kids[a].type === 'dir' ? 0 : 1) - (kids[b].type === 'dir' ? 0 : 1) || kids[b].lines - kids[a].lines);
  const order = [...byLayer.flat(), ...loose];

  // Transitive reduction over the forward edges.
  const rank = new Map(order.map((i, r) => [i, r]));
  const reach = kids.map(() => null);
  const kept = [];
  for (let r = order.length - 1; r >= 0; r--) {
    const i = order[r];
    const seen = new Set();
    const forward = [...out[i].keys()].filter((j) => rank.get(j) > r).sort((a, b) => rank.get(a) - rank.get(b));
    for (const j of forward) {
      if (!seen.has(j)) kept.push([kids[i], kids[j], out[i].get(j), false]);
      seen.add(j);
      for (const q of reach[j]) seen.add(q);
    }
    reach[i] = seen;
  }
  for (const i of order) {
    for (const [j, w] of out[i]) if (rank.get(j) < rank.get(i)) kept.push([kids[i], kids[j], w, true]);
  }
  return { order: order.map((i) => kids[i]), edges: kept };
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
