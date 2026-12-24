// The projects of a C# repository as the oracle takes them. MSBuild would run what stands in the project files, so
// they are only read here: which files, which other projects, and what is defined.
import fs from 'node:fs';
import path from 'node:path';
import { SDK, assemblyOf, friendsOf, items, projectFiles, symbolsFor } from '../../src/lang/csharp-if.js';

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
/** @returns {{ name: string, assembly: string, friends: string[], files: string[], own: string[], defines: string[], usings: string[], refs: string[] }[]} */
export function projectsOf(root) {
  const all = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
  const files = all.filter((p) => p.endsWith('.cs'));
  const manifests = projectFiles(
    all
      .filter((p) => /\.(csproj|props|targets)$/i.test(p))
      .map((p) => ({
        path: p,
        dir: path.posix.dirname(p).replace(/^\.$/, ''),
        src: fs.readFileSync(path.join(root, p), 'utf8'),
      })),
  );
  const symbols = symbolsFor(manifests);
  const inside = (p, dir) => !dir || p.startsWith(`${dir}/`);
  const projects = manifests.filter((m) => m.path.endsWith('.csproj'));
  const homes = projects.map((p) => p.dir).sort((a, b) => b.length - a.length);
  const taken = new Set(); // folders with two project files belong to the first
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  return projects.map((p) => {
    const mine = manifests.filter((m) => m === p || (!m.path.endsWith('.csproj') && inside(p.path, m.dir)));
    const own = taken.has(p.dir) ? [] : files.filter((f) => homes.find((d) => inside(f, d)) === p.dir);
    taken.add(p.dir);
    const list = new Set(files.filter((f) => inside(f, p.dir) && homes.find((d) => inside(f, d)) === p.dir));
    for (const m of mine)
      for (const { Include, Remove, Exclude } of items(m.src, 'Compile')) {
        const at = (said) =>
          (said || '')
            .split(';')
            .filter(Boolean)
            .map((pattern) => glob(join(pattern.includes('MSBuildThisFile') ? m.dir : p.dir, unix(pattern))));
        const [yes, no] = [at(Include || Remove), at(Exclude)];
        for (const f of files) if (yes.some((x) => x.test(f)) && !no.some((x) => x.test(f))) list[Include ? 'add' : 'delete'](f);
      }
    const usings = new Set(mine.some((m) => /<ImplicitUsings>\s*(enable|true)/i.test(m.src)) ? SDK : []);
    for (const m of mine)
      for (const { Include, Remove, Static } of items(m.src, 'Using'))
        if (Remove) usings.delete(Remove);
        else if (Include) usings.add(Static ? `static ${Include}` : Include);
    const refs = mine.flatMap((m) =>
      items(m.src, 'ProjectReference').map(({ Include = '' }) =>
        join(Include.includes('MSBuildThisFile') ? m.dir : p.dir, unix(Include)),
      ),
    );
    // Some refer to a neighbour as it was released.
    for (const { Include } of mine.flatMap((m) => items(m.src, 'PackageReference')))
      refs.push(...projects.filter((x) => x !== p && x.path.endsWith(`/${Include}.csproj`)).map((x) => x.path));
    return {
      name: p.path,
      files: [...list],
      own: own.filter((f) => list.has(f)),
      defines: [...symbols(p)],
      usings: [...usings],
      assembly: assemblyOf(manifests, p.dir),
      friends: [...friendsOf(manifests, p.dir, own.map(read))],
      refs: [...new Set(refs)].filter((r) => projects.some((x) => x.path === r)),
    };
  });
}
