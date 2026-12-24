// `#if` in C#: which of the branches counts. A project is often built for several versions of .NET; the map
// shows the newest. What is left out is blanked, so that everything else stays where it was.
import path from 'node:path';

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

/** <Using Include="Shop.Models" />: namespaces that a project looks in without being told in each file. */
export function usingsIn(manifests, project) {
  const mine = manifests.filter((f) => PROJECT.test(f.path) && isIn(project, f.dir));
  const all = mine.flatMap((f) => [...f.src.matchAll(/<Using\s+Include\s*=\s*"([\w.]+)"([^>]*)>/g)]);
  const isStatic = (m) => /\bStatic\s*=\s*"true"/i.test(m[2]);
  return { usings: all.filter((m) => !isStatic(m)).map((m) => m[1]), statics: all.filter(isStatic).map((m) => m[1]) };
}

const folder = (dir, target) => path.posix.join('.', dir, target.replaceAll('\\', '/'), '..').replace(/^\.$/, '');

/** (folder of a project) -> the folders of all projects that it refers to, and those that they refer to. */
export function reachOf(manifests) {
  const mine = manifests.filter((f) => PROJECT.test(f.path));
  const projects = mine.filter((f) => /proj$/i.test(f.path));
  const refs = (dir) =>
    mine
      .filter((f) => isIn(dir, f.dir) && (f.dir === dir || !/proj$/i.test(f.path)))
      .flatMap((f) => [
        ...[...f.src.matchAll(/<ProjectReference\s+Include\s*=\s*"([^"]+)"/g)].map((m) => folder(dir, m[1])),
        // Some refer to a neighbour as it was released.
        ...[...f.src.matchAll(/<PackageReference\s+Include\s*=\s*"([^"]+)"/g)].flatMap((m) =>
          projects.filter((p) => p.dir !== dir && p.path.endsWith(`/${m[1]}.csproj`)).map((p) => p.dir),
        ),
      ]);
  const memo = new Map();
  return (dir) => {
    if (!memo.has(dir)) {
      const all = new Set([dir]);
      for (const at of all) for (const to of refs(at)) all.add(to); // a set goes on with what is added on the way
      memo.set(dir, all);
    }
    return memo.get(dir);
  };
}

/** From the project files of a repository: file -> the symbols that are defined for it. */
export function symbolsFor(manifests) {
  const read = manifests
    .filter((f) => PROJECT.test(f.path))
    .sort((a, b) => a.dir.length - b.dir.length || (a.path < b.path ? -1 : 1));
  const memo = new Map();
  return (f) => {
    const mine = read.filter((m) => isIn(f.dir, m.dir));
    const key = mine.map((m) => m.path).join('\n');
    if (!memo.has(key)) memo.set(key, definedIn(mine.map((m) => m.src.replace(/<!--[\s\S]*?-->/g, ''))));
    return memo.get(key);
  };
}
function definedIn(sources) {
  const targets = sources.flatMap((s) =>
    [...s.matchAll(/<TargetFrameworks?\b[^>]*>([^<]*)</g)].flatMap((m) => m[1].split(';').map((t) => t.trim())),
  );
  const target = targets.filter((t) => /^net/.test(t)).sort((a, b) => rank(b) - rank(a))[0] || 'net8.0';
  const out = new Set(builtIn(target));
  for (const s of sources)
    for (const group of s.matchAll(/<PropertyGroup\b([^>]*)>([\s\S]*?)<\/PropertyGroup>/g))
      for (const m of group[2].matchAll(/<DefineConstants\b([^>]*)>([^<]*)</g))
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

const LINE = /^[ \t]*#[ \t]*(if|elif|else|endif|define|undef)\b[ \t]*(.*)$/gm;
const blank = (s) => s.replace(/[^\n]/g, ' ');

/** Blank the branches that do not count, and the lines that divide them. */
export function choose(src, defined) {
  if (!/^[ \t]*#[ \t]*if\b/m.test(src)) return src;
  const known = new Set(defined);
  const open = []; // for each #if around: was a branch taken, is this one live, is what is around it live
  let out = '';
  let at = 0;
  const isLive = () => open.every((o) => o.live);
  for (const m of src.matchAll(LINE)) {
    const text = src.slice(at, m.index);
    out += isLive() ? text : blank(text);
    out += blank(m[0]);
    at = m.index + m[0].length;
    const [, word, rest] = m;
    const top = open.at(-1);
    if (word === 'if') {
      const live = truth(rest, known);
      open.push({ live, taken: live });
    } else if (word === 'define' && isLive()) known.add(rest.trim());
    else if (word === 'undef' && isLive()) known.delete(rest.trim());
    else if (!top) continue;
    else if (word === 'elif') {
      top.live = !top.taken && truth(rest, known);
      top.taken ||= top.live;
    } else if (word === 'else') {
      top.live = !top.taken;
      top.taken = true;
    } else if (word === 'endif') open.pop();
  }
  const text = src.slice(at);
  return out + (isLive() ? text : blank(text));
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
