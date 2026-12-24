// The projects of a C# repository as the oracle takes them. MSBuild would run what stands in the project files, so
// they are only read here: which files, which other projects, and what is defined.
import fs from 'node:fs';
import path from 'node:path';
import { symbolsFor } from '../../src/lang/csharp-if.js';

const SDK = 'System System.Collections.Generic System.IO System.Linq System.Net.Http System.Threading System.Threading.Tasks';
const join = (...parts) => path.posix.normalize(path.posix.join(...parts)).replace(/^\.\/?/, '');
const unix = (p) => p.replaceAll('\\', '/').replace(/\$\(MSBuildThisFileDirectory\)/g, './');

/** *, ** and ? as in a project file. */
const glob = (pattern) =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\/|\*\*|\*|\?/g, (x) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' })[x] || '[^/]')}$`,
    'i',
  );
/** [{ Include: 'a' }] of every <Tag Include="a" ...>. */
const items = (src, tag) =>
  [...src.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'g'))].map((m) =>
    Object.fromEntries([...m[1].matchAll(/([\w.]+)\s*=\s*"([^"]*)"/g)].map((a) => [a[1], a[2]])),
  );

/** @returns {{ name: string, files: string[], own: string[], defines: string[], usings: string[], refs: string[] }[]} */
export function projectsOf(root) {
  const all = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
  const files = all.filter((p) => p.endsWith('.cs'));
  const manifests = all
    .filter((p) => /(\.csproj|Directory\.Build\.(props|targets))$/i.test(p))
    .map((p) => {
      const dir = path.posix.dirname(p).replace(/^\.$/, '');
      return { path: p, dir, src: fs.readFileSync(path.join(root, p), 'utf8').replace(/<!--[\s\S]*?-->/g, '') };
    });
  const symbols = symbolsFor(manifests);
  const inside = (p, dir) => !dir || p.startsWith(`${dir}/`);
  const projects = manifests.filter((m) => m.path.endsWith('.csproj'));
  const homes = projects.map((p) => p.dir).sort((a, b) => b.length - a.length);
  const taken = new Set(); // folders with two project files belong to the first
  return projects.map((p) => {
    const mine = manifests.filter((m) => m === p || (!m.path.endsWith('.csproj') && inside(p.path, m.dir)));
    const own = taken.has(p.dir) ? [] : files.filter((f) => homes.find((d) => inside(f, d)) === p.dir);
    taken.add(p.dir);
    const list = new Set(files.filter((f) => inside(f, p.dir) && homes.find((d) => inside(f, d)) === p.dir));
    for (const m of mine)
      for (const { Include, Remove } of items(m.src, 'Compile'))
        for (const pattern of (Include || Remove || '').split(';')) {
          const test = glob(join(pattern.includes('MSBuildThisFile') ? m.dir : p.dir, unix(pattern)));
          for (const f of files) if (test.test(f)) list[Include ? 'add' : 'delete'](f);
        }
    const usings = new Set(mine.some((m) => /<ImplicitUsings>\s*(enable|true)/i.test(m.src)) ? SDK.split(' ') : []);
    for (const m of mine)
      for (const { Include, Remove, Static } of items(m.src, 'Using'))
        if (Remove) usings.delete(Remove);
        else if (Include) usings.add(Static ? `static ${Include}` : Include);
    const refs = mine.flatMap((m) => items(m.src, 'ProjectReference').map((r) => join(p.dir, unix(r.Include || ''))));
    // Some refer to a neighbour as it was released.
    for (const { Include } of mine.flatMap((m) => items(m.src, 'PackageReference')))
      refs.push(...projects.filter((x) => x !== p && x.path.endsWith(`/${Include}.csproj`)).map((x) => x.path));
    return {
      name: p.path,
      files: [...list],
      own: own.filter((f) => list.has(f)),
      defines: [...symbols(p)],
      usings: [...usings],
      refs: [...new Set(refs)].filter((r) => projects.some((x) => x.path === r)),
    };
  });
}
