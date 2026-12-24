// Nothing that git tracks may hold a generated map: a map carries the full source of the
// repository it was made from, and that repository may be private while this one is public.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const MAX = 400_000; // bytes; larger files here have always been generated ones
const MADE = new Set(['src/lang/csharp-library.txt']); // what .NET itself has, written by tools/csharp-library/make.js
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .toString()
  .split('\0')
  .filter(Boolean);
const bad = [];
for (const f of files) {
  if (!fs.existsSync(f)) continue;
  const { size } = fs.statSync(f);
  if (/(^|\/)data\.json$|\.map\.html$/.test(f)) bad.push(`${f}: looks like a generated map`);
  else if (size > MAX && !MADE.has(f)) bad.push(`${f}: ${size} bytes is too large to be written by hand`);
  else if (/\.html?$/.test(f) && /id="cbv-data"[^>]*>[\w+/=]{100}/.test(fs.readFileSync(f, 'utf8')))
    bad.push(`${f}: contains map data`);
}
if (bad.length) {
  console.error(bad.join('\n'));
  process.exit(1);
}
console.log(`${files.length} tracked files hold no map data`);
