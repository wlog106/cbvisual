// Names on the map. Every label is either on or off: a label caught halfway through a fade looks
// like a printing error when the map stands still.
import { UI_FONT } from './theme.js';

// A box shows its name in its header, and its contents, once the header font reaches this size.
const HEAD_ON = { dir: 12, file: 9 };
const HEAD_ON_HOLDER = 7; // a folder of areas: their names matter more than its own
const SMALLEST_HEAD = 9.5;
const HEAD_FONT = 0.72; // header font, as a share of the header's height
const BREAK = /[/_-](?=.)|.(?=\.[^.]+$)/g; // places where a long name may be cut in two

export function hasHeader(n, k) {
  return n.head * k * HEAD_FONT >= (n.type === 'dir' && !n.region ? HEAD_ON_HOLDER : HEAD_ON[n.type]);
}
export function headerSize(n, k, max) {
  const size = n.head * k * HEAD_FONT;
  return Math.min(max, n.type === 'dir' ? Math.max(SMALLEST_HEAD, size) : size);
}

export function setFont(g, weight, size) {
  g.font = `${weight} ${size}px ${UI_FONT}`;
}

/** Cut a string to a width, with an ellipsis. */
export function clip(g, s, width) {
  if (g.measureText(s).width <= width) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (g.measureText(`${s.slice(0, mid)}…`).width <= width) lo = mid;
    else hi = mid - 1;
  }
  if (/[\uD800-\uDBFF]/.test(s[lo - 1])) lo--; // not through the middle of an emoji
  return lo ? `${s.slice(0, lo).trimEnd()}…` : '';
}

/** The most of a name that fits on a line: all of it, or what tells it apart, or the start of that. */
export function fitLine(g, name, tails, width) {
  return [name, ...tails].find((s) => g.measureText(s).width <= width) || clip(g, tails.at(-1) || name, width);
}

/**
 * The most readable way to set a name in a box: { lines, size, turned }, or null. `tails` are
 * what tells it apart from its siblings, for when the whole name does not fit.
 */
export function fitName(g, name, w, h, { weight, min, max, tails = [] }) {
  for (const s of [name, ...tails]) {
    const whole = fitWhole(g, s, w, h, { weight, min, max });
    if (whole) return whole;
  }
  // Nothing fits whole: show the start of what matters most, along the longer side.
  const turned = h > w * 1.6;
  if ((turned ? w : h) < min * 1.35) return null;
  setFont(g, weight, min);
  const cut = clip(g, tails.at(-1) || name, (turned ? h : w) * 0.92);
  return cut.length >= 5 ? { lines: [cut], size: min, turned } : null;
}

function fitWhole(g, name, w, h, { weight, min, max }) {
  setFont(g, weight, 20);
  const em = (s) => g.measureText(s).width / 20;
  const whole = em(name);
  const best = { lines: [name], size: Math.min((w * 0.9) / whole, h * 0.52, max), turned: false };
  if (best.size < max * 0.8) {
    const pair = name[0] !== '…' && halves(name);
    if (pair) {
      const size = Math.min((w * 0.9) / Math.max(em(pair[0]), em(pair[1])), h * 0.38, max);
      if (size > best.size * 1.12) Object.assign(best, { lines: pair, size });
    }
    // Sideways text is harder to read, so only where level text would not do.
    const turned = Math.min((h * 0.9) / whole, w * 0.6, max);
    if (best.size < min && turned > best.size) Object.assign(best, { lines: [name], size: turned, turned: true });
  }
  return best.size >= min ? best : null;
}

function halves(name) {
  let best = null;
  for (const m of name.matchAll(BREAK)) {
    const a = name.slice(0, m.index + 1);
    const b = name.slice(m.index + 1);
    if (!best || Math.max(a.length, b.length) < Math.max(best[0].length, best[1].length)) best = [a, b];
  }
  return best;
}
