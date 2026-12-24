// Builds a small C# program that uses Roslyn with nothing but the .NET SDK: no project file, no packages.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The newest folder of `dir`, whose names are versions. */
function newest(dir) {
  const byNumber = new Intl.Collator('en', { numeric: true }).compare;
  const last = fs.readdirSync(dir).sort(byNumber).at(-1);
  if (!last) throw new Error(`Nothing in ${dir}`);
  return path.join(dir, last);
}

/** Compiles one source file into the folder `work`. @returns the program, and the folder with what .NET itself has */
export function compiled(source, work) {
  const sdks = [...execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8' }).matchAll(/^(\S+) \[(.+)\]$/gm)];
  if (!sdks.length) throw new Error('This needs the .NET SDK, for Roslyn');
  const [, version, home] = sdks.at(-1);
  const roslyn = path.join(home, version, 'Roslyn', 'bincore');
  const library = newest(path.join(newest(path.join(home, '..', 'packs', 'Microsoft.NETCore.App.Ref')), 'ref'));
  const name = path.basename(source, '.cs');
  const dll = path.join(work, `${name}.dll`);
  const parts = ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll'];
  for (const part of parts) fs.copyFileSync(path.join(roslyn, part), path.join(work, part));
  fs.copyFileSync(path.join(roslyn, 'csc.runtimeconfig.json'), path.join(work, `${name}.runtimeconfig.json`));
  const refs = [...fs.readdirSync(library).filter((f) => f.endsWith('.dll')).map((f) => path.join(library, f)), ...parts.map((p) => path.join(work, p))]; // prettier-ignore
  const flags = ['-nologo', '-nullable', '-langversion:preview', `-out:${dll}`, ...refs.map((r) => `-r:${r}`)];
  execFileSync('dotnet', [path.join(roslyn, 'csc.dll'), ...flags, source], { stdio: ['ignore', 'inherit', 'inherit'] });
  return { library, dll };
}
