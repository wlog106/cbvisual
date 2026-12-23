// The panel on the right: what the selected thing is, what it uses and what uses it.
import { $, h, num } from './dom.js';
import { docOf, signature } from './excerpt.js';
import { filesIn } from './graph.js';
import { entryPoints, isShown, librariesOf, mostLeanedOn, publicFace, relationsOf } from './relations.js';
import { fullName } from './search.js';
import { mentionOf } from './trace.js';

const SHORT = 8; // rows shown before "Show more"
const LONG = 200;

export class Panel {
  constructor(app) {
    this.app = app;
    this.box = $('card');
  }

  show(node) {
    const { app } = this;
    let content;
    if (app.path) content = this.path(app.path);
    else if (!node || node === app.root) content = this.overview();
    else if (node.type === 'dir') content = this.folder(node);
    else if (node.type === 'file') content = this.file(node);
    else content = this.symbol(node);
    this.box.replaceChildren(...content.flat(Infinity).filter(Boolean));
    this.box.scrollTop = 0;
  }

  // ---- parts -----------------------------------------------------------------------------------------
  chip(n) {
    const { app } = this;
    const region = isShown(n, app.root) && (n.type === 'sym' ? n.file : n).region;
    const faded = (n.type === 'sym' ? n.file : n).cls > 0;
    const round = n.type === 'sym' && /func|method|macro/.test(n.kind);
    return h('i', {
      class: round ? 'chip round' : 'chip',
      style: region && !faded ? `background:${app.view.theme.edge(region.hue)}` : null,
    });
  }
  name(n) {
    if (n.type === 'dir') return n.path || n.name;
    if (n.type === 'file' || !n.recv) return n.name;
    return [h('em', {}, `${n.recv}.`), n.name];
  }
  row(n, { count = '', note = '', name = this.name(n) } = {}) {
    const { app } = this;
    const hint = (node) => () => {
      app.view.hint = node && isShown(node, app.root) ? node : null;
      app.view.redraw();
    };
    return h(
      'button',
      { class: 'row', onclick: () => app.go(n), onpointerenter: hint(n), onpointerleave: hint(null) },
      this.chip(n),
      h('b', {}, name),
      h('span', {}, count),
      note && h('small', {}, h('bdi', {}, note)),
    );
  }
  section(title, items, make, { tone = null, max = SHORT } = {}) {
    if (!items.length) return [];
    const { words } = this.app;
    const list = h('div', {}, items.slice(0, max).map(make));
    const rest = items.slice(max, max + LONG);
    if (rest.length) {
      const more = h(
        'button',
        { class: 'more', onclick: () => more.replaceWith(...rest.map(make)) },
        words.more(num(rest.length)),
      );
      list.append(more);
    }
    return [h('h2', { class: tone }, title, h('small', {}, num(items.length))), list];
  }
  relations(n) {
    const { app } = this;
    const { words } = app;
    const rel = relationsOf(app.graph, app.root, n);
    const make = ([t, count]) => {
      let note = '';
      if (t.type === 'sym' && t.file !== n.file) note = t.file.path;
      if (t.type === 'file') note = t.dir;
      return this.row(t, { count: num(count), note });
    };
    return [
      this.section(words.usedBy, rel.in, make, { tone: 'in' }),
      rel.hidden > 0 && h('p', { class: 'sub' }, words.hidden(rel.hidden)),
      !rel.in.length && !rel.hidden && n.type === 'sym' && h('p', { class: 'sub' }, words.unused),
      this.section(words.uses, rel.out, make, { tone: 'out' }),
    ];
  }
  /** Who implements or extends a type or method, and what it implements or extends itself. */
  family(n) {
    const { app } = this;
    const { words } = app;
    const make = (s) => this.row(s, { note: s.file.path });
    const shown = (list) => list.filter((s) => isShown(s, app.root));
    const abstract = n.kind === 'interface' || (n.up >= 0 && app.graph.syms[n.up].kind === 'interface');
    return [
      this.section(abstract ? words.subs : words.heirs, shown(n.subs), make, { tone: 'in' }),
      this.section(words.bases, shown(n.bases), make, { tone: 'out' }),
    ];
  }
  libraries(n) {
    const names = librariesOf(n).slice(0, 14);
    if (!names.length) return [];
    return [
      h('h2', {}, this.app.words.external),
      h(
        'div',
        { class: 'tags' },
        names.map((s) => h('span', {}, s)),
      ),
    ];
  }
  /** What changed inside a node since the revision the map was compared with. */
  changes(n) {
    const { app } = this;
    const { words, graph } = app;
    if (!graph.changes) return [];
    const { since, removed, unseen } = graph.changes;
    if (n.type === 'file') {
      const list = n.syms.filter((s) => s.changed && s.kind !== 'proto');
      return this.section(words.changedHere, list, (s) => this.row(s), { tone: 'change' });
    }
    const files = filesIn(n).filter((f) => f.changed);
    const make = (f) => this.row(f, { count: words.changedCount(num(f.changedLines)), note: f.dir });
    const list = this.section(
      words.changes(since),
      files.sort((a, b) => b.changedLines - a.changedLines),
      make,
      { tone: 'change' },
    );
    if (n !== app.root) return list;
    const names = (all) => all.slice(0, 12).join(', ') + (all.length > 12 ? ', …' : '');
    return [
      list,
      !files.length && !removed.length && !unseen.length && h('p', { class: 'sub' }, words.noChanges(since)),
      removed.length > 0 && h('p', { class: 'sub' }, words.removed(names(removed))),
      unseen.length > 0 && h('p', { class: 'sub' }, words.unseen(names(unseen))),
    ];
  }
  /** Things to do with the selected node. */
  actions(n) {
    const { app } = this;
    return h('div', { class: 'actions' }, h('button', { onclick: () => app.finder.askTarget(n) }, app.words.trace));
  }
  facts(...parts) {
    return h('div', { class: 'sub' }, parts.filter(Boolean).join(', '));
  }

  // ---- cards -----------------------------------------------------------------------------------------
  folder(n) {
    const { words } = this.app;
    return [
      h('h1', {}, n.name),
      this.facts(n.path !== n.name && n.path, `${num(n.count)} ${words.files}`, `${num(n.lines)} ${words.lines}`),
      n.doc && h('p', {}, n.doc),
      this.actions(n),
      this.changes(n),
      this.relations(n),
      this.section(words.api, publicFace(n), ([s, count]) => this.row(s, { count: num(count), note: s.file.path })),
      this.libraries(n),
    ];
  }
  file(n) {
    const { words } = this.app;
    const top = n.syms.filter((s) => s.up < 0 && s.kind !== 'proto');
    return [
      h('h1', {}, n.name),
      this.facts(n.dir, `${num(n.lines)} ${words.lines}`),
      n.doc && h('p', {}, n.doc),
      this.actions(n),
      this.changes(n),
      this.section(words.contents, top, (s) => this.row(s, { count: s.weight ? num(s.weight) : '' }), { max: 14 }),
      this.relations(n),
      this.libraries(n),
    ];
  }
  symbol(n) {
    const { app } = this;
    const doc = docOf(n);
    return [
      h('h1', {}, fullName(n)),
      h(
        'div',
        { class: 'sub' },
        `${app.words.kinds[n.kind]}, `,
        h('button', { onclick: () => app.go(n.file) }, `${n.file.path}:${n.line + 1}`),
      ),
      doc && h('p', {}, doc),
      h('pre', {}, signature(n)),
      this.actions(n),
      this.family(n),
      this.relations(n),
    ];
  }
  path({ from, to, steps }) {
    const { app } = this;
    const { words } = app;
    const title = (n) => (n.type === 'sym' ? fullName(n) : n.name);
    const again = h('div', { class: 'actions' }, h('button', { onclick: () => app.trace(to, from) }, words.reverse));
    if (!steps) return [h('h1', {}, words.path), h('p', {}, words.noPath(title(from), title(to))), again];
    const rows = steps.map(({ node, how }, i) => {
      const next = steps[i + 1];
      const line = next && next.how === 'uses' ? mentionOf(node, next.node) : null;
      const f = node.type === 'sym' ? node.file : node;
      const note = `${f.path}:${(line ?? node.line ?? 0) + 1}`;
      const name = how === 'implemented' ? [h('em', {}, `${words.implementedBy} `), this.name(node)] : this.name(node);
      const row = this.row(node, { name, note });
      row.firstChild.replaceWith(h('i', { class: 'step' }, String(i + 1)));
      return row;
    });
    return [
      h('h1', {}, words.path),
      h('div', { class: 'sub' }, words.pathNote(title(from), title(to))),
      h('div', { class: 'steps' }, rows),
      again,
    ];
  }
  overview() {
    const { app } = this;
    const { graph, root, words } = app;
    const byLang = new Map();
    let total = 0;
    for (const f of graph.files) {
      if (!f.lang || !f.parent) continue;
      byLang.set(f.lang, (byLang.get(f.lang) || 0) + f.lines);
      total += f.lines;
    }
    const langs = [...byLang].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const hot = graph.syms
      .filter((s) => s.file.cls === 0 && s.file.parent && s.weight)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 60);
    return [
      h('h1', {}, graph.model.name),
      this.facts(`${num(root.count)} ${words.files}`, `${num(root.lines)} ${words.lines}`, graph.model.commit),
      root.doc && h('p', {}, root.doc),
      h(
        'div',
        { class: 'bar' },
        langs.map(([, n], i) => h('i', { style: `width:${(100 * n) / total}%;opacity:${1 - i * 0.21}` })),
      ),
      h(
        'div',
        { class: 'key' },
        langs.map(([lang, n]) => h('span', {}, h('b', {}, lang), ` ${percent(n / total)}`)),
      ),
      h('p', { class: 'sub' }, `${words.help} ${words.order}`),
      this.changes(root),
      this.section(words.entry, entryPoints(graph), (s) => this.row(s, { name: s.file.path }), { max: 6 }),
      this.section(words.leaned, mostLeanedOn(graph), ([r, n]) => this.row(r, { count: words.leanedNote(n) })),
      this.section(words.hot, hot, (s) => this.row(s, { count: num(s.weight), note: s.file.path })),
      this.libraries(root),
    ];
  }
}

function percent(x) {
  return `${(100 * x).toFixed(x < 0.1 ? 1 : 0)}%`;
}
