// The search box and its list.
import { $, h } from './dom.js';
import { isShown } from './relations.js';
import { LEAST_TEXT, search, searchText } from './search.js';

const FEW = 6; // names or lines, where there are both
const MANY = { names: 40, lines: 30 };
const ALL = 400; // once asked for more

export class Finder {
  constructor(app) {
    this.app = app;
    this.input = $('q');
    this.list = $('hits');
    this.hits = []; // { node, line }
    this.rows = []; // one for each of them
    this.current = 0;
    this.from = null; // set while choosing where a path should lead
    this.wide = {}; // which of names and lines are shown at length
    this.input.addEventListener('input', () => {
      this.wide = {};
      this.update();
    });
    this.input.addEventListener('focus', () => this.update());
    this.input.addEventListener('blur', () => this.close());
    this.input.addEventListener('keydown', (e) => this.key(e));
    $('cancel').addEventListener('click', () => this.leave());
  }

  open() {
    this.input.focus();
    this.input.select();
  }
  /** Search for this, as if somebody had typed it. */
  seek(text) {
    this.leave();
    this.input.value = text;
    this.input.focus();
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
    const { words } = app;
    const query = this.input.value;
    const names = query.trim().startsWith('"') ? [] : search(app.graph, app.root, query, ALL);
    const isLoose = names[0]?.isLoose;
    // A path leads to a thing and not to a line.
    const text = this.from
      ? { hits: [], lines: 0 }
      : searchText(app.graph, query, this.wide.lines ? ALL : names.length && !isLoose ? FEW : MANY.lines);
    const more = (kind, count, say) => ({ more: kind, text: say(count) });
    let ofNames = names;
    const few = text.hits.length ? FEW : MANY.names;
    if (!this.wide.names && names.length > few + 2)
      ofNames = [...names.slice(0, few), ...(isLoose ? [] : [more('names', names.length - few, words.moreNames)])];
    const rest = text.lines - text.hits.length;
    const ofText = rest && !this.wide.lines ? [...text.hits, more('lines', rest, words.moreLines)] : text.hits;
    const title = text.hits.length > 0 && this.title(words.inText(text.lines, text.files, text.isAll));
    const similar = isLoose && this.title(words.similar(query.trim()));
    // Names that only have the same letters in them come last.
    this.hits = isLoose ? [...ofText, ...ofNames] : [...ofNames, ...ofText];
    this.rows = this.hits.map((hit, i) => this.rowOf(hit, i));
    const isShort = !this.from && query.trim().replace(/"/g, '').length < LEAST_TEXT;
    const none = h('div', { class: 'none', role: 'option', 'aria-disabled': 'true' }, isShort ? words.shortQuery : words.noHits);
    const at = isLoose ? ofText.length : ofNames.length;
    const [above, below] = [this.rows.slice(0, at), this.rows.slice(at)];
    const all = isLoose ? [title, ...above, similar, ...below] : [...above, title, ...below];
    this.list.replaceChildren(...(this.rows.length ? all.filter(Boolean) : [none]));
    this.list.hidden = false;
    this.list.scrollTop = 0;
    this.input.setAttribute('aria-expanded', 'true');
    this.move(first);
  }
  title(text) {
    return h('div', { class: 'title', role: 'presentation' }, text);
  }
  asRow(i, ...parts) {
    return h(
      'div',
      {
        class: 'row',
        role: 'option',
        id: `hit-${i}`,
        onmousedown: (e) => e.preventDefault(), // keep the focus, or the list closes before the click
        onclick: () => this.choose(i),
      },
      ...parts,
    );
  }
  rowOf(hit, i) {
    if (hit.more) return this.asRow(i, h('i', {}), h('em', {}, hit.text));
    return hit.hit ? this.lineRow(hit, i) : this.nameRow(hit, i);
  }
  lineRow({ node, line, before, hit, after }, i) {
    const code = h('code', {}, before, h('mark', {}, hit), after);
    return this.asRow(
      i,
      this.app.panel.chip(node),
      code,
      h('span', {}),
      h('small', {}, h('bdi', {}, `${node.path}:${line + 1}`)),
    );
  }
  nameRow({ node: n, line }, i) {
    const { app } = this;
    const at = line ?? n.line;
    const where = (n.file || n).path + (at === undefined ? '' : `:${at + 1}`);
    return this.asRow(
      i,
      app.panel.chip(n),
      h('b', {}, app.panel.name(n)),
      h('span', {}, app.words.kinds[n.kind || n.type]),
      where !== n.name && n.type !== 'dir' && h('small', {}, h('bdi', {}, where)),
    );
  }
  move(to) {
    if (!this.hits.length) {
      this.input.removeAttribute('aria-activedescendant');
      return;
    }
    const { rows } = this;
    rows[this.current]?.removeAttribute('aria-selected');
    this.current = (to + rows.length) % rows.length;
    rows[this.current].setAttribute('aria-selected', 'true');
    rows[this.current].scrollIntoView({ block: 'nearest' });
    this.point(this.hits[this.current].node);
    this.input.setAttribute('aria-activedescendant', rows[this.current].id);
  }
  choose(i) {
    const hit = this.hits[i];
    if (hit?.more) {
      this.wide[hit.more] = true;
      this.update(i);
    } else if (hit) this.take(hit.node, hit.line);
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
