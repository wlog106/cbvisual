// `#if` in C#: which of the branches counts. A project is often built for several versions of .NET; the map
// shows the newest. What is left out is blanked, so that everything else stays where it was.
import path from 'node:path';
import { fitsPath } from '../patterns.js';
import { lex } from './csharp-lex.js';

/** 'net8.0' -> what the compiler defines for it. */
function builtIn(target) {
  const out = ['TRACE'];
  let m = /^net(?:coreapp)?(\d+)\.(\d)/.exec(target);
  if (m) {
    const [major, minor] = [Number(m[1]), Number(m[2])];
    out.push('NETCOREAPP', major >= 5 ? 'NET' : '', `${major >= 5 ? 'NET' : 'NETCOREAPP'}${major}_${minor}`);
    for (const v of ['1_0', '1_1', '2_0', '2_1', '2_2', '3_0', '3_1'])
      if (Number(v.replace('_', '.')) <= major + minor / 10) out.push(`NETCOREAPP${v}_OR_GREATER`);
    for (let v = 5; v <= major; v++) out.push(`NET${v}_0_OR_GREATER`);
  } else if ((m = /^netstandard(\d)\.(\d)/.exec(target))) {
    out.push('NETSTANDARD', `NETSTANDARD${m[1]}_${m[2]}`);
    for (const v of ['1.0', '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '2.0', '2.1'])
      if (Number(v) <= Number(`${m[1]}.${m[2]}`)) out.push(`NETSTANDARD${v.replace('.', '_')}_OR_GREATER`);
  } else if ((m = /^net(\d)(\d)(\d?)/.exec(target))) out.push('NETFRAMEWORK', `NET${m[1]}${m[2]}${m[3]}`);
  return out.filter(Boolean);
}
const rank = (target) => {
  const n = Number(/(\d+)\.?(\d*)/.exec(target)?.slice(1).join('.')) || 0;
  if (/^net(coreapp)?\d+\.\d/.test(target)) return 1000 + n;
  return target.startsWith('netstandard') ? 500 + n : n / 1000;
};

const PROJECT = /(\.csproj|Directory\.Build\.(props|targets))$/i;
const isIn = (dir, of) => !of || dir === of || dir.startsWith(`${of}/`);

/** The project files of a repository, without what is commented out. */
export const projectFiles = (manifests) =>
  manifests
    .filter((f) => PROJECT.test(f.path))
    .map((f) => ({ path: f.path, dir: f.dir, isProject: /proj$/i.test(f.path), src: f.src.replace(/<!--[\s\S]*?(-->|$)/g, '') }))
    .sort((a, b) => a.dir.length - b.dir.length || (a.path < b.path ? -1 : 1));
/** [{ Include: 'a' }] of every <Tag Include="a" ...>. */
export const items = (src, tag) =>
  [...src.matchAll(new RegExp(`<${tag}\\b([^<>]*)>`, 'g'))].map((m) =>
    Object.fromEntries([...m[1].matchAll(/([\w.]+)\s*=\s*"([^"]*)"/g)].map((a) => [a[1], a[2]])),
  );
/** Those that a project is made of: its own, and what stands in the folders above it for all. */
const madeOf = (files, dir) => files.filter((f) => (f.isProject ? f.dir === dir : isIn(dir, f.dir)));

/** Namespaces that every file looks in when a project asks for it, as those made from a template do. */
export const SDK = ['', '.Collections.Generic', '.IO', '.Linq', '.Net.Http', '.Threading', '.Threading.Tasks'].map(
  (s) => `System${s}`,
);
/** <Using Include="Shop.Models" />: namespaces that a project looks in without being told in each file. */
export function usingsIn(files, project) {
  const mine = madeOf(files, project);
  const usings = new Set(mine.some((f) => /<ImplicitUsings>\s*(enable|true)/i.test(f.src)) ? SDK : []);
  const statics = new Set();
  for (const { Include, Remove, Static, Alias } of mine.flatMap((f) => items(f.src, 'Using')))
    if (Remove) usings.delete(Remove);
    else if (Include && !Alias) (/^true$/i.test(Static || '') ? statics : usings).add(Include);
  return { usings: [...usings], statics: [...statics] };
}

/** (folder of a project) -> the folders of all projects that it refers to, and those that they refer to. */
export function reachOf(files) {
  const homes = new Map(); // name of a project -> the folders that have one of that name
  for (const f of files)
    if (f.isProject) {
      const name = path.posix.basename(f.path).replace(/\.\w+$/, '');
      homes.set(name, [...(homes.get(name) || []), f.dir]);
    }
  const dirs = new Set([...homes.values()].flat());
  const folder = (dir, target) => path.posix.join('.', dir, target, '..').replace(/^\.$/, '');
  const refs = (dir) =>
    madeOf(files, dir).flatMap((f) => [
      ...items(f.src, 'ProjectReference').map(({ Include = '' }) => {
        const [, isHere, target] = /^(\$\(MSBuildThisFileDirectory\))?(.*)$/.exec(Include.replaceAll('\\', '/')) || [];
        return folder(isHere ? f.dir : dir, target || '');
      }),
      // Some refer to a neighbour as it was released.
      ...items(f.src, 'PackageReference').flatMap(({ Include }) => homes.get(Include) || []),
    ]);
  const next = new Map(); // without it, the files are read again for every project that refers to one
  const nextTo = (dir) => {
    // What is above a project tells it where to look, also when nothing is there.
    if (!next.has(dir)) next.set(dir, new Set(refs(dir).filter((to) => dirs.has(to))));
    return next.get(dir);
  };
  const memo = new Map();
  return (dir) => {
    if (!memo.has(dir)) {
      const all = new Set([dir]);
      for (const at of all) for (const to of nextTo(at)) all.add(to); // a set goes on with what is added on the way
      memo.set(dir, all);
    }
    return memo.get(dir);
  };
}

const normal = (p) => path.posix.normalize(p).replace(/^\.\/?/, '');
const MOST_PATTERNS = 300; // with a * in them; of plain names there may be thousands
/** A test for paths by a list of patterns. */
function listed(patterns) {
  const isPlain = (p) => !/[*?]/.test(p);
  const names = new Set(patterns.filter(isPlain).map((p) => p.toLowerCase()));
  const tests = [...new Set(patterns.filter((p) => !isPlain(p)))].slice(0, MOST_PATTERNS).map(fitsPath);
  return (p) => names.has(p.toLowerCase()) || tests.some((is) => is(p));
}
/** (folder of a project, all files) -> those that it takes from other folders, and those of its own that it leaves out. */
export function sharedIn(files, dir, paths) {
  const [added, left] = [new Set(), new Set()];
  for (const f of madeOf(files, dir))
    for (const { Include, Remove, Exclude } of items(f.src, 'Compile')) {
      const said = (list) =>
        listed(
          (list || '').split(';').flatMap((pattern) => {
            const isHere = pattern.includes('$(MSBuildThisFileDirectory)');
            const target = pattern.replaceAll('\\', '/').replace('$(MSBuildThisFileDirectory)', './').trim();
            return !target || target.includes('$(') ? [] : [normal(path.posix.join(isHere ? f.dir : dir, target))];
          }),
        );
      const [yes, no] = [said(Include || Remove), said(Exclude)];
      if (Include || Remove) for (const p of paths) if (yes(p) && !no(p)) (Include ? added : left).add(p);
    }
  return { added, left };
}

/** What a project is called where others name it as a friend. */
export function assemblyOf(files, dir) {
  const mine = files.filter((f) => f.isProject && f.dir === dir);
  const name = mine[0] ? path.posix.basename(mine[0].path).replace(/\.\w+$/, '') : '';
  const own = mine.map((f) => /<AssemblyName>\s*([^<$]+?)\s*</.exec(f.src)?.[1]).find(Boolean);
  return own || name;
}
/** [assembly: InternalsVisibleTo("Shop.Tests, PublicKey=...")], or the same in a project file: who may use what is `internal`. */
export const friendsIn = (src) =>
  [...src.matchAll(/InternalsVisibleTo\w*\s*(?:\(\s*"|Include\s*=\s*"|"\s*>\s*<_Parameter1>)([^",<]+)/g)].map((m) => m[1].trim());
/** The friends of the project in a folder, given what stands in its files. */
export function friendsOf(files, dir, sources) {
  const own = assemblyOf(files, dir);
  const all = [...madeOf(files, dir).map((f) => f.src), ...sources].flatMap(friendsIn);
  return new Set(all.map((name) => name.replace(/\$\((AssemblyName|MSBuildProjectName)\)/g, own)));
}

/** From the project files of a repository: file -> the symbols that are defined for it. */
export function symbolsFor(files) {
  const memo = new Map();
  const byDir = new Map();
  return (f) => {
    if (!byDir.has(f.dir)) {
      const mine = files.filter((m) => isIn(f.dir, m.dir));
      const key = mine.map((m) => m.path).join('\n');
      if (!memo.has(key)) memo.set(key, definedIn(mine.map((m) => m.src)));
      byDir.set(f.dir, memo.get(key));
    }
    return byDir.get(f.dir);
  };
}
function definedIn(sources) {
  const targets = sources.flatMap((s) =>
    [...s.matchAll(/<TargetFrameworks?\b[^<>]*>([^<]*)</g)].flatMap((m) => m[1].split(';').map((t) => t.trim())),
  );
  const target = targets.filter((t) => /^net/.test(t)).sort((a, b) => rank(b) - rank(a))[0] || 'net8.0';
  const out = new Set(builtIn(target));
  for (const s of sources)
    for (const group of s.matchAll(/<PropertyGroup\b([^<>]*)>([\s\S]*?)(?:<\/PropertyGroup>|$)/g))
      for (const m of group[2].matchAll(/<DefineConstants\b([^<>]*)>([^<]*)</g))
        if ([group[1], m[1]].every((c) => holds(c, target)))
          for (const name of m[2].split(/[;,\s]+/)) if (/^\w+$/.test(name)) out.add(name);
  return out;
}
/** Condition="'$(TargetFramework)' == 'net6.0'". Of others, only that they are not about a target is known. */
function holds(attributes, target) {
  const condition = /\bCondition\s*=\s*"([^"]*)"/.exec(attributes)?.[1];
  if (!condition) return true;
  const named = [...condition.matchAll(/'\$\(TargetFramework\)'\s*(==|!=)\s*'([^']*)'/g)];
  if (named.length) return named.some(([, op, t]) => (op === '==') === (t === target));
  return !/Configuration|DEBUG|OS\b/i.test(condition) && !/TargetFramework/.test(condition);
}

const DIRECTIVE = /[ \t]*#[ \t]*(if|elif|else|endif|define|undef)\b[ \t]*(.*)/y;
const LINE = /^[ \t]*#[ \t]*(?:if|elif|else|endif)\b/gm;
const blank = (s) => s.replace(/[^\n]/g, ' ');

/** Blank the branches that do not count, and the lines that divide them. */
export function choose(src, defined) {
  if (!/^[ \t]*#[ \t]*if\b/m.test(src)) return src;
  const known = new Set(defined);
  const open = []; // for each #if around: was a branch taken, is this one live, is what is around it live
  let out = '';
  let at = 0;
  const isLive = () => open.every((o) => o.live);
  while (at < src.length) {
    // In a text or a comment such a line is none; but in what does not count, nothing is a text or a comment.
    let m = null;
    const read = (from) => {
      DIRECTIVE.lastIndex = from;
      return (m = DIRECTIVE.exec(src));
    };
    if (isLive()) lex(src, at, { directive: read });
    else {
      LINE.lastIndex = at;
      const next = LINE.exec(src);
      if (next) read(next.index);
    }
    const end = m ? m.index : src.length;
    const text = src.slice(at, end);
    out += isLive() ? text : blank(text);
    if (!m) break;
    out += blank(m[0]);
    at = end + m[0].length;
    const [, word, rest] = m;
    const top = open.at(-1);
    if (word === 'if') {
      const live = truth(rest, known);
      open.push({ live, taken: live });
    } else if (word === 'define') known.add(rest.trim());
    else if (word === 'undef') known.delete(rest.trim());
    else if (!top) continue;
    else if (word === 'elif') {
      top.live = !top.taken && truth(rest, known);
      top.taken ||= top.live;
    } else if (word === 'else') {
      top.live = !top.taken;
      top.taken = true;
    } else if (word === 'endif') open.pop();
  }
  return out;
}

/** (A || B) && !C */
function truth(text, defined) {
  const words = text.replace(/\/\/.*/, '').match(/\w+|&&|\|\||==|!=|[!()]/g) || [];
  let i = 0;
  const one = () => {
    const w = words[i++];
    if (w === '!') return !one();
    if (w === '(') {
      const v = or();
      i++;
      return v;
    }
    return w === 'true' || (w !== 'false' && defined.has(w));
  };
  const equal = () => {
    let v = one();
    while (words[i] === '==' || words[i] === '!=') v = (words[i++] === '==') === (v === one());
    return v;
  };
  const and = () => {
    let v = equal();
    while (words[i] === '&&') {
      i++;
      v = equal() && v;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (words[i] === '||') {
      i++;
      v = and() || v;
    }
    return v;
  };
  return Boolean(or());
}
