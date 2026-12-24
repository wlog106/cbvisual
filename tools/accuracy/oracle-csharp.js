// What each name in the C# files of a folder means, as Roslyn has it. The compiler of the .NET SDK builds
// OracleCsharp.cs, and that reads the projects; MSBuild, which would run what stands in them, takes no part.
//
//   node tools/accuracy/oracle-csharp.js <folder> <out.json>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { projectsOf } from './csharp-projects.js';

const [root, out] = process.argv.slice(2);
const work = path.dirname(out);

/** The newest folder of `dir`, whose names are versions. */
function newest(dir) {
  const byNumber = new Intl.Collator('en', { numeric: true }).compare;
  const last = fs.readdirSync(dir).sort(byNumber).at(-1);
  if (!last) throw new Error(`Nothing in ${dir}`);
  return path.join(dir, last);
}
const sdks = [...execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8' }).matchAll(/^(\S+) \[(.+)\]$/gm)];
if (!sdks.length) throw new Error('C# is compared with Roslyn, which needs the .NET SDK');
const [, version, home] = sdks.at(-1);
const roslyn = path.join(home, version, 'Roslyn', 'bincore');
const library = newest(path.join(newest(path.join(home, '..', 'packs', 'Microsoft.NETCore.App.Ref')), 'ref'));

const program = path.join(work, 'oracle.dll');
const parts = ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll'];
for (const part of parts) fs.copyFileSync(path.join(roslyn, part), path.join(work, part));
fs.copyFileSync(path.join(roslyn, 'csc.runtimeconfig.json'), path.join(work, 'oracle.runtimeconfig.json'));
const refs = [...fs.readdirSync(library).filter((f) => f.endsWith('.dll')).map((f) => path.join(library, f)), ...parts.map((p) => path.join(work, p))]; // prettier-ignore
const flags = ['-nologo', '-nullable', '-langversion:preview', `-out:${program}`, ...refs.map((r) => `-r:${r}`)];
const [csc, source] = [path.join(roslyn, 'csc.dll'), path.join(import.meta.dirname, 'OracleCsharp.cs')];
execFileSync('dotnet', [csc, ...flags, source], { stdio: ['ignore', 'inherit', 'inherit'] });

const projects = path.join(work, 'projects.json');
fs.writeFileSync(projects, JSON.stringify(projectsOf(root)));
execFileSync('dotnet', [program, root, projects, out, library], { stdio: ['ignore', 'inherit', 'inherit'] });
