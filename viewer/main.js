// Puts the pieces together and holds the state they share.
import { $, h, num, prefs } from './dom.js';
import { CLASS_NAME, CODE, Graph, fileOf } from './graph.js';
import { boxOf, layout, linesBox } from './layout.js';
import { View } from './render.js';
import { CODE_FONT, UI_FONT } from './theme.js';
import { isShown, neighbourhood, relationsOf } from './relations.js';
import { LANGUAGES } from './strings.js';
import { fullName } from './search.js';
import { findPath } from './trace.js';
import { Panel } from './panel.js';
import { Finder } from './finder.js';
import { DOUBLE_MS, Input } from './input.js';

const NARROW = 860; // below this the panel is a sheet at the bottom; the same number is in style.css
const PANEL = 352;
const HISTORY = 100;

class App {
  constructor(model) {
    this.map = $('map');
    this.graph = new Graph(model);
    this.counts = CLASS_NAME.map((_, c) => this.graph.files.filter((f) => f.cls === c).length);
    this.shown = this.counts[CODE] ? [true, false, true, false] : [true, true, true, true];
    this.only = null; // name of the node that is shown alone with its neighbours
    this.past = [];
    this.future = [];
    this.related = new Map();
    this.showingChanges = Boolean(this.graph.changes);
    this.crumbs = '';
    this.place = null; // what the view is in, for the breadcrumbs and for the panel when nothing is selected
    this.pair = null; // { from, to, steps } a path; { from, to } an arrow
    this.jumped = -Infinity;
    this.language = prefs.read().language in LANGUAGES ? prefs.read().language : 'en';
    this.mode = ['light', 'dark'].includes(prefs.read().mode) ? prefs.read().mode : 'auto';
    document.body.classList.toggle('folded', innerWidth <= NARROW);

    this.view = new View(this.map);
    this.view.relations = (n) => this.relations(n);
    this.view.onframe = () => this.showPlace();
    this.aspect = shapeOfWindow();
    this.hues = new Map();
    this.build();
    this.place = this.root;
    this.panel = new Panel(this);
    this.finder = new Finder(this);
    this.input = new Input(this);
    this.bind();
    if (innerWidth <= NARROW) this.view.arrowCount = 14;
    this.setInset();
    this.view.resize();
    this.applyMode();
    this.applyLanguage();
    this.view.cam.set(this.view.cam.fit(this.root));
    this.readAddress();
    this.view.cam.land();
    this.past.length = 0;
    this.showHistory();
  }

  get words() {
    return LANGUAGES[this.language].words;
  }
  get folded() {
    return document.body.classList.contains('folded');
  }

  // ---- map ------------------------------------------------------------------------------------------
  build() {
    this.related.clear();
    const draw = (files) => layout(this.graph.tree(this.shown, files), { aspect: this.aspect, hues: this.hues });
    this.root = draw(null);
    if (this.only) {
      const n = this.findNamed(this.only);
      if (n) this.root = draw(neighbourhood(this.graph, n));
      else this.only = null;
    }
    this.view.setRoot(this.root);
    this.crumbs = ''; // they lead to folders of the old map
    this.markChanges();
    this.showOnly();
  }
  markChanges() {
    const { changes } = this.graph;
    this.view.changes = this.showingChanges && changes ? this.graph.files.filter((f) => f.changed && f.parent) : null;
    this.view.redraw();
  }
  relations(n) {
    if (n === this.root) return null;
    if (!this.related.has(n)) this.related.set(n, relationsOf(this.graph, this.root, n));
    return this.related.get(n);
  }
  setInset() {
    const sheet = innerWidth <= NARROW;
    if (sheet) this.view.cam.inset = { l: 0, r: 0, t: 104, b: this.folded ? 64 : innerHeight * 0.42 };
    else this.view.cam.inset = { l: 0, r: (this.folded ? 0 : PANEL) + 48, t: 60, b: 54 };
  }

  // ---- keeping one's place ------------------------------------------------------------------------
  /** A name for a node that also finds it in a later map of the same repository. */
  nameOf(n) {
    if (n.type !== 'sym') return { type: n.type, path: n.path };
    const same = n.file.syms.filter((s) => fullName(s) === fullName(n));
    return { type: 'sym', path: n.file.path, name: fullName(n), nth: same.indexOf(n) };
  }
  findNamed(id) {
    if (!id) return null;
    if (id.type === 'dir') return id.path ? this.findFolder(id.path) : this.root;
    const f = this.graph.files.find((x) => x.path === id.path);
    if (!f?.parent || id.type === 'file') return f?.parent ? f : null;
    return f.syms.filter((s) => fullName(s) === id.name)[id.nth] || null;
  }
  /** Where we stand (or are flying to), in terms that outlive this layout. */
  here() {
    const { cam, selected, mark } = this.view;
    const at = cam.goal();
    let place = this.view.placeIn(at);
    if (selected && isPart(selected, place) && this.sees(selected)) place = selected; // the closest thing to hold on to
    const b = boxOf(place);
    const [ux, uy] = unitsOf(place);
    return {
      root: this.root,
      at,
      place: this.nameOf(place),
      spot: [(at[0] - b.x) / ux, (at[1] - b.y) / uy, at[2] / this.closeness(place)],
      selected: selected && this.nameOf(selected),
      line: mark ? mark.line : null,
      pair: this.pair && { traced: 'steps' in this.pair, from: this.nameOf(this.pair.from), to: this.nameOf(this.pair.to) },
      only: this.only,
    };
  }
  sees(n) {
    const { cam } = this.view;
    const r = cam.rect(n);
    return r.x < cam.w && r.y < cam.h && r.x + r.w > 0 && r.y + r.h > 0;
  }
  /** The view of an earlier `here()` on the map as it is now. */
  viewFrom({ root, at, place, spot }) {
    if (root === this.root) return at;
    const { cam } = this.view;
    const n = this.findNamed(place);
    if (!n) return cam.viewOf(this.findNamed({ type: 'file', path: place.path }) || this.root);
    const b = boxOf(n);
    const [ux, uy] = unitsOf(n);
    return [b.x + spot[0] * ux, b.y + spot[1] * uy, cam.clampK(spot[2] * this.closeness(n))];
  }
  /** A zoom that means the same after the map was laid out again: lines as high, or a box that fills the view. */
  closeness(n) {
    return n.type === 'sym' ? 1 / n.file.text.em : this.view.cam.viewOf(n)[2];
  }
  /** Select again what was selected at an earlier `here()`. */
  selectFrom({ selected, line, pair }) {
    const from = pair && this.findNamed(pair.from);
    const to = pair && this.findNamed(pair.to);
    if (from && to) this.select(null, { pair: pair.traced ? this.findPair(from, to) : { from, to } });
    else this.select(this.findNamed(selected), { line });
  }
  /** Run something that lays the map out again, and stay with what is in the middle of the view. */
  rebuild(change) {
    const stop = this.here();
    change();
    this.selectFrom(stop);
    this.view.cam.trip = null;
    this.view.cam.set(this.viewFrom(stop));
    this.view.redraw();
  }
  /** Take in a newer model of the same repository, and point out what is different. */
  update(model) {
    const before = new Map(this.graph.files.map((f) => [f.path, f.src]));
    this.rebuild(() => {
      this.graph = new Graph(model);
      this.counts = CLASS_NAME.map((_, c) => this.graph.files.filter((f) => f.cls === c).length);
      this.build();
      this.showClasses();
    });
    this.view.flash(this.graph.files.filter((f) => f.parent && before.get(f.path) !== f.src));
  }

  // ---- moving around --------------------------------------------------------------------------------
  select(n, { pair = null, line = null } = {}) {
    const { view } = this;
    const node = n === this.root ? null : n;
    if (node && line !== null) view.mark = { file: fileOf(node), line };
    else if (!node || node !== view.selected) view.mark = null;
    this.pair = pair;
    view.trail = pair?.steps || null;
    view.tie = pair && !('steps' in pair) ? { a: pair.from, b: pair.to } : null;
    view.selected = node;
    view.hint = view.hover = view.over = null;
    this.showCard();
    this.writeAddress();
    view.redraw();
  }
  showCard() {
    clearTimeout(this.cardTimer);
    this.panel.show(this.view.selected || this.place);
  }
  /** Select a node and fly to it, or to a line of it. */
  go(n, line = n.type === 'sym' ? n.line : null) {
    this.remember();
    const node = this.reveal(n);
    if (innerWidth <= NARROW) this.fold(true);
    this.select(node, { line });
    this.view.fly(this.view.cam.viewOf(node, line));
  }
  /** Go to a line of a file, and select the function or type it belongs to. */
  goLine(f, line) {
    let hit = null;
    for (const s of f.syms) if (s.l0 <= line && line <= s.l1 && (!hit || s.l1 - s.l0 <= hit.l1 - hit.l0)) hit = s;
    this.go(hit || f, line);
  }
  /** Show how one node reaches another. */
  trace(from, to) {
    this.remember();
    const pair = this.findPair(this.reveal(from), this.reveal(to));
    this.showPair(pair, pair.steps ? pair.steps.map((s) => s.node) : [pair.from, pair.to]);
  }
  findPair(from, to) {
    return { from, to, steps: findPath(this.graph, this.root, from, to) };
  }
  /** Show what an arrow stands for. */
  showArrow(from, to, { fly = false } = {}) {
    if (fly) this.remember();
    this.showPair({ from, to }, fly ? [from, to] : null);
  }
  showPair(pair, nodes) {
    this.select(null, { pair });
    if (innerWidth <= NARROW && 'steps' in pair) this.fold(false);
    if (nodes) this.view.fly(this.view.cam.fit(around(nodes), null, 0.72));
  }
  /** Make sure a node is on the map, switching on what hides it. Returns the node on that map. */
  reveal(n) {
    if (isShown(n, this.root)) return n;
    const id = this.nameOf(n);
    const f = fileOf(n);
    const stop = this.here();
    if (f.type === 'file' && !this.shown[f.cls]) this.shown = this.shown.with(f.cls, true);
    this.build();
    if (this.only && !this.findNamed(id)) {
      this.only = null;
      this.build();
    }
    this.view.cam.set(this.viewFrom(stop));
    this.showClasses();
    return this.findNamed(id) || this.root;
  }
  /** Show one node with what it uses and what uses it, and nothing else; or, with null, everything. */
  isolate(n) {
    this.remember();
    this.rebuild(() => {
      this.only = n && this.nameOf(n);
      this.build();
    });
    if (n) this.select(this.findNamed(this.only));
    this.view.fly(this.view.cam.fit(this.root));
  }
  home() {
    this.remember();
    this.select(null);
    this.view.fly(this.view.cam.fit(this.root));
  }
  zoom(factor) {
    this.view.fly(this.view.cam.zoomed(factor));
  }
  remember() {
    this.past.push(this.here());
    if (this.past.length > HISTORY) this.past.shift();
    this.future.length = 0;
    this.showHistory();
  }
  travel(from, to) {
    const stop = from.pop();
    if (!stop) return;
    to.push(this.here());
    if (JSON.stringify(stop.only) !== JSON.stringify(this.only)) {
      this.rebuild(() => {
        this.only = stop.only;
        this.build();
      });
    }
    this.selectFrom(stop);
    this.view.fly(this.viewFrom(stop));
    this.showHistory();
  }
  back() {
    this.travel(this.past, this.future);
  }
  forward() {
    this.travel(this.future, this.past);
  }
  /** For clicks that put something else under the pointer: a double-click must not hit that too. */
  once(fn) {
    const now = performance.now();
    if (now - this.jumped < DOUBLE_MS) return;
    this.jumped = now;
    fn();
  }

  // ---- the address of a place -----------------------------------------------------------------------
  /** pkg/api, pkg/api/server.go or pkg/api/server.go:Server.Run after the #, so it can be sent to someone. */
  writeAddress() {
    const n = this.view.selected;
    const place = n && (n.type === 'sym' ? `${n.file.path}:${fullName(n)}` : n.path);
    const hash = place ? `#${encodeURIComponent(place).replace(/%2F/g, '/').replace(/%3A/g, ':')}` : '';
    if (hash === location.hash) return;
    try {
      history.replaceState(null, '', hash || location.pathname + location.search);
    } catch {
      // A page inside another page may not have an address of its own.
    }
  }
  readAddress() {
    let place;
    try {
      place = decodeURIComponent(location.hash.slice(1));
    } catch {
      return; // not one of ours
    }
    const [, path, name] = /^(.*?)(?::([^:/]+))?$/.exec(place);
    if (!path) return;
    const f = this.graph.files.find((x) => x.path === path);
    const n = f ? f.syms.find((s) => fullName(s) === name) || f : this.findFolder(path);
    if (n) this.go(n);
  }

  // ---- choices --------------------------------------------------------------------------------------
  setClass(c, on) {
    const next = this.shown.with(c, on);
    if (!next.some((s, i) => s && this.counts[i])) {
      this.showClasses(); // something has to stay on the map
      return;
    }
    this.remember();
    this.shown = next;
    this.rebuild(() => this.build());
    this.showClasses();
  }
  findFolder(path) {
    let n = this.root;
    while (n && n.path !== path) n = n.kids?.find((k) => k.type === 'dir' && (k.path === path || path.startsWith(`${k.path}/`)));
    return n || null;
  }
  setLanguage(language) {
    this.language = language;
    prefs.save({ language });
    this.applyLanguage();
  }
  applyLanguage() {
    const { words } = this;
    document.documentElement.lang = this.language === 'zh' ? 'zh-Hant' : 'en';
    this.finder.label();
    this.map.setAttribute('aria-label', words.map);
    for (const [id, label] of Object.entries({
      back: words.back,
      forward: words.forward,
      zin: words.zoomIn,
      zout: words.zoomOut,
      home: words.home,
      fold: words.fold,
    })) {
      $(id).title = label;
      $(id).setAttribute('aria-label', label);
    }
    this.view.countLines = words.lines;
    this.showClasses();
    this.showPrefs();
    this.showOnly();
    this.showCard();
    this.view.redraw();
  }
  setMode(mode) {
    this.mode = mode;
    prefs.save({ mode });
    this.applyMode();
    this.showPrefs();
    this.showCard();
  }
  /** Our own switch first, then what the page around us asks for, then the system. */
  applyMode() {
    const page = document.documentElement;
    if (this.mode === 'auto') delete page.dataset.mode;
    else page.dataset.mode = this.mode;
    const outside = page.dataset.theme === 'dark' || page.dataset.theme === 'light' ? page.dataset.theme : null;
    const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    this.view.setTheme(this.mode === 'auto' ? outside || system : this.mode);
  }
  fold(on) {
    document.body.classList.toggle('folded', on);
    this.setInset();
    // A sheet that opens over the selection would hide what it describes.
    if (!on && innerWidth <= NARROW && this.view.selected) this.view.fly(this.view.cam.viewOf(this.view.selected));
  }

  resize() {
    const { cam } = this.view;
    const unseen = cam.w < 50; // the page was drawn in a frame that had no size yet
    const whole = unseen || cam.goal()[2] <= cam.fit(this.root)[2] * 1.02;
    const stop = this.here();
    if (unseen) document.body.classList.toggle('folded', innerWidth <= NARROW);
    this.setInset();
    this.view.resize();
    if (shapeOfWindow() !== this.aspect) {
      this.aspect = shapeOfWindow();
      this.rebuild(() => this.build());
    }
    cam.trip = null;
    cam.set(whole ? cam.fit(this.root) : this.viewFrom(stop));
  }

  // ---- controls around the map ----------------------------------------------------------------------
  showHistory() {
    $('back').disabled = !this.past.length;
    $('forward').disabled = !this.future.length;
  }
  showClasses() {
    const boxes = CLASS_NAME.map((name, c) => {
      if (!this.counts[c]) return null;
      const box = h('input', { type: 'checkbox', id: `show-${name}`, onchange: (e) => this.setClass(c, e.target.checked) });
      box.checked = this.shown[c];
      return h('label', {}, box, h('span', {}, this.words[name]), h('small', {}, num(this.counts[c])));
    });
    const { changes } = this.graph;
    if (changes) {
      const box = h('input', {
        type: 'checkbox',
        id: 'show-changes',
        onchange: (e) => {
          this.showingChanges = e.target.checked;
          this.markChanges();
        },
      });
      box.checked = this.showingChanges;
      const count = Object.keys(changes.lines).length;
      boxes.push(
        h('label', { class: 'changes' }, box, h('span', {}, this.words.changes(changes.since)), h('small', {}, num(count))),
      );
    }
    keepFocus($('layers'), () => $('layers').replaceChildren(...boxes.filter(Boolean)));
  }
  showPrefs() {
    const { words } = this;
    const group = (name, title, options, value, pick) =>
      h(
        'fieldset',
        {},
        h('legend', {}, title),
        options.map(([id, label]) => {
          const radio = h('input', { type: 'radio', name, id: `${name}-${id}`, onchange: () => pick(id) });
          radio.checked = id === value;
          return h('label', {}, radio, h('span', {}, label));
        }),
      );
    const modes = ['auto', 'light', 'dark'].map((m) => [m, words[m]]);
    const languages = Object.entries(LANGUAGES).map(([id, l]) => [id, l.name]);
    keepFocus($('prefs'), () =>
      $('prefs').replaceChildren(
        group('mode', words.theme, modes, this.mode, (m) => this.setMode(m)),
        group('language', words.language, languages, this.language, (l) => this.setLanguage(l)),
      ),
    );
  }
  /** Say that only a part of the repository is on the map, and offer the way out. */
  showOnly() {
    $('only').hidden = !this.only;
    if (!this.only) return;
    const { words, only } = this;
    const name = only.name || only.path.slice(only.path.lastIndexOf('/') + 1);
    const out = h('button', { class: 'ico', type: 'button', title: words.isolateEnd, 'aria-label': words.isolateEnd }, '✕');
    out.addEventListener('click', () => this.isolate(null));
    $('only').replaceChildren(h('span', {}, words.isolated(name)), out);
  }
  /** Breadcrumbs, and a panel about where we are when nothing is selected. */
  showPlace() {
    const { view } = this;
    let place = view.placeIn(view.cam.get());
    // What was picked stays the end of the line until one moves away from it, or further in.
    const picked = view.selected;
    if (picked && this.sees(picked)) {
      const r = view.cam.rect(picked);
      if (isPart(picked, place) || (isPart(place, picked) && r.w <= view.cam.w && r.h <= view.cam.h)) place = picked;
    }
    const chain = [];
    for (let n = place; n; n = holderOf(n)) chain.unshift(n);
    const key = chain.map((c) => `${c.type}${c.id ?? c.path}`).join('>');
    if (key === this.crumbs) return;
    this.crumbs = key;
    this.place = place;
    const parts = chain.flatMap((c, i) => [
      i > 0 && h('i', {}, '/'),
      h('button', { onclick: () => (c === this.root ? this.home() : this.go(c)) }, c.type === 'sym' ? fullName(c) : c.name),
    ]);
    $('crumbs').replaceChildren(...parts.filter(Boolean));
    if (view.selected || this.pair) return;
    clearTimeout(this.cardTimer); // not for every box one flies through
    this.cardTimer = setTimeout(() => this.showCard(), 150);
  }

  bind() {
    const click = (id, fn) => $(id).addEventListener('click', fn);
    click('back', () => this.back());
    click('forward', () => this.forward());
    click('zin', () => this.zoom(1.8));
    click('zout', () => this.zoom(1 / 1.8));
    click('home', () => this.home());
    click('fold', () => this.fold(!this.folded));
    click('peek', () => this.fold(false));
    const mode = () => {
      this.applyMode();
      this.showCard();
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', mode);
    new MutationObserver(mode).observe(document.documentElement, { attributeFilter: ['data-theme'] });
    addEventListener('resize', () => this.resize());
    addEventListener('hashchange', () => this.readAddress());
    // The map is painted once by hand, so it has to be told when its fonts arrive.
    Promise.all([
      document.fonts.load(`700 16px ${UI_FONT}`),
      document.fonts.load(`500 16px ${UI_FONT}`),
      document.fonts.load(`16px ${CODE_FONT}`),
    ]).then(
      () => this.view.redraw(),
      () => {},
    );
  }
}

/** Two shapes only, so that everybody with a wide window sees the same map. */
function shapeOfWindow() {
  return innerWidth > innerHeight * 0.9 ? 1.4 : 0.62;
}

/** Replace the contents of a box, and give the focus back to the control that had it. */
function keepFocus(box, change) {
  const id = box.contains(document.activeElement) && document.activeElement.id;
  change();
  if (id) $(id)?.focus();
}

/** What to measure a place in: boxes by their sides, text by the size of its letters. */
function unitsOf(n) {
  return n.type === 'sym' ? [n.file.text.em, n.file.text.em] : [n.w, n.h];
}

function isPart(n, whole) {
  for (; n; n = holderOf(n)) if (n === whole) return true;
  return false;
}
function holderOf(n) {
  return n.type === 'sym' ? n.file : n.parent;
}

/** The box around several nodes. */
function around(nodes) {
  const boxes = nodes.flatMap((n) => (n.type === 'sym' ? linesBox(n.file, n.l0, n.l1) : [n]));
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

/** The model sits in the page, gzipped, or next to it as data.json. */
async function loadModel() {
  const holder = $('cbv-data');
  if (!holder) {
    const r = await fetch('data.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  const bytes = Uint8Array.from(atob(holder.textContent), (c) => c.charCodeAt(0));
  holder.remove();
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(text);
}

async function start() {
  const [title, note] = $('boot').children;
  const { words } = LANGUAGES[prefs.read().language] || LANGUAGES.en;
  title.textContent = document.title;
  note.textContent = words.loading;
  try {
    const model = await loadModel();
    await new Promise((done) => setTimeout(done)); // let the message paint before the long part
    self.cbv = new App(model);
    $('boot').remove();
    if ($('cbv-live')) {
      const refresh = async () => self.cbv.update(await loadModel());
      new EventSource('events').addEventListener('change', refresh);
    }
  } catch (e) {
    console.error(e);
    note.textContent = `${words.failed}: ${e.message}`;
  }
}

start();
