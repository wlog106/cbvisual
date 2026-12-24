// The search box and its list.
import { $, h } from './dom.js';
import { isShown } from './relations.js';
import { search } from './search.js';

export class Finder {
  constructor(app) {
    this.app = app;
    this.input = $('q');
    this.list = $('hits');
    this.hits = []; // { node, line }
    this.current = 0;
    this.from = null; // set while choosing where a path should lead
    this.input.addEventListener('input', () => this.update());
    this.input.addEventListener('focus', () => this.update());
    this.input.addEventListener('blur', () => this.close());
    this.input.addEventListener('keydown', (e) => this.key(e));
    $('cancel').addEventListener('click', () => this.leave());
  }

  open() {
    this.input.focus();
    this.input.select();
  }
  /** Ask where a path from this node should lead. The answer may also be a click on the map. */
  askTarget(from) {
    this.from = from;
    this.input.value = '';
    this.label();
    this.open();
  }
  label() {
    const { words } = this.app;
    const text = this.from ? words.traceTo(this.from.name) : words.search;
    this.input.placeholder = text;
    this.input.setAttribute('aria-label', text);
    this.input.parentElement.classList.toggle('asking', Boolean(this.from));
    $('cancel').hidden = !this.from;
    $('cancel').title = words.cancel;
    $('cancel').setAttribute('aria-label', words.cancel);
  }
  /** Show on the map where a hit is, if it can be seen. */
  point(n) {
    const { view, root } = this.app;
    view.hint = n && isShown(n, root) ? n : null;
    view.redraw();
  }
  close() {
    if (!this.list.hidden) this.point(null);
    this.list.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }
  leave() {
    this.from = null;
    this.input.value = '';
    this.label();
    this.input.blur();
  }

  /** The map was laid out again: hold on to nothing that belongs to the old one. */
  renew(from) {
    this.from = from;
    this.label();
    if (!this.list.hidden) this.update(this.current);
  }

  update(first = 0) {
    const { app } = this;
    if (!this.input.value.trim()) {
      this.close();
      return;
    }
    this.hits = search(app.graph, app.root, this.input.value);
    const rows = this.hits.map(({ node: n, line }, i) => {
      const at = line ?? n.line;
      const where = (n.file || n).path + (at === undefined ? '' : `:${at + 1}`);
      const row = h(
        'div',
        {
          class: 'row',
          role: 'option',
          id: `hit-${i}`,
          onmousedown: (e) => e.preventDefault(), // keep the focus, or the list closes before the click
          onclick: () => this.choose(i),
        },
        app.panel.chip(n),
        h('b', {}, app.panel.name(n)),
        h('span', {}, app.words.kinds[n.kind || n.type]),
        where !== n.name && n.type !== 'dir' && h('small', {}, h('bdi', {}, where)),
      );
      return row;
    });
    const none = h('div', { class: 'none', role: 'option', 'aria-disabled': 'true' }, app.words.noHits);
    this.list.replaceChildren(...(rows.length ? rows : [none]));
    this.list.hidden = false;
    this.list.scrollTop = 0;
    this.input.setAttribute('aria-expanded', 'true');
    this.move(first);
  }
  move(to) {
    if (!this.hits.length) {
      this.input.removeAttribute('aria-activedescendant');
      return;
    }
    const rows = this.list.children;
    rows[this.current]?.removeAttribute('aria-selected');
    this.current = (to + rows.length) % rows.length;
    rows[this.current].setAttribute('aria-selected', 'true');
    rows[this.current].scrollIntoView({ block: 'nearest' });
    this.point(this.hits[this.current].node);
    this.input.setAttribute('aria-activedescendant', rows[this.current].id);
  }
  choose(i) {
    const hit = this.hits[i];
    if (hit) this.take(hit.node, hit.line);
  }
  /** A node was picked, from the list or on the map. */
  take(n, line = null) {
    const { from } = this;
    this.leave();
    if (from) this.app.trace(from, n);
    else if (line !== null) this.app.goLine(n, line);
    else this.app.go(n);
  }
  key(e) {
    // Enter that ends an IME composition is not a choice. Safari says so only through keyCode.
    if (e.isComposing || e.keyCode === 229) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && !this.list.hidden) {
      e.preventDefault();
      this.move(this.current + step);
    } else if (e.key === 'Enter' && !this.list.hidden) this.choose(this.current);
    else if (e.key === 'Escape') this.leave();
  }
}
