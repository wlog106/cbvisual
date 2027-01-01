// Puts the pieces together and holds the state they share.
import { $, h, num, prefs } from './dom.js';
import { CLASS_NAME, CODE, Graph, fileOf } from './graph.js';
import { Heat, heatsOf } from './heat.js';
import { forgetSettings } from './labels.js';
import { boxOf, layout, linesBox } from './layout.js';
import { View } from './render.js';
import { CODE_FONT, UI_FONT } from './theme.js';
import { isShown, neighbourhood, relationsOf } from './relations.js';
import { LANGUAGES } from './strings.js';
import { fullName, titleOf } from './symbols.js';
import { findPath } from './trace.js';
import { Panel } from './panel.js';
import { Finder } from './finder.js';
import { DOUBLE_MS, Input } from './input.js';
import { Journey } from './journey.js';
import { Keys } from './keys.js';
import { Minimap } from './minimap.js';
import { savePicture } from './picture.js';
import { FEW_FILES, Tour } from './tour.js';

const NARROW = 860; // below this the panel is a sheet at the bottom; the same number is in style.css
const PANEL = 352;
const BESIDE = 312; // the card of the tour on a phone held sideways, and the gap beside it; also in style.css
const RETRY_MS = 1000;
const SIDEWAYS = 480; // a phone held sideways: the bars share one row, the sheet comes from the right; also in style.css

class App {
  constructor(model) {
    this.map = $('map');
    this.graph = new Graph(model);
    this.counts = CLASS_NAME.map((_, c) => this.graph.files.filter((f) => f.cls === c).length);
    this.shown = this.counts[CODE] ? [true, false, true, false, false] : CLASS_NAME.map(() => true);
    this.only = null; // name of the node that is shown alone with its neighbours
    this.related = new Map();
    this.showingChanges = Boolean(this.graph.changes);
    this.heats = heatsOf(this.graph);
    this.crumbs = '';
    this.place = null; // what the view is in, for the breadcrumbs and for the panel when nothing is selected
    this.pair = null; // { from, to, steps } a path; { from, to } an arrow
    this.jumped = -Infinity;
    this.version = 0; // counts layouts: a position means something on the map it was taken from only
    this.journey = new Journey(this);
    this.title = document.title;
    this.lost = null; // name of a selected symbol that an edit took away; it may come back
    this.language = prefs.read().language in LANGUAGES ? prefs.read().language : 'en';
    this.mode = ['light', 'dark'].includes(prefs.read().mode) ? prefs.read().mode : 'auto';
    document.body.classList.toggle('folded', innerWidth <= NARROW);

    this.view = new View(this.map);
    this.view.relations = (n) => this.relations(n);
    this.view.onframe = () => {
      this.showPlace();
      this.followMarks();
      document.body.classList.toggle('reading', this.view.reading > 0.5);
      this.minimap?.update();
    };
    this.covered = 0; // how much of the window the panel takes at the right, in pixels
    this.aspect = shapeOfWindow();
    this.hues = new Map();
    this.build();
    this.place = this.root;
    this.panel = new Panel(this);
    this.finder = new Finder(this);
    this.input = new Input(this);
    this.keys = new Keys(this);
    this.minimap = new Minimap(this);
    this.tour = new Tour(this);
    this.bind();
    this.setArrowCount();
    this.setInset();
    this.view.resize();
    this.applyMode();
    this.applyLanguage();
    this.welcome(innerWidth <= NARROW && this.root.count >= FEW_FILES);
    this.view.cam.set(this.view.cam.fit(this.root));
    this.journey.arrive();
    this.view.cam.land();
    this.journey.start();
  }

  get words() {
    return LANGUAGES[this.language].words;
  }
  get folded() {
    return document.body.classList.contains('folded');
  }

  // ---- map ------------------------------------------------------------------------------------------
  /** With `like`, an earlier map of the same files, everything stays as near to where it was as it can. */
  build({ like = null } = {}) {
    this.related.clear();
    this.version++;
    const draw = (files, areas) =>
      layout(this.graph.tree(this.shown, files), { aspect: this.aspect, hues: this.hues, like, areas });
    this.root = draw(null);
    if (this.only) {
      const n = this.findNamed(this.only);
      // In the same areas: they are what the panel counts.
      if (n) this.root = draw(neighbourhood(this.graph, n), new Set(this.root.regions.map((r) => r.path)));
      else this.only = null;
    }
    this.view.setRoot(this.root);
    this.input?.forget();
    this.crumbs = ''; // they lead to folders of the old map
    this.place = this.root;
    this.markChanges();
    this.showOnly();
    this.showLegend();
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
    this.covered = sheet || this.folded ? 0 : PANEL;
    const isBeside = this.tour?.isOn && sheet && innerHeight <= SIDEWAYS; // the card, as there is no height to spare
    const above = isBeside ? null : this.tour?.isOn ? $('tour') : this.view.heat ? $('legend') : null;
    const legend = above && (!sheet || this.folded) ? above.offsetHeight + 14 : 0;
    if (sheet) {
      const isShort = innerHeight <= SIDEWAYS;
      const top = (isShort ? 58 : 104) + (this.only ? 48 : 0);
      const foot = 64 + legend;
      this.view.cam.inset = { l: 0, r: 0, t: top, b: this.folded ? foot : innerHeight * 0.42 };
      if (isShort && !this.folded) this.view.cam.inset = { l: 0, r: innerWidth * 0.46, t: top, b: 8 };
      else if (isBeside) this.view.cam.inset = { l: BESIDE, r: 0, t: top, b: 8 };
    } else this.view.cam.inset = { l: 0, r: this.covered + 48, t: 60, b: 54 + legend };
  }

  // ---- keeping one's place ------------------------------------------------------------------------
  /** A name for a node that also finds it in a later map of the same repository. */
  nameOf(n) {
    if (n.type !== 'sym') return { type: n.type, path: n.path };
    return { type: 'sym', path: n.file.path, name: fullName(n), nth: namesakes(n.file, fullName(n)).indexOf(n) };
  }
  findNamed(id) {
    if (!id) return null;
    if (id.type === 'dir') return id.path ? this.findFolder(id.path) : this.root;
    const f = this.graph.files.find((x) => x.path === id.path);
    if (!f?.parent || id.type === 'file') return f?.parent ? f : null;
    return namesakes(f, id.name)[id.nth] || null;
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
      version: this.version,
      at,
      place: { ...this.nameOf(place), line: place.type === 'sym' ? place.l0 : 0 },
      spot: [(at[0] - b.x) / ux, (at[1] - b.y) / uy, at[2] / this.closeness(place)],
      selected: this.lost || (selected && this.nameOf(selected)),
      line: mark ? mark.line - firstLine(selected) : null, // it moves with what it is in
      shown: this.shown,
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
  viewFrom({ version, at, place, spot }) {
    if (version === this.version) return at;
    const { cam } = this.view;
    const n = this.findNamed(place);
    const f = n || this.findNamed({ type: 'file', path: place.path });
    if (!f || (!n && place.type !== 'sym')) return cam.viewOf(f || this.root);
    // A function that was renamed, or is half typed: stay at the line where it was.
    const line = Math.min(place.line, f.lines - 1);
    const b = n ? boxOf(n) : linesBox(f, line, line)[0];
    const [ux, uy] = n ? unitsOf(n) : [f.text.em, f.text.em];
    return [b.x + spot[0] * ux, b.y + spot[1] * uy, cam.clampK(spot[2] * (n ? this.closeness(n) : 1 / f.text.em))];
  }
  /** A zoom that means the same after the map was laid out again: lines as high, or a box that fills the view. */
  closeness(n) {
    return n.type === 'sym' ? 1 / n.file.text.em : this.view.cam.viewOf(n)[2];
  }
  /** Select again what was selected at an earlier `here()`. */
  selectFrom({ selected, line, pair }) {
    const from = pair && this.findNamed(pair.from);
    const to = pair && this.findNamed(pair.to);
    if (from && to) {
      this.select(null, { pair: pair.traced ? this.findPair(from, to) : { from, to } });
      return;
    }
    const n = this.findNamed(selected);
    const f = !n && selected?.type === 'sym' ? this.findNamed({ type: 'file', path: selected.path }) : null;
    this.select(n || f, { line: n && line !== null ? firstLine(n) + line : null });
    if (f) this.lost = selected;
  }
  /** Run something that lays the map out again, and stay with what is in the middle of the view. */
  rebuild(change) {
    const stop = this.here();
    const asked = this.finder.from && this.nameOf(this.finder.from);
    change();
    this.view.cam.trip = null;
    this.view.cam.set(this.viewFrom(stop));
    this.place = this.view.placeIn(this.view.cam.get());
    this.selectFrom(stop);
    this.finder.renew(asked && this.findNamed(asked));
    this.view.redraw();
  }
  /** Take in a newer model of the same repository, and point out what is different. */
  update(model) {
    const before = new Map(this.graph.files.map((f) => [f.path, f.src]));
    this.rebuild(() => {
      this.graph = new Graph(model);
      this.heats = heatsOf(this.graph);
      const { heat } = this.view;
      if (heat) this.view.heat = model.history ? new Heat(this.graph, heat.by) : null;
      if (this.view.heat && !this.heats.includes(heat.by)) this.heats.push(heat.by); // it was chosen, so it stays
      this.counts = CLASS_NAME.map((_, c) => this.graph.files.filter((f) => f.cls === c).length);
      this.build({ like: this.root });
      this.showClasses();
    });
    this.view.flash(this.graph.files.filter((f) => f.parent && before.get(f.path) !== f.src));
  }

  // ---- moving around --------------------------------------------------------------------------------
  select(n, { pair = null, line = null } = {}) {
    const { view } = this;
    $('missing').hidden = true;
    const node = n === this.root ? null : n;
    if (node && line !== null) view.mark = { file: fileOf(node), line };
    else if (!node || node !== view.selected) view.mark = null;
    this.pair = pair;
    this.lost = null;
    view.ends = pair && 'steps' in pair && !pair.steps ? [pair.from, pair.to] : null;
    view.trail = pair?.steps || null;
    view.tie = pair && !('steps' in pair) ? { a: pair.from, b: pair.to } : null;
    view.selected = node;
    view.hint = view.hover = view.settled = view.over = null;
    if (node || pair) this.welcome(false);
    this.tour?.follow();
    this.showCard();
    this.writeAddress();
    view.redraw();
  }
  /** On a phone the panel is shut at first, and with it the button for the tour: that is on the map until one goes somewhere. */
  welcome(on) {
    const wasOn = !$('welcome').hidden;
    if (on !== wasOn) $('welcome').hidden = !on;
  }
  showCard() {
    clearTimeout(this.cardTimer);
    this.panel.show(this.view.selected || this.place);
    this.keys.say();
  }
  /** Select a node and fly to it, or to a line of it. */
  go(n, line = n.type === 'sym' ? n.line : null) {
    this.journey.remember();
    this.lead(n, line);
  }
  /** The same, as a part of something longer that Back undoes at once. */
  lead(n, line = n.type === 'sym' ? n.line : null) {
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
    this.journey.remember();
    // Showing the second may lay the map out again, so look both up on the map as it is after that.
    const ends = [from, to].map((n) => this.nameOf(n));
    this.reveal(from);
    this.reveal(to);
    this.showPath(this.findPair(...ends.map((id) => this.findNamed(id) || this.root)));
  }
  showPath(pair) {
    this.showPair(pair, pair.steps ? pair.steps.map((s) => s.node) : [pair.from, pair.to]);
  }
  findPair(from, to) {
    return { from, to, steps: findPath(this.graph, this.root, from, to) };
  }
  /** Show what an arrow stands for. */
  showArrow(from, to, { fly = false } = {}) {
    if (fly) this.journey.remember();
    this.showPair({ from, to }, fly ? [from, to] : null);
  }
  showPair(pair, nodes) {
    this.select(null, { pair });
    if (innerWidth <= NARROW && 'steps' in pair) this.fold(this.tour.isOn); // what the tour says would be under the sheet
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
    this.journey.remember();
    this.rebuild(() => {
      this.only = n && this.nameOf(n);
      this.build();
    });
    if (n) this.select(this.findNamed(this.only));
    this.setInset();
    this.view.fly(this.view.cam.fit(this.root));
  }
  showAll() {
    this.rebuild(() => {
      this.only = null;
      this.build();
    });
  }
  home() {
    this.journey.remember();
    this.select(null);
    this.view.fly(this.view.cam.fit(this.root));
  }
  zoom(factor) {
    this.view.fly(this.view.cam.zoomed(factor));
  }
  /** Show an earlier `here()` again. */
  returnTo(stop) {
    if (JSON.stringify([stop.only, stop.shown]) !== JSON.stringify([this.only, this.shown])) {
      this.rebuild(() => {
        this.only = stop.only;
        this.shown = stop.shown;
        this.build();
      });
      this.showClasses();
    }
    this.selectFrom(stop);
    this.view.fly(this.viewFrom(stop));
  }
  /** For clicks that put something else under the pointer: a double-click must not hit that too. */
  once(fn) {
    const now = performance.now();
    if (now - this.jumped < DOUBLE_MS) return;
    this.jumped = now;
    fn();
  }

  // ---- the address of a place -----------------------------------------------------------------------
  /**
   * pkg/api, pkg/api/server.go or pkg/api/server.go:Server.Run after the #, so it can be sent to
   * someone. Of several things with one name, the second is Server.Run~2.
   */
  addressOf(n) {
    if (n.type !== 'sym') return n.path;
    const { path, name, nth } = this.nameOf(n);
    return `${path}:${name}${nth ? `~${nth + 1}` : ''}`;
  }
  nodeAt(place) {
    const plain = this.graph.files.find((f) => f.path === place) || this.findFolder(place);
    if (plain) return plain;
    const f = this.graph.files.filter((x) => place.startsWith(`${x.path}:`)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!f) return null;
    const said = place.slice(f.path.length + 1);
    const nth = said.search(/~\d+$/);
    const name = nth < 0 ? said : said.slice(0, nth);
    return namesakes(f, name)[nth < 0 ? 0 : Number(said.slice(nth + 1)) - 1] || f;
  }
  writeAddress() {
    const { selected: n, mark } = this.view;
    document.title = n ? `${titleOf(n)} · ${this.title}` : this.title;
    const isLine = n && mark && mark.line !== n.line;
    const { pair } = this;
    const isPath = pair && 'steps' in pair && pair.from !== this.root && pair.to !== this.root;
    const alone = isLine ? `${mark.file.path}:${mark.line + 1}` : n && this.addressOf(n);
    const place = isPath ? [pair.from, pair.to].map((x) => this.addressOf(x)).join('..') : alone;
    this.journey.name(place ? `#${encodeURIComponent(place).replace(/%2F/g, '/').replace(/%3A/g, ':')}` : '');
  }
  /** Go to what an address names, or say that there is no such thing. */
  visit(address) {
    const place = address.replace(/\/+$/, '');
    if (!place) {
      this.select(null);
      this.view.fly(this.view.cam.fit(this.root));
      return;
    }
    // a..b is the path from a to b.
    // Names may hold two dots too: app/[...slug]/page.js
    for (const { index } of place.matchAll(/(?=\.\.)/g)) {
      const [from, to] = [place.slice(0, index), place.slice(index + 2)].map((x) => x && (this.nodeAt(x) || this.folderOf(x)));
      if (!from || !to) continue;
      $('missing').hidden = true;
      this.trace(from, to);
      return;
    }
    const [, path, line] = /^(.*):(\d+)$/.exec(place) || [];
    const f = path && this.graph.files.find((x) => x.path === path);
    const n = this.nodeAt(place) || this.folderOf(place);
    if (f && line > 0 && line <= f.lines) this.goLine(f, line - 1);
    else if (n) this.go(n);
    $('missing').hidden = Boolean(n);
    $('missing').textContent = this.words.missing(place.slice(0, 200));
  }
  /** A folder that is not on the map because all that is in it is switched off, or that shares its box with another. */
  folderOf(path) {
    const inside = this.graph.files.find((f) => f.path.startsWith(`${path}/`));
    if (!inside) return null;
    let n = this.reveal(inside);
    while (n.parent && n.parent.path.length >= path.length) n = n.parent;
    return n;
  }

  // ---- choices --------------------------------------------------------------------------------------
  setClass(c, on) {
    const next = this.shown.with(c, on);
    if (!next.some((s, i) => s && this.counts[i])) {
      this.showClasses(); // something has to stay on the map
      return;
    }
    this.journey.remember();
    const { cam } = this.view;
    const [whole, now] = [cam.fit(this.root), cam.get()];
    const isWhole = Math.abs(now[2] / whole[2] - 1) < 0.02 && Math.hypot(now[0] - whole[0], now[1] - whole[1]) * now[2] < 20;
    this.shown = next;
    this.rebuild(() => this.build());
    if (isWhole) cam.set(cam.fit(this.root)); // it has another shape now
    this.showClasses();
  }
  findFolder(path) {
    let n = this.root;
    while (n && n.path !== path) n = n.kids?.find((k) => k.type === 'dir' && (k.path === path || path.startsWith(`${k.path}/`)));
    return n || null;
  }
  /** Colour by area, or by 'age' or 'count' of the changes. */
  setColour(by) {
    const { view } = this;
    const at = this.isWhole() ? this.root : view.selected && this.keys.isAt(view.selected) ? view.selected : null;
    view.heat = by === 'area' ? null : new Heat(this.graph, by);
    this.showClasses();
    // The legend takes some room, or gives it back.
    if (at) view.fly(at === this.root ? view.cam.fit(at) : view.cam.viewOf(at));
    this.showCard();
    this.view.redraw();
  }
  nextColour() {
    const all = ['area', ...this.heats];
    const at = all.indexOf(this.view.heat?.by || 'area');
    if (all.length < 2) return;
    const by = all[(at + 1) % all.length];
    this.setColour(by);
    $('say').textContent = `${this.words.colour}: ${this.colourNames()[by]}`;
  }
  colourNames() {
    const { words } = this;
    return { area: words.byArea, age: words.byAge, count: words.byCount };
  }
  setLanguage(language) {
    this.language = language;
    prefs.save({ language });
    this.applyLanguage();
  }
  applyLanguage() {
    const { words } = this;
    this.view.words = words;
    document.documentElement.lang = this.language === 'zh' ? 'zh-Hant' : 'en';
    this.finder.label();
    this.keys.label();
    this.tour.write();
    $('welcome').textContent = words.tourStart;
    this.map.setAttribute('aria-label', [words.map, words.mapKeys].join(words.stop));
    $('mini').title = words.mini;
    $('hits').setAttribute('aria-label', words.hits);
    $('crumbs').setAttribute('aria-label', words.crumbs);
    $('info').setAttribute('aria-label', words.panel);
    for (const icon of document.querySelectorAll('.ico svg')) icon.setAttribute('aria-hidden', 'true');
    for (const [id, label] of Object.entries({
      back: words.back,
      forward: words.forward,
      zin: words.zoomIn,
      zout: words.zoomOut,
      home: words.home,
      picture: words.picture,
      fold: words.fold,
    })) {
      $(id).title = label;
      $(id).setAttribute('aria-label', label);
    }
    this.view.countLines = words.lines;
    $('offline').textContent = words.offline;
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
    this.showLegend();
  }
  fold(on) {
    const whole = this.isWhole();
    document.body.classList.toggle('folded', on);
    this.setInset();
    this.showOverflow();
    this.placeMeaning();
    // A sheet that opens over the selection would hide what it describes.
    const isMoved = innerWidth <= NARROW && this.clearOfSheet(on);
    if (whole && !isMoved) this.view.fly(this.view.cam.fit(this.root)); // use the room there is now
  }

  /** Moves what is selected out from under the sheet, as near as it is now, and back when the sheet goes. Has it? */
  clearOfSheet(isGone) {
    const { cam, selected } = this.view;
    const now = cam.goal();
    const { aside } = this;
    this.aside = null;
    if (isGone) {
      const isThere = aside && String(aside.to) === String(now);
      if (isThere) this.view.fly(aside.from);
      return isThere;
    }
    if (!selected) return false;
    const [x, y] = cam.fit(boxOf(selected), now[2]);
    const r = cam.rect(selected);
    const { t, b, r: right } = cam.inset;
    if (!cam.trip && r.y >= t && r.y + r.h <= cam.h - b && r.x >= 0 && r.x + r.w <= cam.w - right) return true;
    this.aside = { from: now, to: [x, y, now[2]] };
    this.view.fly(this.aside.to);
    return true;
  }

  setArrowCount() {
    this.view.arrowCount = Math.min(innerWidth, innerHeight) < 500 ? 5 : 8;
  }
  /** Is the whole map in view, as it is after opening it? */
  isWhole() {
    const { cam } = this.view;
    const [x, y, k] = cam.goal();
    const [fx, fy, fk] = cam.fit(this.root);
    return k <= fk * 1.02 && k >= fk * 0.9 && Math.hypot(x - fx, y - fy) * k < 30;
  }
  resize() {
    const { cam } = this.view;
    const unseen = cam.w < 50; // the page was drawn in a frame that had no size yet
    const whole = unseen || this.isWhole();
    const stop = this.here();
    if (unseen) document.body.classList.toggle('folded', innerWidth <= NARROW);
    else if (this.tour.isOn && innerWidth <= NARROW) document.body.classList.add('folded'); // the sheet would hide the tour
    this.setInset();
    this.view.resize();
    if (unseen) this.setArrowCount();
    if (shapeOfWindow() !== this.aspect) {
      this.aspect = shapeOfWindow();
      this.rebuild(() => this.build());
    }
    cam.trip = null;
    const { selected } = this.view;
    cam.set(unseen && selected ? cam.viewOf(selected) : whole ? cam.fit(this.root) : this.viewFrom(stop));
    this.showOverflow();
    this.placeMeaning();
  }

  // ---- controls around the map ----------------------------------------------------------------------
  showHistory() {
    $('back').disabled = !this.journey.past.length;
    $('forward').disabled = !this.journey.future.length;
  }
  showClasses() {
    const boxes = CLASS_NAME.map((name, c) => {
      if (!this.counts[c]) return null;
      const box = h('input', { type: 'checkbox', id: `show-${name}`, onchange: (e) => this.setClass(c, e.target.checked) });
      box.checked = this.shown[c];
      return h(
        'label',
        { title: this.words.files(this.counts[c]) },
        box,
        h('span', {}, this.words[name]),
        h('small', {}, num(this.counts[c])),
      );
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
    if (this.heats.length) boxes.unshift(this.colourChoice()); // the first, or on a phone nobody would find it
    keepFocus($('layers'), () => $('layers').replaceChildren(...boxes.filter(Boolean)));
    this.showOverflow();
    this.showLegend();
  }
  colourChoice() {
    const { words } = this;
    const names = this.colourNames();
    const all = ['area', ...this.heats].map((by) => h('option', { value: by }, names[by]));
    const list = h('select', { id: 'colour', onchange: (e) => this.setColour(e.target.value) }, all);
    list.value = this.view.heat?.by || 'area';
    return h('label', { class: 'colour' }, h('span', {}, words.colour), list);
  }
  /** What the colours stand for, when they stand for something. */
  showLegend() {
    const { heat } = this.view;
    $('legend').hidden = !heat;
    if (heat) this.writeLegend(heat);
    this.setInset();
    this.showMeaning();
  }
  writeLegend(heat) {
    const { words, graph } = this;
    const { asOf, days } = graph.model.history;
    const name = (from, to) => {
      if (heat.by === 'age') return words.within(to);
      return to === Infinity ? `${from}+` : from === to ? num(from) : `${from}–${to}`;
    };
    const step = (colour, text) => h('li', {}, h('i', { style: `background:${colour}` }), h('span', {}, text));
    const { theme } = this.view;
    const steps = heat.steps().map(([level, from, to]) => step(theme.heat[level], name(from, to)));
    steps.at(-1).className = 'last';
    if (graph.files.some((f) => f.parent && !f.history)) {
      const lines = `repeating-linear-gradient(-45deg, ${theme.faded} 0 3px, ${theme.mute} 3px 4px)`;
      steps.push(step(lines, words.noHistory));
      steps.at(-1).className = 'none';
    }
    $('legend').replaceChildren(
      h('b', { id: 'legend-title' }, heat.by === 'age' ? words.ageLegend(asOf) : words.countLegend(asOf, days)),
      h('ul', {}, steps),
    );
  }
  /** What the arrows and frames stand for that are on the map now; once it stands still, or the key would flicker. */
  followMarks() {
    const marks = [...this.view.marksDrawn(), this.view.theme && this.mode, Boolean(this.pair)].sort().join();
    if (marks === this.marks) return;
    this.marks = marks;
    clearTimeout(this.marksTimer);
    this.marksTimer = setTimeout(() => this.showMeaning(), 120);
  }
  showMeaning() {
    const { view } = this;
    const { theme } = view;
    if (!theme) return; // not on the screen yet
    const words = this.words.meaning;
    const drawn = view.marksDrawn();
    const frame = (colour) => h('span', { class: 'frame', style: `color:${colour}` });
    /** `from` and `to` are the colours of the frames at both ends. */
    const row = (text, colour, { from = null, to = null, isDashed = false } = {}) =>
      h(
        'li',
        {},
        from && frame(from),
        h('i', { class: isDashed && 'dashed', style: `color:${colour}` }),
        to && frame(to),
        h('span', {}, text),
      );
    const self = view.selected || view.settled ? theme.pick : null;
    const framed = (name) => (drawn.has(`${name} frame`) ? theme[name] : null);
    const rows = this.pair
      ? [
          drawn.has('out') && row(words.use, theme.out),
          drawn.has('kin out') && row(this.words.implementedBy, theme.out, { isDashed: true }),
        ]
      : [
          drawn.has('out') && row(words.out, theme.out, { from: self, to: framed('out') }),
          drawn.has('in') && row(words.in, theme.in, { from: framed('in'), to: self }),
          drawn.has('kin out') && row(words.kinOut, theme.out, { isDashed: true }),
          drawn.has('kin in') && row(words.kinIn, theme.in, { isDashed: true }),
          drawn.has('use') && row(words.use, theme.link),
          drawn.has('lesser') && row(words.lesser, theme.link, { isDashed: true }),
        ];
    $('meaning').replaceChildren(...rows.filter(Boolean));
    this.placeMeaning();
  }
  /** Beside the switches, or above them where it does not fit there. */
  placeMeaning() {
    const box = $('meaning');
    box.hidden = !box.children.length;
    if (box.hidden) return;
    const left = $('layers').getBoundingClientRect().right + 12;
    box.classList.remove('above');
    box.style.left = `${left}px`;
    box.style.bottom = '';
    if (left + box.offsetWidth <= innerWidth - this.covered - 64) return;
    const below = this.tour.isOn ? $('tour') : $('legend').hidden ? $('layers') : $('legend');
    box.style.left = '';
    box.style.bottom = `${innerHeight - below.getBoundingClientRect().top + 8}px`;
    box.classList.add('above');
  }
  /** Where there is little room the switches scroll sideways, and fade out where there are more. */
  showOverflow() {
    const box = $('layers');
    box.classList.toggle('more', box.scrollWidth > box.clientWidth + box.scrollLeft + 1);
  }
  /** Say so when the map no longer follows the code. */
  showConnection(on) {
    $('offline').hidden = on;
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
    const onclick = () => this.keys.toggle();
    const languages = Object.entries(LANGUAGES).map(([id, l]) => [id, l.name]);
    keepFocus($('prefs'), () =>
      $('prefs').replaceChildren(
        group('mode', words.theme, modes, this.mode, (m) => this.setMode(m)),
        group('language', words.language, languages, this.language, (l) => this.setLanguage(l)),
        h(
          'button',
          { id: 'help', class: 'ico', type: 'button', title: words.keysOpen, 'aria-label': words.keysOpen, onclick },
          '?',
        ),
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
    let place = view.placeIn(view.cam.get(), view.anchor);
    // What was picked stays the end of the line until one moves away from it, or further in.
    const picked = view.selected;
    if (picked && this.sees(picked)) {
      const r = view.cam.rect(picked);
      const isBeside = picked.type === 'sym' && place.type === 'sym' && picked.file === place.file;
      const isElsewhere = !isPart(picked, place) && !isPart(place, picked) && view.inView(picked) > 0.3;
      if (isBeside || isElsewhere || isPart(picked, place) || (isPart(place, picked) && r.w <= view.cam.w && r.h <= view.cam.h))
        place = picked;
    }
    const chain = [];
    for (let n = place; n; n = holderOf(n)) chain.unshift(n);
    const key = chain.map((c) => `${c.type}${c.id ?? c.path}`).join('>');
    if (key === this.crumbs) return;
    this.crumbs = key;
    this.place = place;
    this.showCrumbs(chain);
    if (view.selected || this.pair) return;
    clearTimeout(this.cardTimer); // not for every box one flies through
    this.cardTimer = setTimeout(() => this.showCard(), 150);
  }

  /** The root and the last names matter most: what does not fit is left out from the middle. */
  showCrumbs(chain) {
    const box = $('crumbs');
    const step = (c) => {
      return h('button', { title: c.path || null, onclick: () => (c === this.root ? this.home() : this.go(c)) }, titleOf(c));
    };
    const write = (list) => {
      const slash = () => h('i', {}, '/');
      box.replaceChildren(...list.flatMap((c, i) => [i > 0 && slash(), c ? step(c) : h('i', {}, '…')]).filter(Boolean));
    };
    box.classList.add('whole'); // the last name may be cut, but not while there are others to leave out
    write(chain);
    for (let from = 2; from < chain.length && box.scrollWidth > box.clientWidth + 1; from++)
      write([chain[0], null, ...chain.slice(from)]);
    if (chain.length > 1 && box.scrollWidth > box.clientWidth + 1) write([null, chain.at(-1)]);
    box.classList.remove('whole');
  }

  bind() {
    const click = (id, fn) => $(id).addEventListener('click', fn);
    click('back', () => this.journey.back());
    click('forward', () => this.journey.forward());
    click('zin', () => this.zoom(1.8));
    click('zout', () => this.zoom(1 / 1.8));
    click('home', () => this.home());
    click('picture', () => savePicture(this));
    click('welcome', () => this.tour.start());
    click('fold', () => this.fold(!this.folded));
    click('peek', () => this.fold(false));
    $('layers').addEventListener('scroll', () => this.showOverflow(), { passive: true });
    const mode = () => {
      this.applyMode();
      this.showCard();
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', mode);
    new MutationObserver(mode).observe(document.documentElement, { attributeFilter: ['data-theme'] });
    addEventListener('resize', () => this.resize());
    // The map is painted once by hand, so it has to be told when its fonts arrive.
    Promise.all([
      document.fonts.load(`700 16px ${UI_FONT}`),
      document.fonts.load(`500 16px ${UI_FONT}`),
      document.fonts.load(`16px ${CODE_FONT}`),
    ]).then(
      () => {
        forgetSettings();
        this.view.redraw();
      },
      () => {},
    );
  }
}

/** Few shapes only, so that everybody with a wide window sees the same map. */
function shapeOfWindow() {
  if (innerWidth <= NARROW && innerHeight <= SIDEWAYS) return 2.4;
  const share = innerWidth / innerHeight;
  if (share > 1.15) return 1.4;
  return share > 0.72 ? 0.85 : 0.62;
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

/** Everything in a file that has this name. What only declares it comes last. */
function namesakes(f, name) {
  const all = f.syms.filter((s) => fullName(s) === name);
  return [...all.filter((s) => s.kind !== 'proto'), ...all.filter((s) => s.kind === 'proto')];
}
function firstLine(n) {
  return n?.type === 'sym' ? n.l0 : 0;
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
  if (!holder) return (await fetchModel()).model;
  const bytes = Uint8Array.from(atob(holder.textContent), (c) => c.charCodeAt(0));
  holder.remove();
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(text);
}

async function fetchModel() {
  const r = await fetch('data.json');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return { model: await r.json(), version: r.headers.get('ETag') };
}

/**
 * Follow a served map. The server says which version it has whenever we connect and whenever that
 * changes; we fetch until ours is that one, one request at a time, so nothing is missed or undone.
 */
function follow(app, have) {
  let want = have;
  let busy = false;
  const catchUp = async () => {
    if (busy) return;
    busy = true;
    while (want !== have) {
      try {
        const { model, version } = await fetchModel();
        if (version !== have) app.update(model);
        have = version;
        if (version !== want) want = version; // it has moved on, and will say so again
      } catch (e) {
        console.error(e);
        await new Promise((done) => setTimeout(done, RETRY_MS));
      }
    }
    busy = false;
  };
  const events = new EventSource('events');
  events.addEventListener('version', (e) => {
    app.showConnection(true);
    want = e.data;
    catchUp();
  });
  events.addEventListener('error', () => app.showConnection(false));
}

async function start() {
  const [title, note] = $('boot').children;
  const { words } = LANGUAGES[prefs.read().language] || LANGUAGES.en;
  title.textContent = document.title;
  note.textContent = words.loading;
  try {
    const live = Boolean($('cbv-live'));
    const { model, version } = live ? await fetchModel() : { model: await loadModel() };
    await new Promise((done) => setTimeout(done)); // let the message paint before the long part
    self.cbv = new App(model);
    $('boot').remove();
    if (live) follow(self.cbv, version);
  } catch (e) {
    console.error(e);
    note.textContent = `${words.failed}: ${e.message}`;
  }
}

start();
