// The panel on the right: what the selected thing is, what it uses and what uses it.
import { $, h, num } from './dom.js';
import { callsIn, runOf } from './calls.js';
import { circlesOf, namelessIn, riskyIn } from './doubts.js';
import { docOf, importLine, signature } from './excerpt.js';
import { CLASS_NAME, fileOf, filesIn } from './graph.js';
import {
  between,
  entryPoints,
  isShown,
  importersOf,
  librariesOf,
  mostLeanedOn,
  publicFace,
  purposeOf,
  reachOf,
  relationsOf,
  spreadOut,
} from './relations.js';
import { LANG_NAMES } from './strings.js';
import { isFunction, isTypeSymbol, signOf, titleOf } from './symbols.js';
import { findPath, meetingPoint, mentionOf } from './trace.js';

const SHORT = 8; // rows shown before "Show more"
const LONG = 200; // and how many more each time after that
const FEW_FILES = 4; // fewer need nobody to show one around
const MANY_ARROWS = 40; // more on the map at once cannot be told apart

export class Panel {
  constructor(app) {
    this.app = app;
    this.box = $('card');
    this.about = ''; // what the card is about
    this.mouse = [0, 0];
    this.still = null; // where the mouse was when the card changed under it: only a mouse that moves points at something
    addEventListener(
      'pointermove',
      (e) => {
        this.mouse = [e.clientX, e.clientY];
        if (!this.still || Math.hypot(e.clientX - this.still[0], e.clientY - this.still[1]) < 3) return;
        this.still = null;
        this.box.classList.remove('still');
      },
      true,
    );
    this.inOrder = false; // what a function uses: as it is written, or most used first
    this.opened = new Map(); // title of a section -> rows shown, while it is about that
  }

  show(node) {
    const { app } = this;
    const { pair } = app;
    const about = JSON.stringify(pair ? [app.nameOf(pair.from), app.nameOf(pair.to), 'steps' in pair] : node && app.nameOf(node));
    const top = about === this.about ? this.box.scrollTop : 0; // the code changed, the reader is still here
    if (about !== this.about) this.opened.clear();
    this.about = about;
    let content;
    if (app.pair) content = 'steps' in app.pair ? this.path(app.pair) : this.arrow(app.pair);
    else if (!node || node === app.root) content = this.overview();
    else if (node.type === 'dir') content = this.folder(node);
    else if (node.type === 'file') content = this.file(node);
    else content = this.symbol(node);
    const focused = this.box.contains(document.activeElement);
    this.box.replaceChildren(...content.flat(Infinity).filter(Boolean));
    if (focused) this.box.querySelector('h1').focus(); // or the keyboard would start from the top of the page
    this.box.scrollTop = top;
    this.still = this.mouse;
    this.box.classList.add('still');
    this.peek(node);
  }
  /** On a phone the panel is folded away; one line says what was tapped. */
  peek(node) {
    const { app } = this;
    const { words } = app;
    const shown = app.pair || (node && node !== app.root && node === app.view.selected);
    document.body.classList.toggle('peeking', Boolean(shown));
    if (!shown) return;
    let facts;
    if (app.pair && 'steps' in app.pair) facts = app.pair.steps ? words.steps(app.pair.steps.length) : words.noSteps;
    else if (app.pair) facts = words.references(between(app.graph, app.pair.from, app.pair.to).total);
    else {
      const rel = app.relations(node);
      const fact = (tone, text) => h('span', {}, h('i', { class: tone }), text);
      facts = [fact('in', words.sideUsedBy(rel.in.length)), fact('out', words.sideUses(rel.out.length))];
    }
    const name = app.pair ? `${titleOf(app.pair.from)} → ${titleOf(app.pair.to)}` : titleOf(node);
    $('peek').replaceChildren(h('b', {}, name), ...[facts].flat().map((x) => (typeof x === 'string' ? h('span', {}, x) : x)));
    $('peek').title = words.details;
  }
  heading(text) {
    // A long name may break where one of its words begins.
    const words = text.split(/(?<=[._/])(?=.)|(?<=[a-z\d])(?=[A-Z])/);
    return h(
      'h1',
      { tabindex: '-1' },
      words.flatMap((w, i) => (i ? [h('wbr'), w] : [w])),
    );
  }

  // ---- parts -----------------------------------------------------------------------------------------
  chip(n) {
    const { app } = this;
    const { theme, heat } = app.view;
    const box = n.type === 'sym' ? n.file : n;
    const region = isShown(n, app.root) && box.region;
    const round = isFunction(n) || n.kind === 'macro';
    const level = heat && region ? heat.hottest(box) : null;
    const colour = heat ? theme.heat[level] : region && !box.cls && theme.edge(region.hue);
    return h('i', {
      class: round ? 'chip round' : 'chip',
      style: colour ? `background:${colour}${heat ? ';--rim:var(--edge)' : ''}` : null,
    });
  }
  name(n) {
    if (n.type === 'dir') return wayTo(n);
    if (n.type === 'file') return n.name;
    // The end of a long class name, or there would be no room for the name itself.
    const owner = n.recv?.length > 24 ? `…${n.recv.slice(-20)}` : n.recv;
    return [owner && h('em', {}, `${owner}.`), n.name, h('em', {}, signOf(n))];
  }
  row(n, { count = '', note = '', about = '', name = this.name(n), go = () => this.app.go(n) } = {}) {
    const { app } = this;
    const hint = (node) => () => {
      const hinted = node && !this.still && isShown(node, app.root) ? node : null;
      if (hinted === app.view.hint) return;
      app.view.hint = hinted;
      app.view.redraw();
    };
    return h(
      'button',
      {
        class: 'row',
        title: (n.type === 'sym' ? signOf(n) && titleOf(n) : n.type === 'dir' && name !== n.path && n.path) || null,
        onclick: () => app.once(go),
        onpointermove: hint(n),
        onpointerleave: hint(null),
      },
      this.chip(n),
      h('b', {}, name),
      h('span', {}, count),
      note && h('small', {}, h('bdi', {}, note)),
      about && h('small', { class: 'about', title: about }, about),
    );
  }
  /** `unit` says what the numbers in the rows count. */
  section(title, items, make, { tone = null, max: least = SHORT, unit = null, total = true } = {}) {
    if (!items.length) return [];
    const max = this.opened.get(title) || least;
    const { words } = this.app;
    const list = h('div', {}, items.slice(0, max).map(make));
    const offer = (from) => {
      if (from >= items.length) return;
      const next = items.slice(from, from + LONG);
      const more = h('button', { class: 'more' }, words.more(next.length));
      more.addEventListener('click', () => {
        const rows = next.map(make);
        more.replaceWith(...rows);
        this.opened.set(title, from + LONG);
        rows[0].focus();
        offer(from + LONG);
      });
      list.append(more);
    };
    offer(max);
    const head = [title, total && h('small', {}, num(items.length)), unit && h('small', { class: 'unit' }, unit)];
    return [h('h2', { class: tone }, head), list];
  }
  /** One of the things that a file or a class holds. */
  listed(s) {
    return this.row(s, { name: [s.name, h('em', {}, signOf(s))], count: num(s.weight || 0) });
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
      this.section(words.usedBy, rel.in, make, { tone: 'in', unit: words.counted }),
      rel.in.length > 0 && this.reach(n),
      rel.hidden.map((k, c) => k > 0 && this.absent(k, c)),
      !rel.in.length && !rel.hidden.some(Boolean) && n.type === 'sym' && this.withoutUsers(n),
      this.usesOf(n, rel, make),
      rel.away.map((k, c) => k > 0 && this.absent(k, c)),
    ];
  }
  /** How many more depend on it without naming it. */
  reach(n) {
    const { app } = this;
    const { others, folders } = reachOf(app.graph, app.root, n);
    return others > 0 && h('p', { class: 'sub' }, app.words.reach(others, folders));
  }
  /** Nobody names it. It may be used all the same: by whoever makes one, or whoever knows what it implements. */
  withoutUsers(n) {
    const { words, graph, root } = this.app;
    const bases = n.bases.filter((b) => isShown(b, root) && isFunction(b));
    if (bases.length) return this.section(words.calledThrough, bases, (b) => this.row(b, { note: b.file.path, count: num(b.weight) }), { tone: 'in', total: false }); // prettier-ignore
    const owner = n.up >= 0 ? graph.syms[n.up] : null;
    const isMaker = n.kind === 'constructor' || /^(constructor|__init__|__construct)$/.test(n.name);
    if (isMaker && owner?.weight) return [h('p', { class: 'sub' }, words.runsFor(owner.name)), this.row(owner, { count: num(owner.weight) })]; // prettier-ignore
    return h('p', { class: 'sub' }, words.unused);
  }
  usesOf(n, rel, make) {
    const { app } = this;
    const { words } = app;
    const calls = isFunction(n) ? callsIn(app.graph, n) : [];
    const list = this.section(words.uses, rel.out, make, { tone: 'out', unit: calls.length > 1 ? null : words.counted });
    if (calls.length < 2 || !list.length) return list;
    const show = (inOrder) => () => {
      this.inOrder = inOrder;
      this.show(n);
      this.box.querySelector('.order [aria-pressed=true]').focus();
    };
    const choice = (inOrder, text) =>
      h('button', { 'aria-pressed': String(this.inOrder === inOrder), onclick: show(inOrder) }, text);
    const order = h('span', { class: 'order' }, choice(false, words.byNumber), choice(true, words.inOrder));
    const [head, rows] = list;
    if (this.inOrder) head.querySelector('small').textContent = num(calls.length);
    head.append(order);
    return [head, this.inOrder ? this.calls(calls, [n]) : rows];
  }
  /** Rows of calls that unfold into what is called from there. `above` are those that led here. */
  calls(list, above) {
    const { app } = this;
    const { words, graph } = app;
    const from = above.at(-1);
    const make = ({ node, line, count, how }) => {
      const note = node.file === from.file ? '' : node.file.path;
      const name = how ? [h('em', {}, `${words.implementedBy} `), this.name(node)] : this.name(node);
      const row = this.row(node, { name, count: count > 1 ? `×${count}` : '', note });
      const at = h('button', { class: 'at', title: `${from.file.path}:${line + 1}`, onclick: () => app.once(() => app.goLine(from.file, line)) }, num(line + 1)); // prettier-ignore
      const next = above.includes(node)
        ? []
        : [...(isFunction(node) ? node.subs : []).filter((s) => isShown(s, app.root)).map((s) => ({ node: s, line: s.line, count: 1, how: 'implemented' })), ...(runOf(graph, node) ? callsIn(graph, runOf(graph, node)) : [])]; // prettier-ignore
      const box = h('div', { class: 'call' }, how ? h('span', {}) : at, row);
      if (!next.length) return box;
      const more = h('button', { class: 'unfold', 'aria-expanded': 'false', 'aria-label': words.unfold(titleOf(node)) }, '▸');
      more.addEventListener('click', () => {
        const isOpen = more.getAttribute('aria-expanded') === 'true';
        more.setAttribute('aria-expanded', String(!isOpen));
        if (isOpen) box.nextSibling.remove();
        else box.after(h('div', { class: 'deeper' }, this.calls(next, [...above, node])));
      });
      box.append(more);
      return box;
    };
    return h('div', { class: 'calls' }, list.map(make));
  }
  /** Why some of these are not on the map: their class is off, or only a part of the repository is shown. */
  absent(count, cls) {
    const { words, shown } = this.app;
    const kind = words[CLASS_NAME[cls]];
    if (shown[cls]) return h('p', { class: 'sub' }, words.outside(count, kind));
    return h('button', { class: 'more', onclick: () => this.app.setClass(cls, true) }, words.hidden(count, kind));
  }
  /** Who implements or extends a type or method, and what it implements or extends itself. */
  family(n) {
    const { app } = this;
    const { words } = app;
    const make = (s) => this.row(s, { note: s.file.path });
    const whole = n.parts?.[0] || n;
    const shown = (list) => list.filter((s) => isShown(s, app.root));
    const abstract = n.kind === 'interface' || (n.up >= 0 && app.graph.syms[n.up].kind === 'interface');
    return [
      this.section(abstract ? words.subs : words.heirs, shown(whole.subs), make, { tone: 'in' }),
      this.section(words.bases, shown(whole.bases), make, { tone: 'out' }),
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
        names.map((s) =>
          h(
            'button',
            { title: this.app.words.importedBy(s), 'aria-expanded': 'false', onclick: (e) => this.importers(n, s, e) },
            s,
          ),
        ),
      ),
    ];
  }
  /** Below the packages: the files that import this one, or none of them if they were there already. */
  importers(n, name, { currentTarget: tag }) {
    const all = tag.parentElement;
    const wasOpen = tag.getAttribute('aria-expanded') === 'true';
    all.parentElement.querySelector('.importers')?.remove();
    for (const other of all.children) other.setAttribute('aria-expanded', String(other === tag && !wasOpen));
    if (wasOpen) return;
    const files = importersOf(n, name).filter((f) => isShown(f, this.app.root));
    const make = (f) => {
      return this.row(f, { note: f.dir, go: () => this.app.goLine(f, importLine(f.src, name)) });
    };
    all.after(h('div', { class: 'importers' }, this.section(this.app.words.importedBy(name), files, make)));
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
    const make = (f) => this.row(f, { count: words.lines(f.changedLines), note: f.dir });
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
  /** When something last changed, and for a file how often. */
  changedWhen(n) {
    const { words, graph } = this.app;
    const { history } = graph.model;
    const known = history && filesIn(n).filter((f) => f.history);
    if (!known?.length) return '';
    const back = (days) => history.asOf - days * 86400;
    const days = known.map((f) => f.history[0]).filter((d) => d >= 0);
    let when = '';
    if (days.length) when = words.lastChange(back(days.reduce((a, b) => Math.min(a, b))));
    else if (history.from !== null) when = words.noChange(back(history.from));
    if (n.type === 'dir') return when;
    return [when, words.commits(n.history[1], history.days)].filter(Boolean).join(' · ');
  }
  /** The files that changed most often. */
  restless(n) {
    const { app } = this;
    const { words } = app;
    const { history } = app.graph.model;
    if (!history) return [];
    const files = filesIn(n).filter((f) => f.history?.[1] > 1);
    return this.section(
      words.restless,
      files.sort((a, b) => b.history[1] - a.history[1]),
      (f) => this.row(f, { count: num(f.history[1]), note: f.dir }),
      { unit: words.countedCommits(history.days), total: false, max: app.view.heat ? SHORT : 5 },
    );
  }
  /** What to look at when taking this over: folders in a circle, and what nothing names. The second takes a while. */
  doubts() {
    const { app } = this;
    const { words, graph, root } = app;
    const circles = circlesOf(graph, root);
    const make = ({ from, to, count, back }) => {
      const [a, b] = [from, to].map((d) => d.path.split('/'));
      let same = 0;
      while (same < Math.min(a.length, b.length) - 1 && a[same] === b[same]) same++;
      const [one, other] = [a, b].map((path) => path.slice(same).join('/'));
      return this.row(from, {
        name: `${one} ⇄ ${other}`,
        count: num(count),
        note: a.slice(0, same).join('/'),
        about: words.circle(one, other, count, back),
        go: () => app.showArrow(from, to, { fly: true }),
      });
    };
    const { history } = graph.model;
    const risky = ({ file, commits, users }) =>
      this.row(file, { note: file.dir, about: words.risk(words.commits(commits, history.days), users, file.lines) });
    const known = [
      this.section(words.circles, circles, make, { max: 5 }),
      this.section(words.risky, history ? riskyIn(graph, root) : [], risky, { max: 5 }),
    ];
    // Told again when the panel is made anew, or it would be gone at the next change of the window.
    if (this.opened.has(words.findNameless)) return [...known, this.nameless()];
    const ask = h('button', { class: 'more' }, words.findNameless);
    ask.addEventListener('click', () => {
      this.opened.set(words.findNameless, 1);
      ask.replaceWith(...this.nameless());
    });
    return [...known, h('p', {}, ask)];
  }
  nameless() {
    const { words, graph, root } = this.app;
    const all = namelessIn(graph, root);
    const make = (s) => this.row(s, { count: num(s.l1 - s.l0 + 1), note: s.file.path });
    const list = this.section(words.nameless, all, make, { unit: words.countedLines }).flat();
    return [...list, h('p', { class: 'sub' }, all.length ? words.namelessNote : words.noNameless)];
  }
  /** The parts of a folder, the largest first, each with what it is for. */
  parts(list) {
    const { words } = this.app;
    const make = (n) => {
      const why = purposeOf(n);
      return this.row(n, { count: num(n.lines), about: why && (why.doc || words.offers(why.names.join(words.comma))) });
    };
    const all = list.toSorted((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1));
    return this.section(words.inside, all, make, { max: 5, unit: words.countedLines });
  }
  /** Things to do with the selected node. */
  actions(n) {
    const { app } = this;
    const isAlone = app.only && app.findNamed(app.only) === n;
    return h(
      'div',
      { class: 'actions' },
      h('button', { onclick: () => app.finder.askTarget(n) }, app.words.trace),
      isAlone
        ? h('button', { onclick: () => app.isolate(null) }, app.words.isolateEnd)
        : h('button', { onclick: () => app.isolate(n) }, app.words.isolate),
    );
  }
  facts(...parts) {
    return h('div', { class: 'sub' }, parts.filter(Boolean).join(this.app.words.comma));
  }
  /** Paragraphs of a comment, one by one. */
  prose(text) {
    return text ? text.split('\n').map((t) => h('p', {}, t)) : [];
  }

  // ---- cards -----------------------------------------------------------------------------------------
  folder(n) {
    const { app } = this;
    const { words } = app;
    return [
      // A name like v1 says little on its own.
      this.heading(n.name.length > 3 ? n.name : lastTwo(n)),
      this.facts(n.path !== n.name && n.path, words.files(n.count), words.lines(n.lines)),
      this.facts(this.changedWhen(n)),
      this.prose(n.doc),
      this.actions(n),
      this.changes(n),
      app.view.heat && this.restless(n),
      this.parts(n.kids),
      this.relations(n),
      this.section(words.api, publicFace(n), ([s, count]) => this.row(s, { count: num(count), note: s.file.path }), {
        unit: words.counted,
      }),
      this.libraries(n),
    ];
  }
  file(n) {
    const { words } = this.app;
    const top = contentsOf(n);
    const all = top.length === 1 ? [...top, ...membersIn(top[0])] : top;
    return [
      this.heading(n.name),
      this.facts(n.dir, words.lines(n.lines)),
      this.facts(this.changedWhen(n)),
      this.prose(n.doc),
      this.actions(n),
      this.changes(n),
      this.section(words.contents, all, (s) => this.listed(s), { max: 14, unit: words.counted }),
      this.relations(n),
      this.libraries(n),
    ];
  }
  symbol(n) {
    const { app } = this;
    const doc = docOf(n);
    return [
      this.heading(titleOf(n)),
      h(
        'div',
        { class: 'sub' },
        app.words.kinds[n.kind] + app.words.comma,
        h('button', { onclick: () => app.go(n.file) }, `${n.file.path}:${n.line + 1}`),
      ),
      this.prose(doc),
      signature(n) !== n.name && h('pre', {}, signature(n)),
      this.actions(n),
      this.section(
        app.words.parts,
        (n.parts || []).filter((s) => s !== n),
        (s) => this.row(s, { name: s.file.name, note: s.file.dir }),
      ),
      this.section(app.words.members, membersIn(n), (s) => this.listed(s), { max: 14, unit: app.words.counted }),
      this.family(n),
      this.relations(n),
    ];
  }
  path({ from, to, steps }) {
    const { app } = this;
    const { words } = app;
    const again = h(
      'div',
      { class: 'actions' },
      h('button', { onclick: () => app.trace(to, from) }, words.reverse),
      h('button', { id: 'done', onclick: () => app.select(null) }, words.done),
    );
    if (!steps) {
      const back = findPath(app.graph, app.root, to, from);
      if (back)
        return [
          this.heading(words.path),
          h('p', {}, words.noPath(titleOf(from), titleOf(to)), words.space, words.wayBack(titleOf(to), titleOf(from))),
          h('div', { class: 'steps' }, this.steps(back)),
          again,
        ];
      const start = meetingPoint(app.graph, app.root, from, to);
      const ways = start ? [from, to].map((n) => findPath(app.graph, app.root, start, n)) : [];
      return [
        this.heading(words.path),
        h('p', {}, words.noPath(titleOf(from), titleOf(to))),
        ways.length > 0 && h('p', {}, words.meeting(titleOf(start))),
        ways.map((way) => way && h('div', { class: 'steps' }, this.steps(way))),
        again,
      ];
    }
    return [
      this.heading(words.path),
      h('div', { class: 'sub' }, words.pathNote(titleOf(from), titleOf(to))),
      h('div', { class: 'steps' }, this.steps(steps)),
      again,
    ];
  }
  /** The rows of a path, each with the line that leads on. */
  steps(steps) {
    const { app } = this;
    const { words } = app;
    return steps.map(({ node, how }, i) => {
      const next = steps[i + 1];
      const line = next && next.how === 'uses' ? mentionOf(node, next.node) : null;
      const f = node.type === 'sym' ? node.file : node;
      const note = `${f.path}:${(line ?? node.line ?? 0) + 1}`;
      const name = how === 'implemented' ? [h('em', {}, `${words.implementedBy} `), this.name(node)] : this.name(node);
      const row = this.row(node, { name, note, go: () => (line === null ? app.go(node) : app.goLine(f, line)) });
      row.firstChild.replaceWith(h('i', { class: 'step' }, String(i + 1)));
      return row;
    });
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
    const langs = [...byLang]
      .filter(([, n]) => n >= total / 2000) // of less, 0.0% is all there is to say
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const hot = graph.syms
      .filter((s) => s.file.cls === 0 && s.file.parent && s.weight)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 60);
    const libraries = this.libraries(root);
    const leaned = mostLeanedOn(graph);
    const entries = entryPoints(graph).filter((n) => !app.only || isShown(n, root));
    return [
      this.heading(graph.model.name),
      this.facts(words.files(root.count), words.lines(root.lines), graph.model.commit && words.commit(graph.model.commit)),
      this.prose(root.doc),
      !app.tour.isOn &&
        root.count >= FEW_FILES &&
        h('div', { class: 'actions' }, h('button', { class: 'tour', onclick: () => app.tour.start() }, words.tourStart)),
      langs.length > 1 &&
        langs[0][1] < total * 0.9 &&
        h(
          'div',
          { class: 'bar' },
          langs.map(([, n], i) => h('i', { style: `width:${(100 * n) / total}%;opacity:${1 - i * 0.21}` })),
        ),
      h(
        'div',
        { class: 'key' },
        langs.map(([lang, n]) => h('span', {}, h('b', {}, LANG_NAMES[lang] || lang), ` ${percent(n / total)}`)),
      ),
      h(
        'p',
        { class: 'sub' },
        [
          matchMedia('(pointer: coarse)').matches ? words.helpTouch : words.help,
          words.order,
          ...(app.view.heat ? [] : [words.colours]),
        ].join(words.space),
      ),
      this.changes(root),
      app.view.heat && this.restless(root),
      this.parts(root.regions),
      this.arrows(),
      this.section(words.entry, entries, (n) => this.row(n, { name: fileOf(n).path }), { max: 6 }),
      this.section(leaned.byFile ? words.leanedFiles : words.leaned, leaned.areas, ([r, n]) =>
        this.row(r, { count: leaned.byFile ? words.files(n) : words.leanedNote(n) }),
      ),
      this.section(words.hot, hot, (s) => this.row(s, { count: num(s.weight), note: s.file.path }), {
        unit: words.counted,
        total: false,
      }),
      !app.view.heat && this.restless(root),
      this.doubts(),
      libraries,
      h(
        'p',
        { class: 'sub made' },
        h('a', { href: 'https://github.com/wlog106/cbvisual', target: '_blank', rel: 'noopener' }, words.madeWith),
      ),
    ];
  }
  /** The heaviest arrows by name, and how many of them to draw. */
  arrows() {
    const { app } = this;
    const { words, view, root } = app;
    const all = root.areaLinks;
    if (!all.length) return [];
    const most = Math.min(all.length, MANY_ARROWS);
    const count = h('label', { class: 'sub', for: 'arrows' });
    const about = h('div', { class: 'sub', id: 'arrows-about' }); // below the slider, which must not move under the hand
    const say = () => {
      const n = Math.min(view.arrowCount, all.length);
      const drawn = new Set(spreadOut(all, n));
      const missed = all.slice(0, n).find((link) => !drawn.has(link));
      count.textContent = words.arrowCount(n, all.length);
      about.textContent = missed ? words.arrowSpread(missed[1].name) : '';
    };
    say();
    const slider = h('input', { type: 'range', id: 'arrows', min: 0, max: most, title: words.arrowCountLabel });
    slider.value = view.arrowCount;
    slider.addEventListener('input', () => {
      view.arrowCount = Number(slider.value);
      say();
      view.redraw();
    });
    const make = ([a, b, n]) => {
      const over = (on) => () => {
        if (on && (this.still || (view.over?.a === a && view.over.b === b))) return;
        view.over = on ? { a, b } : null;
        view.redraw();
      };
      return h(
        'button',
        {
          class: view.heat ? 'row plain' : 'row',
          onclick: () => app.once(() => app.showArrow(a, b, { fly: true })),
          onpointermove: over(true),
          onpointerleave: over(false),
        },
        !view.heat && this.chip(a),
        h('b', {}, a.name === b.name ? `${lastTwo(a)} → ${lastTwo(b)}` : `${a.name} → ${b.name}`),
        h('span', {}, num(n)),
      );
    };
    return [
      this.section(words.arrows, all, make, { max: 6, unit: words.counted, total: false }),
      all.length > 6 && [count, slider, about],
    ];
  }
  /** What is behind one arrow. */
  arrow({ from, to }) {
    const { app } = this;
    const { words, graph } = app;
    const { total, targets, users } = between(graph, from, to);
    const back = between(graph, to, from).total;
    const place = (n) => (n.type === 'dir' ? n.path : titleOf(n));
    return [
      this.heading(`${titleOf(from)} → ${titleOf(to)}`),
      h('div', { class: 'sub' }, words.arrowNote(total, place(from), place(to))),
      back > 0 && h('div', { class: 'actions' }, h('button', { onclick: () => app.showArrow(to, from) }, words.otherWay(back))),
      this.section(words.arrowTargets, targets, ([t, n]) => this.row(t, { count: num(n), note: t.file?.path || t.dir }), {
        unit: words.counted,
      }),
      this.section(words.arrowUsers, users, ([u, t]) => {
        const line = mentionOf(u, t) ?? u.line ?? 0;
        const f = fileOf(u);
        const name = [this.name(u), h('em', {}, ` → ${t.name}`)];
        return this.row(u, { name, note: `${f.path}:${line + 1}`, go: () => app.goLine(f, line) });
      }),
    ];
  }
}

const LONG_WAY = 34; // letters: more do not fit in a row of the panel
/** A folder by the names it has on the map: extensions/servlet, not extensions/servlet/src/com/google/inject/servlet. */
function wayTo(n) {
  const names = [];
  for (let d = n; d?.path; d = d.parent) names.unshift(d.name);
  const way = names.join('/') || n.name;
  const parts = way.split('/');
  // Cut at its end, the way to one folder looks like the way to the next. What is left out is in the tip.
  return way.length > LONG_WAY && parts.length > 3 ? `${parts[0]}/…/${parts.slice(-2).join('/')}` : way;
}

/** For names that say too little: core/api instead of api. */
function lastTwo(n) {
  return n.parent?.path ? `${n.parent.name}/${n.name}` : n.name;
}

/**
 * What a file holds, each name once. A header has its declarations; elsewhere those only announce
 * what comes later. A macro that keeps a header from being read twice is nobody's business.
 */
function contentsOf(f) {
  const out = new Map();
  const guard = (s) =>
    s.kind === 'macro' && !s.weight && new RegExp(`#\\s*ifndef\\s+${s.name}\\s+#\\s*define\\s+${s.name}\\s`).test(f.src);
  const header = /\.(h|hh|hpp|hxx)$/.test(f.name);
  for (const s of f.syms) {
    const name = s.name + signOf(s).replace(/:\d+$/, ''); // overloads are several things, other branches of an #if are not
    const known = out.get(name);
    if (s.up >= 0 || (s.kind === 'proto' && !header) || (known && (known.kind !== 'proto' || s.kind === 'proto')) || guard(s))
      continue;
    out.set(name, s);
  }
  // What does something comes before what it does it with.
  const rank = (s) => (isTypeSymbol(s) ? 0 : isFunction(s) ? 1 : 2);
  return [...out.values()].sort((a, b) => rank(a) - rank(b) || a.l0 - b.l0);
}

/** What a class holds, as it is written. */
function membersIn(s) {
  return isTypeSymbol(s) ? s.file.syms.filter((x) => x.up === s.id).sort((a, b) => a.l0 - b.l0) : [];
}

function percent(x) {
  return `${(100 * x).toFixed(x < 0.1 ? 1 : 0)}%`;
}
