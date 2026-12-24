// Writes src/lang/csharp-library.txt, from the .NET SDK that is installed. Needed again only for a new version of .NET.
//
//   node tools/csharp-library/make.js
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compiled } from '../dotnet.js';

const here = import.meta.dirname;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-library-'));
try {
  const { library, dll } = compiled(path.join(here, 'Library.cs'), work);
  const out = path.join(here, '../../src/lang/csharp-library.txt');
  execFileSync('dotnet', [dll, library, out], { stdio: 'inherit' });
  console.log(`${out}: ${fs.statSync(out).size} bytes`);
} finally {
  fs.rmSync(work, { recursive: true });
}
