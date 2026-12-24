// Going around the boxes with the keyboard, telling a screen reader where one is, and the list of keys.
import { $, h } from './dom.js';
import { fullName } from './search.js';

const outOf = (n) => (n.type !== 'sym' ? n.parent : n.file.syms.find((s) => s.id === n.up) || n.file);

/** What is directly inside a box, in the order of the map, or of the text. */
export function insideOf(n) {
  if (n.type === 'dir') return n.kids;
  const all = (n.type === 'sym' ? n.file : n).syms;
  const up = n.type === 'sym' ? n.id : -1;
  return all.filter((s) => (n.type === 'sym' ? s.up === up : outOf(s) === n)).sort((a, b) => a.l0 - b.l0);
}

export class Keys {
  constructor(app) {
    this.app = app;
    this.sheet = $('keys');
    this.sheet.addEventListener('click', (e) => e.target === this.sheet && this.sheet.close()); // beside it
    this.said = null;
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
    app.map.focus({ preventScroll: true });
    return true;
  }
  /** Go to what is selected; once there, to the first thing inside. */
  enter() {
    const { app } = this;
    const n = app.view.selected;
    const first = insideOf(n || app.place)[0];
    if (n && (!first || !this.isAt(n))) app.go(n);
    else if (first) {
      app.select(first);
      this.show(first);
    }
  }
  leave() {
    const { app } = this;
    const n = app.view.selected || app.place;
    const up = n === app.root ? null : outOf(n);
    if (!up) return;
    if (up === app.root) app.home();
    else app.go(up);
  }
  /** Is this what the view is about, as after going there? */
  isAt(n) {
    const { cam } = this.app.view;
    const [x, y, k] = cam.goal();
    const [tx, ty, tk] = cam.viewOf(n);
    return Math.abs(k / tk - 1) < 0.02 && Math.hypot(x - tx, y - ty) * k < 4;
  }
  /** Bring a box into view with what is around it, if some of it is outside. */
  show(n) {
    const { view } = this.app;
    const { cam } = view;
    const [x, y, k] = cam.goal();
    const b = cam.boxOf(n);
    const [left, top] = [(b.x - x) * k + cam.w / 2, (b.y - y) * k + cam.h / 2];
    const { l, t, r, b: below } = cam.inset;
    const isSeen = left >= l && top >= t && left + b.w * k <= cam.w - r && top + b.h * k <= cam.h - below;
    if (!isSeen) view.fly(cam.viewOf(n.type === 'sym' ? n : outOf(n)));
  }

  /** For those who hear the map: what is selected, how large it is and what it is tied to. */
  say(n) {
    if (n === this.said) return;
    this.said = n;
    $('say').textContent = n ? this.about(n) : '';
  }
  about(n) {
    const { app } = this;
    const { words } = app;
    const row = insideOf(outOf(n) || n);
    const ties = app.relations(n);
    return [
      `${words.kinds[n.type === 'sym' ? n.kind : n.type]} ${n.type === 'sym' ? fullName(n) : n.name}`,
      n.type === 'dir' && words.files(n.count),
      words.lines(n.type === 'sym' ? n.l1 - n.l0 + 1 : n.lines),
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
    this.said = null;
  }
}
