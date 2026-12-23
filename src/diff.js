// Which lines of a text are new, by the greedy algorithm of Myers (1986).
const LIMIT = 4000; // edits after which two texts count as unrelated

/** Ranges of 0-based lines in `b`, both ends included, that are not in `a`. Where lines were only taken out, the line after them. */
export function changedLines(a, b) {
  const [x, y] = [a, b].map((s) => s.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n'));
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

/** Pairs of indexes of lines that both texts share, in order. */
function common(a, b) {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, LIMIT);
  const reach = new Map([[1, 0]]); // diagonal -> furthest x
  const trail = [];
  for (let d = 0; d <= max; d++) {
    trail.push(new Map(reach));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach.get(k - 1) < reach.get(k + 1)) ? reach.get(k + 1) : reach.get(k - 1) + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) x++;
      reach.set(k, x);
      if (x >= n && x - k >= m) return unwind(trail, n, m);
    }
  }
  return [];
}

function unwind(trail, n, m) {
  const pairs = [];
  let x = n;
  let y = m;
  for (let d = trail.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const reach = trail[d];
    const k = x - y;
    const from = k === -d || (k !== d && reach.get(k - 1) < reach.get(k + 1)) ? k + 1 : k - 1;
    const px = d ? reach.get(from) : 0;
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
