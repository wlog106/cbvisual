// What a name in an import stands for after the tsconfig.json or jsconfig.json around the file.
import path from 'node:path';

const CONFIG = /(^|\/)[jt]sconfig[\w.-]*\.json$/;
const HERE = /^\$\{configDir\}/;
const FIRST = /(^|\/)[jt]sconfig\.json$/;
const join = (...a) => path.posix.normalize(path.posix.join(...a)).replace(/^\.\/?/, '');
const above = (dir) => (dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '');

/** JSON as these files have it, with comments and a comma too many. */
export function looseJson(src) {
  const bare = src.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, text) => text || '');
  try {
    return JSON.parse(bare.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[\]}])/g, (_, text) => text || ''));
  } catch {
    return null; // not ours to fix
  }
}

export class TsConfigs {
  constructor(manifests) {
    this.files = new Map(); // path -> what is written there
    this.byDir = new Map(); // folder -> its settings, tsconfig.json before tsconfig.app.json
    const all = manifests.filter((f) => CONFIG.test(f.path)).sort((a, b) => FIRST.test(b.path) - FIRST.test(a.path) || (a.path < b.path ? -1 : 1)); // prettier-ignore
    for (const f of all) this.files.set(f.path, { dir: f.dir, json: looseJson(f.src) });
    for (const f of all) {
      const found = this.read(f.path);
      if (found.base === null && !found.paths.length) continue;
      if (!this.byDir.has(f.dir)) this.byDir.set(f.dir, []);
      this.byDir.get(f.dir).push(found);
    }
  }
  /** Settings of one file over those that it extends: { base: folder or null, paths: [pattern, folder, targets][] } */
  read(at, seen = new Set()) {
    const none = { base: null, paths: [] };
    const file = this.files.get(at);
    if (!file?.json || seen.has(at)) return none;
    seen.add(at);
    const { dir, json } = file;
    const isText = (v) => typeof v === 'string';
    let found = none;
    for (const from of [json.extends].flat()) {
      if (!isText(from) || from[0] !== '.') continue; // from a package, which is not here
      const to = join(dir, from);
      const next = this.read(this.files.has(to) ? to : `${to}.json`, seen);
      found = { base: next.base ?? found.base, paths: next.paths.length ? next.paths : found.paths };
    }
    const { baseUrl, paths } = json.compilerOptions || {};
    const here = (way) => join(dir, way.replace(HERE, '.'));
    const base = isText(baseUrl) ? here(baseUrl) : found.base;
    if (!paths || typeof paths !== 'object') return { base, paths: found.paths };
    const all = Object.entries(paths)
      .filter(([, to]) => Array.isArray(to))
      .map(([name, to]) => [name, base ?? dir, to.filter(isText).map((way) => way.replace(HERE, '.'))]);
    // The more that a pattern says, the earlier its turn.
    return { base, paths: all.sort((a, b) => b[0].split('*')[0].length - a[0].split('*')[0].length) };
  }
  /** @param {(path: string) => object|null} open gives the file at a path without its ending */
  locate(f, spec, open) {
    for (let dir = f.dir; ; dir = above(dir)) {
      for (const { base, paths } of this.byDir.get(dir) || []) {
        for (const [name, from, targets] of paths) {
          const [head, tail] = name.split('*');
          if (tail === undefined ? spec !== name : !spec.startsWith(head) || !spec.endsWith(tail)) continue;
          const star = tail === undefined ? '' : spec.slice(head.length, spec.length - tail.length);
          for (const to of targets) {
            const file = open(join(from, to.replace('*', star)));
            if (file) return file;
          }
        }
        const file = base !== null && open(join(base, spec));
        if (file) return file;
      }
      if (!dir) return null;
    }
  }
}
