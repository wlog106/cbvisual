// What each name in the C# files of a folder means, as Roslyn has it. The compiler of the .NET SDK builds
// OracleCsharp.cs, and that reads the projects; MSBuild, which would run what stands in them, takes no part.
//
//   node tools/accuracy/oracle-csharp.js <folder> <out.json>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { compiled } from '../dotnet.js';
import { projectsOf } from './csharp-projects.js';

const [root, out] = process.argv.slice(2);
const work = path.dirname(out);

const { library, dll } = compiled(path.join(import.meta.dirname, 'OracleCsharp.cs'), work);
const projects = path.join(work, 'projects.json');
fs.writeFileSync(projects, JSON.stringify(projectsOf(root)));
execFileSync('dotnet', [dll, root, projects, out, library], { stdio: ['ignore', 'inherit', 'inherit'] });
