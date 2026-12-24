// Which lines of a text are new, by the greedy algorithm of Myers (1986).
const LIMIT = 4000; // edits after which two texts count as unrelated

/** A text without marks of the system it was written on, and without empty lines at its end. */
export function plainText(src) {
  let end = (src = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')).length;
  while (src[end - 1] === '\n') end--; // /\n+$/ would try again at every one of many empty lines
  return src.slice(0, end);
}

/** Ranges of 0-based lines in `b`, both ends included, that are not in `a`. Where lines were only taken out, the line after them. */
export function changedLines(a, b) {
  const [x, y] = [a, b].map((s) => plainText(s).split('\n'));
  let top = 0;
  while (top < x.length && top < y.length && x[top] === y[top]) top++;
  let end = 0;
  while (end < x.length - top && end < y.length - top && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  const old = x.slice(top, x.length - end);
  const now = y.slice(top, y.length - end);
  if (!old.length && !now.length) return [];
  const kept = common(old, now);
  const out = [];
  const add = (from, to) => {
    const last = Math.max(0, y.length - 1);
    const range = [Math.min(top + from, last), Math.min(top + to, last)];
    const before = out[out.length - 1];
    if (before && range[0] <= before[1] + 1) before[1] = Math.max(before[1], range[1]);
    else out.push(range);
  };
  let i = 0;
  let j = 0;
  for (const [p, q] of [...kept, [old.length, now.length]]) {
    if (q > j) add(j, q - 1);
    else if (p > i) add(q, q);
    i = p + 1;
    j = q + 1;
  }
  return out;
}

/** The lines of a text that say something, and how often each is there. */
export function linesOf(text) {
  const counts = new Map();
  let size = 0;
  for (const l of text.split('\n')) {
    const line = l.trim();
    if (line.length < 4) continue;
    size++;
    counts.set(line, (counts.get(line) || 0) + 1);
  }
  return { counts, size };
}
/** How much of two texts is the same, from 0 to 1. Takes what linesOf gives. */
export function likeness(a, b) {
  let same = 0;
  for (const [line, count] of a.counts) same += Math.min(count, b.counts.get(line) || 0);
  return same / Math.max(a.size, b.size, 1);
}

/** Pairs of indexes of lines that both texts share, in order. */
function common(a, b) {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, LIMIT);
  const reach = new Int32Array(2 * max + 3); // furthest x on each diagonal k, at k + zero
  const zero = max + 1;
  const trail = []; // for each number of edits, the part of `reach` that they could change
  for (let d = 0; d <= max; d++) {
    trail.push(reach.slice(zero - d - 1, zero + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = goesDown(reach, zero, d, k) ? reach[zero + k + 1] : reach[zero + k - 1] + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) x++;
      reach[zero + k] = x;
      if (x >= n && x - k >= m) return unwind(trail, n, m);
    }
  }
  return [];
}

/** Is the best way to diagonal k by a line of the new text? If not, it is by one of the old. */
const goesDown = (reach, zero, d, k) => k === -d || (k !== d && reach[zero + k - 1] < reach[zero + k + 1]);

function unwind(trail, n, m) {
  const pairs = [];
  let x = n;
  let y = m;
  for (let d = trail.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const reach = trail[d];
    const k = x - y;
    const from = goesDown(reach, d + 1, d, k) ? k + 1 : k - 1;
    const px = d ? reach[from + d + 1] : 0;
    const py = d ? px - from : 0;
    while (x > px && y > py) {
      x--;
      y--;
      pairs.push([x, y]);
    }
    x = px;
    y = py;
  }
  return pairs.reverse();
}
