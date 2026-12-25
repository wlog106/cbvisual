// Builds a small C# program that uses Roslyn with nothing but the .NET SDK: no project file, no packages.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const { version: pinned } = JSON.parse(fs.readFileSync(new URL('./accuracy/global.json', import.meta.url), 'utf8')).sdk;

/** The newest folder of `dir`, whose names are versions, that starts with `start`. */
function newest(dir, start = '') {
  const byNumber = new Intl.Collator('en', { numeric: true }).compare;
  const last = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(start))
    .sort(byNumber)
    .at(-1);
  if (!last) throw new Error(`Nothing in ${dir}`);
  return path.join(dir, last);
}

/** Compiles one source file into the folder `work`. @returns the program, and the folder with what .NET itself has */
export function compiled(source, work) {
  // Not from this folder: global.json would make dotnet refuse where another version is all there is.
  const listed = execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8', cwd: work });
  const sdks = [...listed.matchAll(/^(\S+) \[(.+)\]$/gm)];
  if (!sdks.length) throw new Error('This needs the .NET SDK, for Roslyn');
  const right = sdks.find(([, version]) => version === pinned);
  if (!right && process.env.CI) throw new Error(`This is measured with .NET ${pinned} (global.json), which is not here`);
  const [, version, home] = right || sdks.at(-1);
  if (!right) console.error(`Without .NET ${pinned}; ${version} may say other things.`);
  const roslyn = path.join(home, version, 'Roslyn', 'bincore');
  const library = newest(
    path.join(newest(path.join(home, '..', 'packs', 'Microsoft.NETCore.App.Ref'), `${version.split('.')[0]}.`), 'ref'),
  );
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
