// The other ways to colour the map: by when files last changed, and by how often.
export const HOTTEST = 4; // levels go from 0, still for long, to this
const AGES = [1, 7, 30, 90, 365, 1095]; // days
const COUNTS = [1, 3, 7, 15]; // commits
const ONE_COLOUR = 0.85; // where more files than this share a step, the colours tell nothing

/** Which ways of colouring say something about this repository; none without its history. */
export function heatsOf(graph) {
  if (!graph.model.history) return [];
  return ['age', 'count'].filter((by) => {
    const heat = new Heat(graph, by);
    if (!heat.limits.length) return false;
    const levels = graph.files.filter((f) => f.history).map((f) => heat.levelOf(f));
    const most = Math.max(...[0, 1, 2, 3, HOTTEST].map((level) => levels.filter((x) => x === level).length));
    return levels.length < 8 || most <= levels.length * ONE_COLOUR;
  });
}

export class Heat {
  /** `by` is 'age' or 'count'. */
  constructor(graph, by) {
    this.by = by;
    const { from } = graph.model.history;
    const files = graph.files.filter((f) => f.history);
    if (by === 'count') {
      const most = files.reduce((m, f) => Math.max(m, f.history[1]), 0);
      this.limits = COUNTS.filter((n) => n <= most);
    } else {
      const oldest = files.reduce((m, f) => Math.max(m, f.history[0] < 0 ? (from ?? 0) : f.history[0]), 0);
      this.limits = AGES.filter((d) => d <= oldest).slice(-HOTTEST); // a young project is told apart by days
    }
    this.known = new Map();
  }
  /** 0 to HOTTEST, or null for what has no history: a file that was never committed. */
  levelOf(n) {
    if (n.type === 'sym') return this.levelOf(n.file);
    if (!this.known.has(n)) this.known.set(n, n.type === 'file' ? this.ofFile(n) : this.ofFolder(n));
    return this.known.get(n);
  }
  ofFile({ history }) {
    if (!history) return null;
    const { limits } = this;
    const [day, count] = history;
    const passed =
      this.by === 'count' ? limits.filter((n) => count >= n).length : limits.filter((d) => day >= 0 && day < d).length;
    return this.spread(passed);
  }
  /** Where there are fewer steps they still go all the way. */
  spread(step) {
    return Math.round((step * HOTTEST) / Math.max(1, this.limits.length)); // none if all was written today
  }
  /** The hottest thing in a folder, for where that is said in words as well. */
  hottest(n) {
    if (n.type !== 'dir') return this.levelOf(n);
    return n.kids.reduce((most, k) => Math.max(most ?? 0, this.hottest(k) ?? 0), null);
  }
  /** For a folder too small to show its files: what is in it, on average. */
  ofFolder(n) {
    let [sum, all] = [0, 0];
    for (const k of n.kids) {
      const level = this.levelOf(k);
      if (level === null) continue;
      sum += level * k.weight;
      all += k.weight;
    }
    return all ? Math.round(sum / all) : null;
  }
  /** What the colours stand for, the hottest first: [level, from, to]. Days: under `to`. Commits: from `from` to `to`. */
  steps() {
    const { limits } = this;
    if (this.by === 'age') return [...limits, Infinity].map((d, i) => [this.spread(limits.length - i), limits[i - 1] ?? 0, d]);
    return [0, ...limits].map((n, i) => [this.spread(i), n, (limits[i] ?? Infinity) - 1]).reverse();
  }
}
