// Writes src/lang/csharp-library.txt, from the package with the reference assemblies of .NET. Needed again only for a new
// version of .NET: then put its number and its hash here. The .NET SDK that is installed may be an older one.
//
//   node tools/csharp-library/make.js
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compiled } from '../dotnet.js';

const VERSION = '11.0.1';
const SHA256 = 'bfac48f29c233676ff6e96e74f79f7e63cff0ba39bae052ba5ce4fc5a70ca497';
const NAME = 'microsoft.netcore.app.ref';

const here = import.meta.dirname;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-library-'));
try {
  const file = path.join(work, 'library.nupkg');
  const url = `https://api.nuget.org/v3-flatcontainer/${NAME}/${VERSION}/${NAME}.${VERSION}.nupkg`;
  execFileSync('curl', ['-sSfL', '-o', file, url], { stdio: 'inherit' });
  const is = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (is !== SHA256) throw new Error(`${url} has the hash ${is}`);
  const { dll } = compiled(path.join(here, 'Library.cs'), work);
  const out = path.join(here, '../../src/lang/csharp-library.txt');
  execFileSync('dotnet', [dll, file, out], { stdio: 'inherit' });
  console.log(`${out}: ${fs.statSync(out).size} bytes`);
} finally {
  fs.rmSync(work, { recursive: true });
}
