// All use of git goes through here. The repository may be somebody else's, and its configuration
// can name programs to run: hooks, monitors, pagers, and for `git diff` drivers and filters too.
// The first three are switched off below; diffs are worked out here from the stored objects.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { changedLines, likeness } from './diff.js';

const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat'];

/** Output of a git command, or null when it fails (no git, not a checkout, unknown revision). */
function git(root, args, input = '') {
  try {
    return execFileSync('git', [...SAFE, '-C', root, ...args], {
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer: 1 << 30,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    });
  } catch {
    return null;
  }
}
const word = (out) => out?.toString().trim() || null;

/** Tracked files and new ones that are not ignored, or null outside a checkout. */
export function listTracked(root) {
  const out = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  return out && [...new Set(out.toString().split('\0').filter(Boolean))];
}

export function headOf(root) {
  return word(git(root, ['rev-parse', '--short', 'HEAD'])) || '';
}

/** Files of a revision below root: path -> object id. */
function treeOf(root, revision) {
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

/**
 * Lines that differ between a revision and the files on disk.
 * @returns {{ since: string, base: string, files: Map<string, [number, number][]>, removed: string[] } | null}
 * ranges of 0-based lines, both ends included, in the files as they are now
 */
export function changesSince(root, since) {
  if (since.startsWith('-')) return null; // an option, not a revision
  // From where this branch left the other one, so that its newer commits do not count as ours.
  const base =
    word(git(root, ['merge-base', since, 'HEAD'])) || word(git(root, ['rev-parse', '--verify', '--quiet', `${since}^{commit}`]));
  if (!base) return null;
  const before = treeOf(root, base);
  const files = new Map();
  const differ = new Map();
  const added = new Map();
  const present = new Set();
  for (const file of listTracked(root) || []) {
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

const MOST_PAIRS = 20_000; // compared to find renamed files

/** Files that are new and yet much like one that is gone: [new path, old path]. */
function renames(root, gone, added) {
  const type = (f) => path.extname(f);
  const types = new Set([...added.keys()].map(type));
  const from = [...gone].filter(([f]) => types.has(type(f)));
  if (!from.length || from.length * added.size > MOST_PAIRS) return [];
  const old = readObjects(root, [...new Set(from.map(([, id]) => id))]);
  const pairs = [];
  for (const [was, id] of from) {
    const before = old.get(id)?.toString() ?? '';
    for (const [file, now] of added) {
      if (type(file) !== type(was)) continue;
      const alike = objectId(now, id.length) === id ? 2 : likeness(before, now.toString());
      if (alike >= 0.5) pairs.push([alike, file, was]);
    }
  }
  const done = new Set();
  return pairs
    .sort((a, b) => b[0] - a[0])
    .filter(([, file, was]) => !done.has(`+${file}`) && !done.has(`-${was}`) && done.add(`+${file}`) && done.add(`-${was}`))
    .map(([, file, was]) => [file, was]);
}

function objectId(content, length) {
  return createHash(length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');
}
