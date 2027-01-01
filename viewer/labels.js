// Names on the map. Every label is either on or off: a label caught halfway through a fade looks
// like a printing error when the map stands still.
import { UI_FONT } from './theme.js';

// A box shows its name in its header, and its contents, once the header font reaches this size.
const HEAD_ON = { dir: 16, file: 10.5 };
const HEAD_ON_HOLDER = 7; // a folder of areas: their names matter more than its own
const SMALLEST_HEAD = 9.5;
const HEAD_FONT = 0.72; // header font, as a share of the header's height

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

/** The start and the end of a name, or '' where there is no room for four letters of each. */
export function clipInside(g, name, width) {
  const cut = (n) => `${name.slice(0, Math.ceil(n / 2))}…${name.slice(name.length - Math.floor(n / 2))}`;
  let [lo, hi] = [0, name.length - 1];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (g.measureText(cut(mid)).width <= width) lo = mid;
    else hi = mid - 1;
  }
  return lo >= 8 && !/[\uD800-\uDFFF]/.test(name) ? cut(lo) : '';
}

/** The start of a name, cut where a word of it ends if that leaves enough of it. */
export function clipName(g, name, width) {
  const cut = clip(g, name, width);
  if (cut === name) return name;
  const parts = wordsIn(name);
  while (parts.length && parts.join('').length >= cut.length) parts.pop();
  const whole = parts.join('').replace(/[._/…-]+$/, '');
  return whole.length >= cut.length * 0.6 ? `${whole}…` : cut;
}

/** The first of several versions of a name that fits on a line, or the start of the name. */
export function fitLine(g, names, width) {
  const fits = names.find((s) => g.measureText(s).width <= width);
  return fits || clipName(g, names.find((s) => s[0] !== '…') || names[0], width); // not …decla…
}

const ENDING = /(?<=[^.…/])\.[a-z][a-z\d]{0,5}$/i;
/** The same for a file: rather than its last word it loses its ending, if no other file differs from it by that only. */
export function fitFileName(g, n, width) {
  const fits = n.names.find((s) => g.measureText(s).width <= width);
  if (fits) return fits;
  const bare = (s) => s.replace(ENDING, '');
  const isAlone = !n.parent?.kids.some((k) => k !== n && bare(k.name) === bare(n.name));
  return isAlone ? fitLine(g, [...n.names].map(bare).reverse(), width) : fitLine(g, n.names, width);
}

/** Where a name may go on in the next line: after a mark, and where a word begins. An ending stays where it is. */
const WORD =
  /(?<=[^._/-][_/-]+)(?=[^._/-])|(?<=[^._/-]\.+)(?=[^._/-])(?![a-z\d]{1,5}$)|(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z]{2})(?=[A-Z][a-z])/;
const wordsIn = (name) => name.split(WORD);

const settings = new Map(); // weight and name -> the narrowest ways to set it in one, two and three lines
/** For when the font has arrived: until then all was measured in another one. */
export function forgetSettings() {
  settings.clear();
}
/** The ways to set a name: [{ lines, em }], where em is the width at a font size of 1. */
function settingsOf(g, name, weight) {
  const key = `${weight} ${name}`;
  if (!settings.has(key)) {
    setFont(g, weight, 20);
    const parts = wordsIn(name);
    const em = (from, to) => g.measureText(parts.slice(from, to).join('')).width / 20;
    const cut = (from, count) => {
      if (count === 1) return { at: [], em: em(from, parts.length) };
      let best = null;
      for (let to = from + 1; to <= parts.length - count + 1; to++) {
        const first = em(from, to);
        if (best && first >= best.em) break; // further on it only gets wider
        const rest = cut(to, count - 1);
        const widest = Math.max(first, rest.em);
        if (!best || widest < best.em) best = { at: [to, ...rest.at], em: widest };
      }
      return best;
    };
    const all = [];
    for (let count = 1; count <= Math.min(3, parts.length); count++) {
      const { at, em: widest } = cut(0, count);
      all.push({ lines: [0, ...at].map((from, i) => parts.slice(from, at[i]).join('')), em: widest });
    }
    settings.set(key, all);
  }
  return settings.get(key);
}

/**
 * The most readable way to set a name in a box: { lines, size, turned }, or null. `names` are the
 * versions of it, from the whole name to what just tells it apart from its siblings.
 */
export function fitName(g, names, w, h, { weight, min, max }) {
  let best = null;
  for (const s of names) {
    const whole = fitWhole(settingsOf(g, s, weight), w, h, { min, max });
    if (whole && (!best || whole.size > best.size * CLEARER)) best = whole;
    if (best && best.size * CLEARER >= max) break;
  }
  if (best) return best;
  // The start of a name that others share says nothing, and nor does the middle of one.
  if (names.some((s) => s[0] === '…')) return null;
  const turned = h > w * 1.6;
  if ((turned ? w : h) < min * 1.35) return null;
  setFont(g, weight, min);
  const cut = clipName(g, names.at(-1), (turned ? h : w) * 0.92);
  return cut.length >= 5 ? { lines: [cut], size: min, turned } : null;
}

const CLEARER = 1.25; // so much larger has a shorter or a sideways name to be. More, and names would shrink while zooming in
const HEIGHT = [0.52, 0.38, 0.28]; // of a box, for each line, when there are one, two or three
function fitWhole(ways, w, h, { min, max }) {
  let best = null;
  const consider = (lines, size, turned) => {
    if (!best || size > best.size * 1.12) best = { lines, size, turned };
  };
  ways.forEach(({ lines, em }, i) => consider(lines, Math.min((w * 0.9) / em, h * HEIGHT[i], max), false));
  // Sideways text is harder to read, so only where level text would not do, and not much larger than that will be.
  if (best.size < min)
    ways.slice(0, 2).forEach(({ lines, em }, i) => {
      consider(lines, Math.min((h * 0.9) / em, w * [0.6, 0.4][i], max, min * CLEARER), true);
    });
  return best.size >= min ? best : null;
}
