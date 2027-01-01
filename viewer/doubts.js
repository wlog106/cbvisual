// What one may want to look at in a code base that one takes over: folders that use each other, and code that nothing names.
import { CODE, TEST, fileOf, holds } from './graph.js';
import { isFunction } from './symbols.js';

/**
 * Folders that use each other, though neither lies in the other. `count` are the references that go the weaker way:
 * without those there would be no circle.
 * @returns {{ from: object, to: object, count: number, back: number }[]}
 */
export function circlesOf(graph, root) {
  const uses = new Map(); // folder -> folder it uses -> references
  for (const n of [...graph.files, ...graph.syms]) {
    const to = fileOf(n).parent;
    if (!to || fileOf(n).cls === TEST) continue;
    for (const [user, count] of n.in) {
      const from = fileOf(user).parent;
      if (!from || from === to || fileOf(user).cls === TEST) continue;
      if (!uses.has(from)) uses.set(from, new Map());
      uses.get(from).set(to, (uses.get(from).get(to) || 0) + count);
    }
  }
  const found = [];
  for (const [from, all] of uses)
    for (const [to, count] of all) {
      const back = uses.get(to)?.get(from);
      if (!back || count > back || (count === back && from.path > to.path)) continue;
      if (holds(root, from) && holds(root, to) && !holds(from, to) && !holds(to, from)) found.push({ from, to, count, back });
    }
  return found.sort((a, b) => b.back / b.count - a.back / a.count || b.back - a.back);
}

const SELDOM = 3; // commits, or files that use it: fewer are nothing to speak of
/**
 * Files that change often and that many others lean on: of all code files they are in the first tenth by both. A change
 * there reaches far, and there will be one.
 * @returns {{ file: object, commits: number, users: number }[]} what weighs most first
 */
export function riskyIn(graph, root) {
  const users = new Map();
  for (const [a, b] of graph.fileEdges) if (a !== b && a.cls !== TEST) users.set(b, (users.get(b) || 0) + 1);
  const all = graph.files
    .filter((f) => f.cls === CODE && f.history && holds(root, f))
    .map((file) => ({ file, commits: file.history[1], users: users.get(file) || 0 }));
  const first = (by) => Math.max(SELDOM, all.map((x) => x[by]).sort((a, b) => b - a)[Math.ceil(all.length / 10) - 1] ?? 0);
  const [commits, leaning] = [first('commits'), first('users')];
  return all
    .filter((x) => x.commits >= commits && x.users >= leaning)
    .sort((a, b) => b.commits * b.users - a.commits * a.users || a.file.id - b.file.id);
}

const STARTS = /^(main|init|_?_\w+__|_repr_\w+_|(test|benchmark|example|fuzz)(?![a-z]).*)$/i;
// Java's and C#'s own machinery looks for these by name.
const AWAITED = /^((read|write)Object|readResolve|writeReplace|MoveNext|Deconstruct|GetEnumerator|GetAwaiter|Dispose)$/;
// Vue calls these of a component.
const HOOK =
  /^(before(Create|Mount|Update|Unmount|Destroy|RouteEnter|RouteUpdate|RouteLeave)|created|mounted|updated|unmounted|destroyed|activated|deactivated|errorCaptured|renderTracked|renderTriggered|serverPrefetch|data|setup)$/;
const PLAIN = /^[\p{L}_$][\p{L}\p{N}_$]*$/u; // not `operator==`, `~Table` or "a-b"
// this[n.type](n), or const walk = this[n.type]; walk(n): which method that is stands nowhere
const BY_NAME =
  /\bthis\[[a-z][^\]'"`]*\]\s*(\?\.\s*)?\(|\b(\w+)\s*=\s*this\[[a-z][^\]'"`]*\](?=[\s\S]{0,400}\b\2(\.call|\.apply|\?\.)?\()/;
const BESIDES = /(^|\/)(examples?|samples?|snippets?|docs?|benchmarks?|bench|metrics)\//i; // each is there to be read or run by itself
const MARK = /^\s*(@\w|\[[A-Z]|#\[)/; // a decorator or an attribute: something finds it by that

/** Functions whose name stands nowhere but where they are written, tests and texts included. The longest first. */
export function namelessIn(graph, root) {
  const doubts = graph.syms.filter((s) => {
    const { file } = s;
    if (
      file.cls !== CODE ||
      !holds(root, file) ||
      BESIDES.test(file.path) ||
      !isFunction(s) ||
      s.l1 === s.l0 ||
      s.kind === 'constructor'
    )
      return false;
    return (
      !s.in.length &&
      !s.bases.length &&
      !STARTS.test(s.name) &&
      !AWAITED.test(s.name) &&
      !(HOOK.test(s.name) && (file.path.endsWith('.vue') || s.recv === 'default')) &&
      s.recv !== 'watch' &&
      PLAIN.test(s.name) &&
      !isMarked(s) &&
      !isAsked(s)
    );
  });
  const count = new Map(doubts.map((s) => [s.name, 0]));
  const written = new Map();
  for (const s of graph.syms) if (count.has(s.name)) written.set(s.name, (written.get(s.name) || 0) + 1);
  const [made, ends] = [new Set(), new Set()]; // beginnings that names are put together from: 'clean_%s', f'visit_{kind}'
  for (const f of graph.files) {
    const text = f.src || '';
    for (const [word] of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) if (count.has(word)) count.set(word, count.get(word) + 1);
    for (const [, start] of text.matchAll(/["'`]([A-Za-z]\w*?)(?:%|\$?\{|["'`]\s*(?:\+|\.\s*\$))/g)) made.add(start);
    if (/^(c|cpp)$/.test(f.lang)) addPasted(text, made, ends);
  }
  const isMade = (name) =>
    [...name.matchAll(/(?<=[a-z\d])(?=[A-Z])|(?<=_)|(?=_)/g)].some(
      (m) => made.has(name.slice(0, m.index)) || ends.has(name.slice(m.index)),
    );
  return doubts
    .filter((s) => count.get(s.name) <= written.get(s.name) && !isMade(s.name))
    .sort((a, b) => b.l1 - b.l0 - (a.l1 - a.l0));
}
/** C's preprocessor puts names together too: #define RUN(mode) fast_##mode##_body */
function addPasted(text, made, ends) {
  for (const [all, given = ''] of text.matchAll(/^[ \t]*#[ \t]*define[ \t]+\w+(?:\(([^)]*)\))?(?:[^\n\\]|\\[\s\S])*/gm)) {
    const own = new Set(given.match(/\w+/g)); // these stand for something else each time
    for (const [, start] of all.matchAll(/(\w+?)_?\s*##/g)) if (!own.has(start)) made.add(start).add(`${start}_`);
    for (const [, end] of all.matchAll(/##\s*(\w+)/g)) if (!own.has(end)) ends.add(end);
  }
}
/** Is it there because somebody else's code asks for it, or finds it by its name? */
function isAsked(s) {
  if (s.up < 0 && s.file.lang !== 'rust') return false;
  if (/^(javascript|typescript|tsx|vue|svelte)$/.test(s.file.lang)) return BY_NAME.test(s.file.src);
  if (s.file.lang !== 'rust') return false;
  // impl Buf for Bytes: with a trait that is on the map, it would have an arrow to that.
  const lines = s.file.src.split('\n', s.line + 1);
  const depth = /^\s*/.exec(lines[s.line])[0].length;
  for (let i = s.line - 1; i >= 0; i--) {
    const head = /^(\s*)(unsafe\s+)?impl\b/.exec(lines[i]);
    if (head && head[1].length < depth)
      return /\sfor\s/.test(
        lines
          .slice(i, i + 4)
          .join(' ')
          .split('{')[0],
      );
  }
  return false;
}
function isMarked(s) {
  const lines = s.file.src.split('\n', s.line + 1);
  for (let i = s.line; i >= Math.max(0, s.l0 - 1); i--) if (MARK.test(lines[i])) return true;
  return false;
}
