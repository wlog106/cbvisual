// How does one thing reach another? The shortest chain of uses between them, following a call
// through an interface on to the code that implements it.
import { fileOf, withMembers, within } from './graph.js';
import { isShown } from './relations.js';
import { isFunction } from './symbols.js';

/** The nodes that stand for something in a search: itself, a file's symbols, or all in a folder. */
function membersOf(graph, n) {
  if (n.type === 'sym') return new Set(withMembers(n));
  if (n.type === 'file') return new Set([n, ...n.syms]);
  const out = new Set();
  for (const f of graph.files) {
    if (!f.parent || !within(f, n)) continue;
    out.add(f);
    for (const s of f.syms) out.add(s);
  }
  return out;
}

/**
 * @returns {{ node: object, how: 'start' | 'uses' | 'implemented' }[] | null} the steps from `from`
 * to `to`, both included. Unless one uses the other directly, chains of functions are preferred to
 * ones that pass through a type.
 */
export function findPath(graph, root, from, to) {
  const starts = membersOf(graph, from);
  const goals = membersOf(graph, to);
  // When the goal holds the start, what is meant is the rest of it.
  if ([...starts].every((s) => goals.has(s))) for (const s of starts) goals.delete(s);
  const code = (set) => new Set([...set].filter(isFunction));
  const any = walk(root, starts, goals, () => true);
  if (!any || any.length === 2) return any; // it says so itself: no detour needed
  return walk(root, code(starts), code(goals), isFunction) || walk(root, code(starts), goals, isFunction) || any;
}

function walk(root, starts, goals, allowed) {
  const came = new Map(); // node -> [previous node, how]
  let edge = [];
  for (const s of starts) {
    if (goals.has(s)) continue; // one lies inside the other: leave it before looking for it
    came.set(s, null);
    edge.push(s);
  }
  while (edge.length) {
    const next = [];
    for (const n of edge) {
      const ways = [...n.out.map(([t]) => [t, 'uses']), ...(n.subs || []).map((t) => [t, 'implemented'])];
      for (const [t, how] of ways) {
        if (came.has(t) || !isShown(t, root)) continue;
        const end = goals.has(t);
        if (!end && !allowed(t)) continue;
        came.set(t, [n, how]);
        if (end) return unwind(came, t);
        next.push(t);
      }
    }
    edge = next;
  }
  return null;
}

/**
 * Where no way leads from one to the other: the nearest function that reaches both, or null. Data that goes through a
 * channel or over the network leaves no trace in the code, but somebody has set both ends going.
 */
export function meetingPoint(graph, root, a, b) {
  const [near, far] = [a, b].map((n) => distances(root, membersOf(graph, n)));
  let best = null;
  for (const [n, way] of near) {
    const sum = way + (far.get(n) ?? Infinity);
    if (sum < Infinity && isFunction(n) && (!best || sum < best.sum || (sum === best.sum && n.id < best.n.id))) best = { n, sum };
  }
  return best && best.n;
}
/** How many steps lead from each function to one of the goals. */
function distances(root, goals) {
  const found = new Map([...goals].map((n) => [n, 0]));
  for (const [n, way] of found) {
    const before = [...n.in.map(([user]) => user), ...(n.bases || [])];
    for (const x of before) if (isFunction(x) && !found.has(x) && isShown(x, root)) found.set(x, way + 1);
  }
  return found;
}

function unwind(came, end) {
  const steps = [];
  for (let n = end; n;) {
    const back = came.get(n);
    steps.unshift({ node: n, how: back ? back[1] : 'start' });
    n = back?.[0];
  }
  return steps;
}

/** The line where a symbol (or file) first mentions another, or null. */
export function mentionOf(user, target) {
  const f = fileOf(user);
  const want = target.type === 'sym' ? target.id : -target.id - 1;
  let line = 0;
  let at = 0;
  for (let i = 0; i < f.refAt.length; i++) {
    if (f.refTo[i] !== want) continue;
    for (let nl = f.src.indexOf('\n', at); nl >= 0 && nl < f.refAt[i]; nl = f.src.indexOf('\n', at)) {
      line++;
      at = nl + 1;
    }
    if (user.type === 'file' || (line >= user.l0 && line <= user.l1)) return line;
  }
  return null;
}
