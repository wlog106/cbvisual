// All use of git goes through here. The repository may be somebody else's, and its configuration
// can name programs to run: hooks, monitors, pagers, and for `git diff` drivers and filters too.
// The first three are switched off below; diffs are worked out here from the stored objects.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedLines, likeness, linesOf } from './diff.js';

const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat'];

// The folder that was asked for decides which repository this is about, and not a hook or a script
// that we were started from: GIT_DIR and its like would have git answer for another one.
const KEEP = /^GIT_(CONFIG|EXEC_PATH|CEILING_DIRECTORIES|DISCOVERY)/;
const surroundings = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') || KEEP.test(k)));

/** Output of a git command, or null when it fails (no git, not a checkout, unknown revision). `fine` are other exit codes. */
function git(root, args, input = '', fine = []) {
  try {
    return execFileSync('git', [...SAFE, '-C', root, ...args], {
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer: 1 << 30,
      env: {
        ...surroundings(),
        GIT_OPTIONAL_LOCKS: '0',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: 'none', // for a git that does not know the line above
      },
    });
  } catch (e) {
    return fine.includes(e.status) ? e.stdout : null;
  }
}
const word = (out) => out?.toString().trim() || null;

const paths = (out) => [...new Set(out.toString().split('\0').filter(Boolean))];

/** A repository can say of itself that its files are somewhere else (core.worktree). Then git's list is not about root. */
function isElsewhere(root) {
  const top = topOf(root);
  if (!top) return true;
  const way = path.relative(fs.realpathSync(top), fs.realpathSync(root));
  return way.split(path.sep)[0] === '..' || path.isAbsolute(way);
}

/** The files that git tracks, or null outside a checkout. */
export function listTracked(root) {
  if (isElsewhere(root)) return null;
  const out = git(root, ['ls-files', '-z', '--cached']);
  return out && paths(out);
}

/** Files that git does not know yet and was not told to ignore. */
export function listNew(root) {
  const out = git(root, ['ls-files', '-z', '--others', '--exclude-standard']);
  return out ? paths(out) : [];
}

/** Whether root lies in a checkout that ignores all of it. */
export const isIgnored = (root) => git(root, ['check-ignore', '-q', '.']) !== null;

/** Whether a file that was just written would go into a checkout with the next `git add`. */
export function isInTheWay(file) {
  const real = fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file); // a link leads to where it is written
  const dir = path.dirname(real);
  return topOf(dir) !== null && git(dir, ['check-ignore', '-q', '--', `./${path.basename(real)}`]) === null;
}

/** Whether root or a folder above it looks like a checkout, whatever git says. */
export function isCheckout(root) {
  for (let at = fs.realpathSync(root); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return true;
    if (at === path.dirname(at)) return false;
  }
}

/** Those of the files below root that a .gitignore there names, although root is no checkout; null if git cannot say. */
export function ignoredAmong(root, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-'));
  try {
    // An empty repository somewhere else, looking at root: git reads the rules, nothing is written there.
    git(dir, ['init', '-q', '--bare', dir]);
    const at = [`--git-dir=${dir}`, `--work-tree=${path.resolve(root)}`];
    // ./ because a name such as :!a.py means something else to git, and 1 is its way to say none.
    const names = files.map((f) => `./${f}`).join('\0');
    const out = git(root, [...at, 'check-ignore', '--no-index', '--stdin', '-z'], names, [1]);
    return out && new Set(paths(out).map((f) => f.slice(2)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Tracked files that a sparse checkout leaves out. They are not gone. */
function listSparse(root) {
  const out = git(root, ['ls-files', '-z', '-t', '--cached']);
  return out ? paths(out).flatMap((l) => (l.startsWith('S ') ? [l.slice(2)] : [])) : [];
}

/**
 * A test for paths below root that lead out of it: `d/a.py` where the folder d was replaced by a
 * link to somewhere else. Git still tracks the file, but what is read there is another one.
 */
export function strays(root) {
  const known = new Map([['', false]]);
  const isLinked = (dir) => {
    if (!known.has(dir)) {
      let is = isLinked(dir.slice(0, Math.max(0, dir.lastIndexOf('/'))));
      try {
        is ||= fs.lstatSync(path.join(root, dir)).isSymbolicLink();
      } catch {
        // Gone; reading the file will say so.
      }
      known.set(dir, is);
    }
    return known.get(dir);
  };
  return (file) => isLinked(file.slice(0, Math.max(0, file.lastIndexOf('/'))));
}

export function headOf(root) {
  return word(git(root, ['rev-parse', '--short', 'HEAD'])) || '';
}

/** The full id of a revision, or null. */
export const idOf = (root, revision) => word(git(root, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]));

const MOST_COMMITS = 20_000;

/**
 * The last commits, newest first, and what they did to the files below root: `how` is A, M, D or R for renamed. A
 * file counts as renamed only when it is still the same, for that is known without reading it. Of a merge only
 * the files count that it adds itself; what it brings together was changed before.
 * `since`: the time from which on every commit is here, or null if all of them are.
 * These two commands, unlike `git log`, do not care for the settings that run other programs.
 * @returns {{ commits: { id: string, time: number, changes: { how: string, file: string, was?: string }[] }[], since: number | null }}
 */
export function commitsOf(root, head, most = MOST_COMMITS) {
  const list = (...args) => word(git(root, ['rev-list', '--timestamp', ...args, head, '--']))?.split('\n') || [];
  const all = list(`--max-count=${most + 1}`).map((l) => l.split(' ')[1]);
  const asked = all.slice(0, most).map((id) => `${id}\n`);
  const isShallow = word(git(root, ['rev-parse', '--is-shallow-repository'])) !== 'false';
  // What the first commit of a shallow clone holds was there before it, so it is not asked for that.
  const fromStart = isShallow ? [] : ['--root'];
  // Submodules are left out, or git would look for .gitmodules, which a clone without file contents may lack.
  const what = ['-r', '-z', '-c', '--name-status', '-M100%', '--no-ext-diff', '--ignore-submodules=all', '--relative'];
  const args = ['diff-tree', '--stdin', ...fromStart, ...what, '--always', '--encoding=UTF-8', '--format=%x01%ct %H'];
  const whole = git(root, args, asked.join(''));
  // Where some old objects are missing git stops at the first of them. What came before is good, but for the last.
  const commits = commitsIn((whole || git(root, args, asked.join(''), [128]))?.toString() || '');
  if (!whole) commits.pop();
  let since = null;
  if (all.length > most || !whole) since = commits.at(-1)?.time ?? null;
  // Where a shallow clone ends, commits have no parents. It is complete back to the youngest of those.
  if (isShallow) for (const l of list('--max-parents=0')) since = Math.max(since ?? 0, Number(l.split(' ')[0]));
  return { commits, since };
}
/** The output of the command above. If it is something else, there are no commits. */
function commitsIn(out) {
  const parts = out.split('\0');
  const commits = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const what = parts[i].replace(/^\n/, '');
    if (what.startsWith('\x01')) {
      const [time, id] = what.slice(1).split(' ');
      commits.push({ id, time: Number(time), changes: [] });
      continue;
    }
    if (!what) continue; // after the head of a merge
    if (!commits.length || !/^[A-Z]+\d*$/.test(what)) return [];
    const { changes } = commits.at(-1);
    if (/^R\d+$/.test(what)) changes.push({ how: 'R', was: parts[++i], file: parts[++i] });
    else if (what.length === 1) changes.push({ how: what, file: parts[++i] });
    else if (/^[AR]+$/.test(parts[i++].trim())) changes.push({ how: 'A', file: parts[i] }); // one letter for each parent
  }
  return commits;
}

/** The folder that the checkout which root is in begins with. */
export const topOf = (root) => git(root, ['rev-parse', '--show-toplevel'])?.toString().replace(/\n$/, '') || null;

/** Files of a revision below root: path -> object id. */
export function treeOf(root, revision) {
  const out = git(root, ['ls-tree', '-r', '-z', revision]);
  const files = new Map();
  for (const line of out?.toString().split('\0') || []) {
    const m = /^100\d+ blob (\w+)\t([\s\S]+)$/.exec(line);
    if (m) files.set(m[2], m[1]);
  }
  return files;
}

/** Contents of many objects at once. */
function readObjects(root, ids) {
  const out = git(root, ['cat-file', '--batch'], ids.map((id) => `${id}\n`).join(''));
  const found = new Map();
  if (!out) return found;
  let at = 0;
  while (at < out.length) {
    const end = out.indexOf(10, at);
    const [id, , size] = out.toString('latin1', at, end).split(' ');
    found.set(id, out.subarray(end + 1, end + 1 + Number(size)));
    at = end + 2 + Number(size);
  }
  return found;
}

/** The commit to compare with, or null when there is no such revision. */
export function baseOf(root, since) {
  if (since.startsWith('-')) return null; // an option, not a revision
  // From where this branch left the other one, so that its newer commits do not count as ours.
  return (
    word(git(root, ['merge-base', since, 'HEAD'])) || word(git(root, ['rev-parse', '--verify', '--quiet', `${since}^{commit}`]))
  );
}

/**
 * Lines that differ between a revision and the files on disk, of those that are listed.
 * @returns {{ since: string, base: string, files: Map<string, [number, number][]>, removed: string[] } | null}
 * ranges of 0-based lines, both ends included, in the files as they are now
 */
export function changesSince(root, since, listed = listTracked(root) || []) {
  const base = baseOf(root, since);
  if (!base) return null;
  const before = treeOf(root, base);
  const files = new Map();
  const differ = new Map();
  const added = new Map();
  const present = new Set(listSparse(root));
  const isStray = strays(root);
  for (const file of listed) {
    if (isStray(file)) continue;
    let now;
    try {
      const at = path.join(root, file);
      if (!fs.lstatSync(at).isFile()) continue;
      now = fs.readFileSync(at);
    } catch {
      continue;
    }
    present.add(file);
    const id = before.get(file);
    if (!id) added.set(file, now);
    else if (id !== objectId(now, id.length)) differ.set(file, { id, now });
  }
  const gone = new Map([...before].filter(([f]) => !present.has(f)));
  for (const [file, was] of renames(root, gone, added)) {
    differ.set(file, { id: gone.get(was), now: added.get(file) });
    added.delete(file);
    gone.delete(was);
  }
  for (const file of added.keys()) files.set(file, [[0, Infinity]]);
  const old = readObjects(root, [...new Set([...differ.values()].map((d) => d.id))]);
  for (const [file, { id, now }] of differ) {
    const ranges = changedLines(old.get(id)?.toString() ?? '', now.toString());
    if (ranges.length) files.set(file, ranges); // none when only the line endings differ
  }
  return { since, base: base.slice(0, 7), files, removed: [...gone.keys()] };
}

const MOST_WORK = 5_000_000; // lines compared to find files that were renamed and changed

/** Files that are new and yet much like one that is gone: [new path, old path]. */
function renames(root, gone, added) {
  if (!gone.size || !added.size) return [];
  const found = [];
  const left = new Set(added.keys());
  const take = (file, was) => {
    left.delete(file);
    lost.delete(was);
    found.push([file, was]);
  };
  const lost = new Map(gone);
  // The same content under another name.
  const byId = new Map();
  for (const [was, id] of gone) byId.set(id, [...(byId.get(id) || []), was]);
  const { length } = gone.values().next().value;
  for (const [file, now] of added) {
    const all = byId.get(objectId(now, length)) || [];
    const at = Math.max(
      0,
      all.findIndex((was) => path.basename(was) === path.basename(file)),
    );
    if (all.length) take(file, all.splice(at, 1)[0]);
  }
  // Much the same content: files that kept their names first, for there may be too many to compare them all.
  const kind = new Map();
  for (const was of lost.keys())
    for (const key of [path.basename(was), `*${path.extname(was)}`]) kind.set(key, [...(kind.get(key) || []), was]);
  const olds = left.size ? readObjects(root, [...new Set(lost.values())]) : new Map();
  const texts = new Map();
  const text = (key, content) => texts.get(key) || texts.set(key, linesOf(content.toString())).get(key);
  let work = 0;
  for (const keyOf of [(f) => path.basename(f), (f) => `*${path.extname(f)}`]) {
    const pairs = [];
    for (const file of left)
      for (const was of kind.get(keyOf(file)) || []) {
        const old = lost.has(was) && olds.get(lost.get(was));
        const now = added.get(file);
        if (!old || work > MOST_WORK || old.length > 2 * now.length || now.length > 2 * old.length) continue;
        const [a, b] = [text(`-${was}`, old), text(`+${file}`, now)];
        work += a.size + 10;
        const alike = likeness(a, b);
        if (alike >= 0.5) pairs.push([alike, file, was]);
      }
    for (const [, file, was] of pairs.sort((a, b) => b[0] - a[0])) if (left.has(file) && lost.has(was)) take(file, was);
  }
  return found;
}

function objectId(content, length) {
  return createHash(length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');
}
