// When files last changed, and how often, from the commits that lead to the one that is checked out.
// Only days and numbers go on the map: nobody's name, no messages.
import fs from 'node:fs';
import path from 'node:path';
import { commitsOf, idOf, topOf, treeOf } from './git.js';

const DAY = 86400;
const YEAR = 365; // days before the last commit in which changes are counted
const MOST = 1_000_000; // characters of a list of commits
const seen = { key: '', history: null }; // a live map asks at every change of a file, but commits are rare
const dayOf = (time) => Math.floor(time / DAY); // in UTC, for a commit has one date wherever it is looked at

/** Commits that a project asks to be passed over, such as those that only laid out the code anew. */
function toIgnore(root) {
  try {
    const file = path.join(topOf(root), '.git-blame-ignore-revs');
    const is = fs.lstatSync(file);
    if (!is.isFile() || is.size > MOST) return []; // a link or a pipe could go on forever
    return fs.readFileSync(file, 'utf8').match(/^[0-9a-f]{40,64}/gm) || [];
  } catch {
    return [];
  }
}

/**
 * @returns {{ asOf: number, days: number, from: number | null, files: Map<string, [number, number]> } | null}
 * asOf: seconds, the time of the last commit, which the rest is counted back from. days: how long back changes are
 * counted. from: how many days back the history reaches where its beginning is not known. files: days since the
 * last change, or -1 if that is not known, and the number of commits within `days`.
 */
export function historyOf(root) {
  const head = idOf(root, 'HEAD');
  if (!head) return null;
  const ignored = toIgnore(root);
  const key = [root, head, ...ignored].join('\n');
  if (seen.key !== key) Object.assign(seen, { key, history: read(root, head, new Set(ignored)) });
  return seen.history;
}

function read(root, head, ignored) {
  const { commits, since } = commitsOf(root, head);
  if (!commits.some((c) => c.changes.length)) return null; // a clone of the last commit alone
  const asOf = commits[0].time;
  const ago = (time) => Math.max(0, dayOf(asOf) - dayOf(time));
  const from = since === null ? null : ago(since);
  const days = Math.max(1, Math.min(YEAR, from ?? YEAR));
  const present = treeOf(root, head);
  const now = namesNow(commits, present);
  const files = new Map([...present.keys()].map((f) => [f, [-1, 0]]));
  for (const [i, { id, time, changes }] of commits.entries()) {
    const day = ago(time);
    if (from !== null && day > from) continue; // others of that time are not here
    for (const { how, file } of changes) {
      // Moved as it was: the same file, and nothing in it changed.
      if (how === 'R' || how === 'D' || (how !== 'A' && ignored.has(id))) continue;
      const entry = files.get(now(file, i));
      if (!entry) continue;
      entry[0] = entry[0] < 0 ? day : Math.min(entry[0], day);
      if (day <= days) entry[1]++;
    }
  }
  return { asOf, days, from, files };
}

/** (name in commit number i) -> the name that this file has today. */
function namesNow(commits, present) {
  const moves = new Map(); // old name -> [[number of the commit, new name]], the latest first
  const births = new Map(); // name -> number of the commit that made a file of that name after one was removed
  const made = new Map();
  for (const [i, { changes }] of commits.entries())
    for (const { how, file, was } of changes) {
      if (how === 'R') moves.set(was, [...(moves.get(was) || []), [i, file]]);
      if (how === 'A' && !made.has(file)) made.set(file, i);
      if (how === 'D' && made.has(file) && !births.has(file)) births.set(file, made.get(file));
    }
  return (name, i) => {
    for (let steps = 0; steps < 50; steps++) {
      if (births.has(name) && i > births.get(name)) return null; // an earlier file, which is gone
      const all = moves.get(name);
      // Changed on one branch after it was renamed on another: that file is the renamed one, unless there is one of this name.
      const next = all && (all.findLast(([at]) => at < i) || (present.has(name) ? null : all[0]));
      if (!next) return name;
      [i, name] = next;
    }
    return name;
  };
}
