// Going around the boxes with the keyboard, telling a screen reader where one is, and the list of keys.
import { $, h } from './dom.js';
import { between } from './relations.js';
import { titleOf } from './symbols.js';

const SMALLEST = 8; // a box that is less high than this, in pixels, cannot be made out

/** Who holds whom in a file: { up, rows }. Files can have thousands of symbols, so it is found out once. */
function familyOf(f) {
  if (f.family) return f.family;
  const byId = new Map(f.syms.map((s) => [s.id, s]));
  const up = new Map(f.syms.map((s) => [s, byId.get(s.up) || f]));
  const rows = new Map();
  for (const s of f.syms.toSorted((a, b) => a.l0 - b.l0)) rows.set(up.get(s), [...(rows.get(up.get(s)) || []), s]);
  return (f.family = { up, rows });
}
const outOf = (n) => (n.type !== 'sym' ? n.parent : familyOf(n.file).up.get(n));

/** What is directly inside a box, in the order of the map, or of the text. */
export function insideOf(n) {
  return n.type === 'dir' ? n.kids : familyOf(n.type === 'sym' ? n.file : n).rows.get(n) || [];
}

export class Keys {
  constructor(app) {
    this.app = app;
    this.sheet = $('keys');
    this.sheet.addEventListener('click', (e) => e.target === this.sheet && this.sheet.close()); // beside it
  }

  /** Select the box before or after the selected one. False when there is none: the key is not ours then. */
  step(by) {
    const { app } = this;
    const { view } = app;
    const n = view.selected;
    if (!n) return false;
    const row = insideOf(outOf(n));
    const next = row[row.indexOf(n) + by];
    if (!next) return false;
    const wasClose = this.isAt(n);
    app.select(next);
    if (wasClose) view.fly(view.cam.viewOf(next));
    else this.show(next);
    this.toMap();
    return true;
  }
  /** Go to what is selected; once there, to the first thing inside. */
  enter() {
    const { app } = this;
    const n = app.view.selected;
    const first = insideOf(n || app.place)[0] || (n ? null : app.place);
    if (n && !this.isAt(n)) app.go(n);
    else if (first && first !== app.root) {
      app.select(first);
      this.show(first);
    }
  }
  leave() {
    const { app } = this;
    const n = app.view.selected || app.place;
    const up = n === app.root ? null : outOf(n);
    if (!up) return;
    if (up !== app.root) return app.go(up);
    app.home();
    app.select(n); // Enter leads back into it
  }
  /** Is this what the view is about, as after going there? */
  isAt(n) {
    const { cam } = this.app.view;
    const [x, y, k] = cam.goal();
    const [tx, ty, tk] = cam.viewOf(n);
    return Math.abs(k / tk - 1) < 0.02 && Math.hypot(x - tx, y - ty) * k < 4;
  }
  /** Bring a box into view with what is around it, unless one can see it already. */
  show(n) {
    const { view } = this.app;
    const { cam } = view;
    const [x, y, k] = cam.goal();
    const b = cam.boxOf(n);
    const [left, top] = [(b.x - x) * k + cam.w / 2, (b.y - y) * k + cam.h / 2];
    const { l, t, r, b: below } = cam.inset;
    const [right, bottom] = [left + b.w * k, top + b.h * k];
    const over = this.app.minimap.rect;
    const isUnder = over && right > over.left && left < over.right && bottom > over.top && top < over.bottom;
    const isInside = left >= l && top >= t && right <= cam.w - r && bottom <= cam.h - below;
    if (!isInside || isUnder || b.h * k < SMALLEST) view.fly(cam.viewOf(n.type === 'sym' ? n : outOf(n)));
  }

  /** To the panel, which is about what is selected; back again with `toMap`. */
  toPanel() {
    this.app.fold(false);
    $('card').querySelector('h1')?.focus();
  }
  toMap() {
    this.app.map.focus({ preventScroll: true });
  }

  /** For those who hear the map: what is selected, how large it is and what it is tied to. */
  say() {
    const { view, pair, words, tour } = this.app;
    const isTold = tour?.isOn && !tour.isAway; // the card says it
    const text = isTold ? '' : view.selected ? this.about(view.selected) : pair ? this.aboutPair(pair, words) : '';
    // A live map draws everything anew at every change. Only news is worth hearing.
    if ($('say').textContent !== text) $('say').textContent = text;
  }
  aboutPair({ from, to, steps }, words) {
    const [a, b] = [from, to].map(titleOf);
    if (steps) return [words.pathNote(a, b), words.steps(steps.length)].join(words.comma);
    if (steps === null) return words.noPath(a, b);
    return words.arrowNote(between(this.app.graph, from, to).total, a, b);
  }
  about(n) {
    const { app } = this;
    const { words, view } = app;
    const row = insideOf(outOf(n) || n);
    const ties = app.relations(n);
    return [
      `${words.kinds[n.type === 'sym' ? n.kind : n.type]} ${titleOf(n)}`,
      n.type === 'dir' && words.files(n.count),
      words.lines(n.type === 'sym' ? n.l1 - n.l0 + 1 : n.lines),
      view.heat && n.type !== 'sym' && app.panel.changedWhen(n),
      ties?.out.length > 0 && words.sideUses(ties.out.length),
      ties?.in.length > 0 && words.sideUsedBy(ties.in.length),
      words.nth(row.indexOf(n) + 1, row.length),
    ]
      .filter(Boolean)
      .join(words.comma);
  }

  get open() {
    return this.sheet.open;
  }
  toggle() {
    if (this.open) this.sheet.close();
    else this.sheet.showModal();
  }
  /** Written anew when the language changes. */
  label() {
    const { words } = this.app;
    const close = h('button', { class: 'ico', type: 'button', title: words.close, 'aria-label': words.close }, '✕');
    close.addEventListener('click', () => this.sheet.close());
    const keysOf = (keys) => keys.split(' ').map((k) => h('kbd', {}, k));
    this.sheet.setAttribute('aria-label', words.keys);
    this.sheet.replaceChildren(
      h('h2', {}, words.keys),
      close,
      h(
        'dl',
        {},
        words.keyList.map(([keys, what]) => h('div', {}, h('dt', {}, keysOf(keys)), h('dd', {}, what))),
      ),
    );
  }
}
