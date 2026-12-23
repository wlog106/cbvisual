#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { analyse } from '../src/analyse.js';
import { buildModel } from '../src/model.js';
import { writeSingle, writeSite } from '../src/emit.js';

const HELP = `cbvisual <folder> [options]

  -o, --out <file>   output file (default: <name>.map.html in the current folder)
      --site <dir>   write index.html + data.json into a folder instead
      --name <name>  title shown on the map (default: folder name)
  -v, --verbose      list the files that were left out
`;
let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      site: { type: 'string' },
      name: { type: 'string' },
      verbose: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (e) {
  console.error(`${e.message}\n\n${HELP}`);
  process.exit(2);
}
const {
  values: o,
  positionals: [dir],
} = args;
if (o.help || !dir) {
  (o.help ? console.log : console.error)(HELP);
  process.exit(o.help ? 0 : 2);
}
if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.error(`Not a folder: ${dir}`);
  process.exit(2);
}

const t0 = Date.now();
const result = await analyse(dir);
if (!result.table.files.length) {
  console.error('No readable source files found.');
  process.exit(1);
}
const model = buildModel(result, { name: o.name });
const refs = model.files.reduce((a, f) => a + f.r.length / 4, 0);
console.log(
  `${model.files.length} files, ${model.syms.n.length} symbols, ${refs} references (${((Date.now() - t0) / 1000).toFixed(1)} s)`,
);
if (result.skipped.length) console.log(`${result.skipped.length} files left out${o.verbose ? ':' : ' (-v lists them)'}`);
if (o.verbose) for (const [p, why] of result.skipped) console.log(`  ${p}: ${why}`);
if (o.site) {
  writeSite(model, o.site);
  console.log(`Wrote ${path.join(o.site, 'index.html')}`);
} else {
  const out = o.out || `${model.name}.map.html`;
  const size = writeSingle(model, out);
  console.log(`Wrote ${out} (${(size / 1e6).toFixed(1)} MB)`);
}
