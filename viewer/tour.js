// A way through the map for somebody who sees it for the first time: from where the program starts to what everything
// leans on, a few words at each stop.
import { $, h } from './dom.js';
import { CODE, TEST, fileOf, withMembers } from './graph.js';
import { entryPoints, filesFrom, isAside, isShown, mostLeanedOn, publicFace, SAID } from './relations.js';
import { isFunction, isTypeSymbol, titleOf } from './symbols.js';
import { findPath } from './trace.js';

export const FEW_FILES = 4; // fewer need nobody to show one around
const NAMES = 3;
const [SHORT_WAY, LONG_WAY_IN] = [3, 7]; // functions on a path that is worth following
const TRIES = 30;
const MANY_USERS = 3; // files: of what fewer use nobody says that it is at the core
const REACHED = 3; // files: what reaches fewer is no program worth starting from
const FRONT = /^(__init__|index|lib|mod)\.\w+$/;

/** Functions or types of the code itself: those that many parts of it use, and that do much themselves. */
function pillarsOf(graph, root, is) {
  const users = (s) => new Set(s.in.map(([u]) => fileOf(u)).filter((f) => f !== s.file && f.cls === CODE && !isAside(f)));
  // Forty files of one folder that all use the same thing say less than five folders.
  const spread = (files) => {
    const dirs = new Map();
    for (const f of files) dirs.set(f.dir, (dirs.get(f.dir) || 0) + 1);
    return [...dirs.values()].reduce((sum, n) => sum + Math.sqrt(n), 0);
  };
  const work = (s) => new Set([...withMembers(s)].flatMap((x) => x.out.map(([t]) => t)).filter((t) => t.file !== s.file)).size;
  return graph.syms
    .filter((s) => is(s) && s.file.cls === CODE && s.weight > 1 && isShown(s, root) && !isAside(s))
    .map((s) => ({ s, files: users(s) }))
    .filter((x) => x.files.size > 1)
    .map(({ s, files }) => ({
      s,
      users: files.size,
      score: spread(files) * (is === isFunction ? work(s) : Math.sqrt(s.l1 - s.l0 + 1)),
    }))
    .sort((a, b) => b.score - a.score || a.s.id - b.s.id);
}

/** For a library: the file whose things tests and examples use the most. */
function frontDoor(graph, root) {
  const users = new Map();
  for (const [a, b] of graph.fileEdges)
    if (b.cls === CODE && !isAside(b) && isShown(b, root) && (a.cls === TEST || isAside(a)))
      users.set(b, (users.get(b) || 0) + 1);
  return [...users].sort((a, b) => b[1] - a[1] || a[0].id - b[0].id)[0]?.[0] || null;
}

/** The first of the pillars that a chain of a few functions leads to. */
function wayIn(graph, root, start, pillars) {
  for (const { s, users } of pillars.filter((x) => x.users >= MANY_USERS).slice(0, TRIES)) {
    if (s.file === fileOf(start)) continue;
    const steps = findPath(graph, root, start, s);
    // Through the main function of something else it is a side road: redis-check-rdb is a part of redis-server.
    const isAstray = steps?.slice(1).some(({ node }) => /main$/i.test(node.name));
    if (steps && !isAstray && steps.length >= SHORT_WAY && steps.length <= LONG_WAY_IN) return { to: s, steps, users };
  }
  return null;
}

/**
 * @returns {{ key: string, facts: object[], node?: object, pair?: { from: object, to: object } }[]} what to show one after the
 * other; `key` says why, and `facts` are what its words take
 */
export function stopsOf(graph, root) {
  const told = namer(graph, root);
  const stops = [{ key: 'whole', node: root, facts: [root.count, largestIn(root).slice(0, NAMES).map(told)] }];
  const been = new Set();
  const add = (key, node, ...facts) => {
    if (been.has(node)) return;
    been.add(node);
    stops.push({ key, node, facts: [told(node), ...facts] });
  };
  const start = startOf(graph, root);
  if (start) add(start.key, start.node, fileOf(start.node).path, usedBy(start.node));
  const way = start && wayIn(graph, root, start.node, pillarsOf(graph, root, isFunction));
  if (way) {
    const pair = { from: start.node, to: way.to };
    stops.push({ key: 'way', pair, facts: [told(pair.from), told(pair.to), way.steps.length, way.users] });
  }
  const isLarge = root.regions.length > 2; // else the whole says it already
  const { areas, byFile } = mostLeanedOn(graph);
  if (areas.length && isLarge) add('leaned', areas[0][0], areas[0][1], byFile);
  const type = pillarsOf(graph, root, isTypeSymbol)[0];
  if (type) {
    add('type', type.s, type.users);
    been.add(type.s.file);
  }
  const large = byLines(root.regions).find((r) => !been.has(r) && r.cls !== TEST && !isAside(r));
  if (large && isLarge) add('large', large, Math.round((100 * large.lines) / root.lines), offeredBy(large));
  return [...stops, { key: 'end', node: root, facts: [] }];
}

/** The parts with the most lines. Of a folder that holds most of the whole, its own parts. */
function largestIn(root) {
  let parts = byLines(root.kids);
  while (parts[0]?.type === 'dir' && parts[0].kids.length > 2 && parts[0].lines * 2 > root.lines)
    parts = byLines([...parts[0].kids, ...parts.slice(1)]);
  return parts;
}
/** What to call something in a sentence: by its path, if there are others of the same name. */
function namer(graph, root) {
  const seen = new Map();
  for (const n of [...graph.files.filter((f) => f.parent), ...root.regions.filter((r) => r.type === 'dir')])
    seen.set(n.name, (seen.get(n.name) || 0) + 1);
  return (n) => (n.type !== 'sym' && seen.get(n.name) > 1 ? n.path : titleOf(n));
}
const offeredBy = (n) =>
  [
    ...new Set(
      publicFace(n)
        .map(([s]) => s)
        .filter((s) => s.up < 0 && s.kind !== 'proto')
        .map((s) => s.name),
    ),
  ].slice(0, NAMES);

/** Where the program starts or, for a library, the file whose things tests and examples use the most. */
function startOf(graph, root) {
  const all = entryPoints(graph).filter((n) => isShown(n, root) && !isAside(n));
  const main = all.find((n) => filesFrom(n) >= REACHED) || all[0];
  const door = frontDoor(graph, root);
  // A module of a library that can also be run by itself is not where anything starts.
  const isMeant =
    main &&
    filesFrom(main) >= REACHED &&
    !(door && main.entry && main.entry < SAID && (FRONT.test(door.name) || FRONT.test(main.name)));
  if (isMeant || (main && !door)) return { key: 'start', node: main };
  return door && { key: 'door', node: door };
}
const byLines = (list) => list.toSorted((a, b) => b.lines - a.lines || (a.path < b.path ? -1 : 1));

/** The largest functions, or else types, of other files that a file or function uses, in the order in which it does. */
function usedBy(n) {
  const own = n.type === 'sym' ? [n] : [n, ...n.syms];
  const all = [...new Set(own.flatMap((x) => x.out.map(([t]) => t)))].filter((t) => t.type === 'sym' && fileOf(t) !== fileOf(n));
  const size = (t) => t.l1 - t.l0;
  const pick = (list, count) => new Set(list.toSorted((a, b) => size(b) - size(a)).slice(0, count));
  const functions = pick(all.filter(isFunction), NAMES);
  const types = pick(all.filter(isTypeSymbol), NAMES - functions.size);
  return [...new Set(all.filter((t) => functions.has(t) || types.has(t)).map((t) => t.name))];
}

/** The card at the foot of the map that leads through the stops. */
export class Tour {
  constructor(app) {
    this.app = app;
    this.box = $('tour');
    this.stops = []; // none: not on a tour
    this.at = 0;
    this.isAway = false; // has one gone somewhere else since?
    this.box.addEventListener('keydown', (e) => this.key(e));
  }
  get isOn() {
    return this.stops.length > 0;
  }
  start() {
    const { app } = this;
    app.journey.remember(); // Back leads to where one was before, not through the stops
    if (app.only) app.showAll();
    // Nodes are those of one layout, and it may change on the way.
    const held = (n) => n && app.nameOf(n);
    this.stops = stopsOf(app.graph, app.root).map(({ node, pair, ...stop }) => ({
      ...stop,
      node: held(node),
      pair: pair && [held(pair.from), held(pair.to)],
    }));
    app.welcome(false);
    document.body.classList.add('touring');
    this.show(0);
    this.box.querySelector('.next').focus({ preventScroll: true });
  }
  end() {
    if (!this.isOn) return;
    const isInside = this.box.contains(document.activeElement);
    this.stops = [];
    this.box.hidden = true;
    document.body.classList.remove('touring');
    this.app.setInset();
    this.app.placeMeaning();
    this.app.showOverflow();
    this.app.showCard(); // which offers the tour again
    if (isInside) this.app.keys.toMap();
  }
  show(at) {
    const { app } = this;
    this.at = at;
    this.isGoing = true;
    this.isAway = false;
    this.write();
    app.setInset(); // the card is as high as its words
    app.placeMeaning();
    const { node, pair } = this.stops[at];
    if (pair) app.showPath(app.findPair(...pair.map((id) => app.findNamed(id) || app.root)));
    else app.lead(app.findNamed(node) || app.root);
    this.isGoing = false;
  }
  /** Something was selected: is it still what the card speaks of? After the last stop one is meant to go elsewhere. */
  follow() {
    if (!this.isOn || this.isGoing) return;
    const { app } = this;
    const { key, node, pair } = this.stops[this.at];
    const same = (id, n) => n && app.findNamed(id) === n;
    const isHere = pair
      ? app.pair?.steps && same(pair[0], app.pair.from) && same(pair[1], app.pair.to)
      : !app.pair && same(node, app.view.selected || app.root);
    if (key === 'end' || Boolean(isHere) !== this.isAway) return;
    this.isAway = !isHere;
    this.write();
  }
  step(by) {
    const next = this.at + by;
    if (next < 0) return;
    if (next >= this.stops.length) this.end();
    else this.show(next);
  }
  key(e) {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (e.key !== 'Escape' && !by) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (by) this.step(this.at + by < this.stops.length ? by : 0);
    else this.end();
  }
  /** Written anew at each stop, and when the language changes. */
  write() {
    if (!this.isOn) return;
    const { words } = this.app;
    const { key, facts } = this.stops[this.at];
    const isLast = this.at === this.stops.length - 1;
    const isTouch = matchMedia('(pointer: coarse)').matches;
    const focused = this.box.contains(document.activeElement) && document.activeElement.className;
    const button = (name, label, onclick, attrs) => h('button', { class: name, type: 'button', onclick, ...attrs }, label);
    this.box.setAttribute('aria-label', words.tour);
    this.box.classList.toggle('away', this.isAway);
    this.box.replaceChildren(
      button('ico close', '✕', () => this.end(), { title: words.tourEnd, 'aria-label': words.tourEnd }),
      h(
        'div',
        { role: 'status' },
        h('h2', {}, words.stops[key].title, h('small', {}, `${this.at + 1} / ${this.stops.length}`)),
        h('p', {}, words.stops[key].text(...(isLast ? [isTouch] : facts))),
      ),
      h(
        'div',
        { class: 'actions' },
        this.isAway
          ? button('before', words.tourAgain, () => this.show(this.at))
          : button('before', words.tourBack, () => this.step(-1), { disabled: this.at === 0 }),
        button('next', isLast ? words.done : words.tourNext, () => this.step(1)),
      ),
    );
    this.box.hidden = false;
    if (focused) (this.box.querySelector(`[class="${focused}"]:not(:disabled)`) || this.box.querySelector('.next')).focus();
  }
}
