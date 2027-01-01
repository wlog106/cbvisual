// What a name in an import stands for after the tsconfig.json or jsconfig.json around the file.
import { builtinModules } from 'node:module';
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

const isText = (v) => typeof v === 'string';
/** Modules that come with Node. A folder `events` in the project does not replace them. */
const BUILTIN = new Set(builtinModules);

export class TsConfigs {
  constructor(manifests) {
    this.files = new Map(); // path -> what is written there
    this.byDir = new Map(); // folder -> its settings
    this.memo = new Map();
    for (const f of manifests) if (CONFIG.test(f.path)) this.files.set(f.path, { dir: f.dir, json: looseJson(f.src) });
    for (const [at, { dir, json }] of this.files) {
      const { url, paths } = this.read(at);
      if (!url && !paths) continue;
      const place = (way, from) => (HERE.test(way) ? join(dir, way.replace(HERE, '.')) : join(from, way));
      const base = url && place(url.way, url.dir);
      const names = (paths?.list || []).map(([name, targets]) => {
        const [head, tail] = name.split('*');
        return { name, head, tail, targets: targets.map((way) => place(way, base ?? paths.dir)) };
      });
      const covers = Array.isArray(json.include || json.files)
        ? [json.include, json.files].flat().filter(isText).map((way) => join(dir, way.split('*')[0])) // prettier-ignore
        : [dir];
      if (!this.byDir.has(dir)) this.byDir.set(dir, []);
      this.byDir.get(dir).push({ isFirst: FIRST.test(at), base, names, covers });
    }
  }
  /** Settings of one file over those that it extends, each with the folder of the file that says it. */
  read(at, seen = new Set()) {
    const file = this.files.get(at);
    if (!file?.json || seen.has(at)) return {};
    seen.add(at);
    const { dir, json } = file;
    let found = {};
    for (const from of [json.extends].flat()) {
      if (!isText(from) || from[0] !== '.') continue; // from a package, which is not here
      const to = join(dir, from);
      const next = this.read(this.files.has(to) ? to : `${to}.json`, seen);
      found = { url: next.url || found.url, paths: next.paths || found.paths };
    }
    const { baseUrl, paths } = json.compilerOptions || {};
    const url = isText(baseUrl) ? { way: baseUrl, dir } : found.url;
    if (!paths || typeof paths !== 'object') return { url, paths: found.paths };
    const list = Object.entries(paths)
      .filter(([, to]) => Array.isArray(to))
      .map(([name, to]) => [name, to.filter(isText)]);
    // The more that a pattern says, the earlier its turn. One without a star says it all.
    const weight = ([name]) => (name.includes('*') ? name.indexOf('*') : Infinity);
    return { url, paths: { dir, list: list.sort((a, b) => (weight(a) === weight(b) ? 0 : weight(b) - weight(a))) } };
  }
  /** What a name stands for after the settings of one file. */
  after({ base, names }, spec, open) {
    for (const { name, head, tail, targets } of names) {
      if (tail === undefined ? spec !== name : !spec.startsWith(head) || !spec.endsWith(tail)) continue;
      const star = tail === undefined ? '' : spec.slice(head.length, spec.length - tail.length);
      for (const to of targets) {
        const file = open(join(to.replace('*', star)));
        if (file) return file;
      }
    }
    if (!isText(base) || BUILTIN.has(spec) || spec.startsWith('node:')) return null;
    return open(join(base, spec)) || null;
  }
  /**
   * @param {(path: string) => object|null} open gives the file at a path without its ending
   * @returns {object|null|undefined} undefined if no settings speak of it, null if they do not agree
   */
  locate(f, spec, open) {
    for (let dir = f.dir; ; dir = above(dir)) {
      const all = this.byDir.get(dir) || [];
      const key = `${dir} ${spec}`;
      if (!this.memo.has(key))
        this.memo.set(key, all.map((c) => ({ ...c, file: this.after(c, spec, open) })).filter((c) => c.file)); // prettier-ignore
      let found = this.memo.get(key);
      // tsconfig.json, or else those beside it, such as tsconfig.app.json, for the files that each is for.
      if (found.some((c) => c.isFirst)) found = found.filter((c) => c.isFirst);
      if (found.length > 1) {
        const own = found.filter((c) =>
          c.covers.some((to) => f.path === to || f.path.startsWith(to && !to.endsWith('/') ? `${to}/` : to)),
        );
        found = own.length ? own : found;
      }
      if (found.length) return found.every((c) => c.file === found[0].file) ? found[0].file : null;
      if (!dir) return undefined;
    }
  }
}
