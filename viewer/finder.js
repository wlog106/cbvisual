// The search box and its list.
import { $, h } from './dom.js';
import { search } from './search.js';

export class Finder {
  constructor(app) {
    this.app = app;
    this.input = $('q');
    this.list = $('hits');
    this.hits = [];
    this.current = 0;
    this.input.addEventListener('input', () => this.update());
    this.input.addEventListener('focus', () => this.update());
    this.input.addEventListener('blur', () => this.close());
    this.input.addEventListener('keydown', (e) => this.key(e));
  }

  open() {
    this.input.focus();
    this.input.select();
  }
  close() {
    this.list.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }
  leave() {
    this.input.value = '';
    this.input.blur();
  }

  update() {
    const { app } = this;
    if (!this.input.value.trim()) {
      this.close();
      return;
    }
    this.hits = search(app.graph, app.root, this.input.value);
    const rows = this.hits.map((n, i) => {
      const where = n.type === 'sym' ? `${n.file.path}:${n.line + 1}` : n.path;
      const row = h(
        'div',
        { class: 'row', role: 'option', id: `hit-${i}`, onpointerdown: (e) => this.press(e, i) },
        app.panel.chip(n),
        h('b', {}, app.panel.name(n)),
        h('span', {}, app.words.kinds[n.kind || n.type]),
        where !== n.name && n.type !== 'dir' && h('small', {}, h('bdi', {}, where)),
      );
      return row;
    });
    this.list.replaceChildren(...(rows.length ? rows : [h('p', { class: 'sub' }, app.words.noHits)]));
    this.list.hidden = false;
    this.list.scrollTop = 0;
    this.input.setAttribute('aria-expanded', 'true');
    this.move(0);
  }
  press(e, i) {
    e.preventDefault(); // keep the focus, or the list closes before the choice is made
    this.choose(i);
  }
  move(to) {
    if (!this.hits.length) return;
    const rows = this.list.children;
    rows[this.current]?.removeAttribute('aria-selected');
    this.current = (to + rows.length) % rows.length;
    rows[this.current].setAttribute('aria-selected', 'true');
    rows[this.current].scrollIntoView({ block: 'nearest' });
    this.input.setAttribute('aria-activedescendant', rows[this.current].id);
  }
  choose(i) {
    const n = this.hits[i];
    if (!n) return;
    this.leave();
    this.app.go(n);
  }
  key(e) {
    if (e.isComposing) return; // Enter that ends an IME composition is not a choice
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && !this.list.hidden) {
      e.preventDefault();
      this.move(this.current + step);
    } else if (e.key === 'Enter' && !this.list.hidden) this.choose(this.current);
    else if (e.key === 'Escape') this.leave();
  }
}
