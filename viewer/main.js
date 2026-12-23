// Puts the pieces together and holds the state they share.
import { $, h, num, prefs } from './dom.js';
import { CLASS_NAME, CODE, Graph, fileOf } from './graph.js';
import { boxOf, layout, linesBox } from './layout.js';
import { View } from './render.js';
import { CODE_FONT, UI_FONT } from './theme.js';
import { isShown, relationsOf } from './relations.js';
import { LANGUAGES } from './strings.js';
import { fullName } from './search.js';
import { findPath } from './trace.js';
import { Panel } from './panel.js';
import { Finder } from './finder.js';
import { Input } from './input.js';

const NARROW = 860; // below this the panel is a sheet at the bottom; the same number is in style.css
const PANEL = 352;
const HISTORY = 100;

class App {
  constructor(model) {
    this.map = $('map');
    this.graph = new Graph(model);
    this.counts = CLASS_NAME.map((_, c) => this.graph.files.filter((f) => f.cls === c).length);
    this.shown = this.counts[CODE] ? [true, false, true, false] : [true, true, true, true];
    this.past = [];
    this.future = [];
    this.related = new Map();
    this.showingChanges = Boolean(this.graph.changes);
    this.crumbs = '';
    this.path = null; // { from, to, steps } while a path is shown
    this.language = prefs.read().language in LANGUAGES ? prefs.read().language : 'en';
    this.mode = ['light', 'dark'].includes(prefs.read().mode) ? prefs.read().mode : 'auto';
    document.body.classList.toggle('folded', innerWidth <= NARROW);

    this.view = new View(this.map);
    this.view.relations = (n) => this.relations(n);
    this.view.onframe = () => this.showCrumbs();
    this.aspect = this.freeSpace();
    this.build();
    this.panel = new Panel(this);
    this.finder = new Finder(this);
    this.input = new Input(this);
    this.bind();
    this.setInset();
    this.view.resize();
    this.applyMode();
    this.applyLanguage();
    this.view.cam.set(this.view.cam.fit(this.root));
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
    this.root = layout(this.graph.tree(this.shown), this.aspect);
    this.view.setRoot(this.root);
    this.markChanges();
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
  freeSpace() {
    const side = innerWidth > NARROW && !this.folded ? PANEL : 0;
    return (innerWidth - side) / Math.max(200, innerHeight - 114);
  }
  setInset() {
    const sheet = innerWidth <= NARROW;
    if (sheet) this.view.cam.inset = { l: 0, r: 0, t: 104, b: this.folded ? 64 : innerHeight * 0.42 + 56 };
    else this.view.cam.inset = { l: 0, r: this.folded ? 0 : PANEL, t: 60, b: 54 };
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
  /** Run something that lays the map out again, and stay with what is in the middle of the view. */
  rebuild(change) {
    const { cam } = this.view;
    const { selected } = this.view;
    const id = selected && this.nameOf(selected);
    const [cx, cy, k] = cam.get();
    const whole = cam.fit(this.root);
    const atHome = Math.abs(k / whole[2] - 1) < 0.02;
    const middle = this.smallestInView();
    const holds = this.nameOf(middle);
    const a = boxOf(middle);
    const spot = [(cx - a.x) / a.w, (cy - a.y) / a.h, k * a.w];
    change();
    this.view.hover = null;
    this.select(this.findNamed(id));
    cam.trip = null;
    const now = this.findNamed(holds);
    if (atHome || !now) cam.set(cam.fit(this.root));
    else {
      const b = boxOf(now);
      cam.set([b.x + spot[0] * b.w, b.y + spot[1] * b.h, cam.clampK(spot[2] / b.w)]);
    }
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
      this.showHistory();
    });
    this.past.length = this.future.length = 0; // they point into the old map
    this.showHistory();
    this.view.flash(this.graph.files.filter((f) => f.parent && before.get(f.path) !== f.src));
  }

  // ---- moving around --------------------------------------------------------------------------------
  select(n, path = null) {
    this.path = path;
    this.view.trail = path?.steps || null;
    const node = n === this.root ? null : n;
    if (!node || node !== this.view.mark?.node) this.view.mark = null;
    this.view.selected = node;
    this.view.hint = null;
    this.panel.show(node);
    this.view.redraw();
  }
  /** Select a node and fly to it. */
  go(n) {
    this.remember();
    this.reveal(n);
    if (innerWidth <= NARROW) this.fold(true);
    this.view.mark = n.type === 'sym' ? { node: n, file: n.file, line: n.line } : null;
    this.select(n);
    this.view.fly(this.view.cam.viewOf(n));
  }
  /** Show how one node reaches another. */
  trace(from, to) {
    this.remember();
    for (const n of [from, to]) this.reveal(n);
    const steps = findPath(this.graph, this.root, from, to);
    this.select(null, { from, to, steps });
    if (innerWidth <= NARROW) this.fold(false);
    this.view.fly(this.view.cam.fit(around(steps ? steps.map((s) => s.node) : [from, to]), null, 0.72));
  }
  /** Switch a node's class of files on when it is off. */
  reveal(n) {
    if (isShown(n, this.root)) return;
    this.shown[fileOf(n).cls] = true;
    this.build();
    this.showClasses();
  }
  home() {
    this.remember();
    this.select(null);
    this.view.fly(this.view.cam.fit(this.root));
  }
  zoom(factor) {
    this.view.fly(this.view.cam.zoomed(factor));
  }
  here() {
    return { at: this.view.cam.get(), selected: this.view.selected, mark: this.view.mark, path: this.path, root: this.root };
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
    this.view.mark = stop.mark;
    const alive = stop.selected && isShown(stop.selected, this.root) ? stop.selected : null;
    const whole = stop.path && (stop.path.steps || []).every((s) => isShown(s.node, this.root));
    this.select(alive, whole ? stop.path : null);
    // The map may have been laid out again since; then only the thing itself can be found back.
    const moved = stop.root !== this.root;
    this.view.fly(moved ? this.view.cam.viewOf(alive || this.root) : stop.at);
    this.showHistory();
  }
  back() {
    this.travel(this.past, this.future);
  }
  forward() {
    this.travel(this.future, this.past);
  }

  // ---- choices --------------------------------------------------------------------------------------
  setClass(c, on) {
    const next = this.shown.with(c, on);
    if (!next.some((s, i) => s && this.counts[i])) {
      this.showClasses(); // something has to stay on the map
      return;
    }
    this.shown = next;
    this.rebuild(() => this.build());
  }
  findFolder(path) {
    let n = this.root;
    while (n && n.path !== path) n = n.kids.find((k) => k.type === 'dir' && (k.path === path || path.startsWith(`${k.path}/`)));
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
    this.view.lineWord = words.lines;
    this.showClasses();
    this.showPrefs();
    this.panel.show(this.view.selected);
    this.view.redraw();
  }
  setMode(mode) {
    this.mode = mode;
    prefs.save({ mode });
    this.applyMode();
    this.showPrefs();
    this.panel.show(this.view.selected);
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
    $('layers').replaceChildren(...boxes.filter(Boolean));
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
    const focused = document.activeElement?.id;
    $('prefs').replaceChildren(
      group('mode', words.theme, modes, this.mode, (m) => this.setMode(m)),
      group('language', words.language, languages, this.language, (l) => this.setLanguage(l)),
    );
    if (focused && $('prefs').contains($(focused))) $(focused).focus();
  }
  /** The smallest box in the middle that still fills a good part of the view. */
  smallestInView() {
    const { cam } = this.view;
    let n = this.view.pick(...cam.middle()) || this.root;
    for (; n !== this.root; n = holderOf(n)) {
      const r = cam.rect(n);
      if (r.w > cam.w * 0.42 || r.h > cam.h * 0.5) break;
    }
    return n;
  }
  showCrumbs() {
    const chain = [];
    for (let n = this.smallestInView(); n; n = holderOf(n)) chain.unshift(n);
    const key = chain.map((c) => `${c.type}${c.id ?? c.path}`).join('>');
    if (key === this.crumbs) return;
    this.crumbs = key;
    const parts = chain.flatMap((c, i) => [
      i > 0 && h('i', {}, '/'),
      h('button', { onclick: () => (c === this.root ? this.home() : this.go(c)) }, c.type === 'sym' ? fullName(c) : c.name),
    ]);
    $('crumbs').replaceChildren(...parts.filter(Boolean));
  }

  bind() {
    const click = (id, fn) => $(id).addEventListener('click', fn);
    click('back', () => this.back());
    click('forward', () => this.forward());
    click('zin', () => this.zoom(1.8));
    click('zout', () => this.zoom(1 / 1.8));
    click('home', () => this.home());
    click('fold', () => this.fold(!this.folded));
    const mode = () => {
      this.applyMode();
      this.panel.show(this.view.selected);
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', mode);
    new MutationObserver(mode).observe(document.documentElement, { attributeFilter: ['data-theme'] });
    addEventListener('resize', () => {
      const at = this.view.cam.get();
      this.setInset();
      this.view.resize();
      this.view.cam.set(at);
    });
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
