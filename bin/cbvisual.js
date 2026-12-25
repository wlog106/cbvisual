#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { baseOf, isInTheWay } from '../src/git.js';
import { build, serve } from '../src/serve.js';
import { sizeWarning, writeSingle, writeSite } from '../src/emit.js';
import { UNTRACKED } from '../src/scan.js';
import { linesWithKeys } from '../src/secrets.js';

const HELP = `cbvisual <folder> [options]

  -o, --out <file>   output file (default: <name>.map.html in the current folder)
      --site <dir>   write index.html and data.json into a folder instead
      --serve        show the map in the browser and redraw it when the code changes
      --port <n>     port for --serve (default: 4170)
      --since <rev>  mark what changed since a git revision, e.g. main or HEAD~5
      --name <name>  title of the map (default: the folder's name)
      --include <p>  only these files, e.g. src/ or '*.go'; may be given more than once
      --exclude <p>  not these files; a file .cbvisualignore can list them too
      --untracked    also files that git does not track yet (--serve always shows them)
      --force        replace files that are not maps
  -v, --verbose      list the files that were left out, and lines that seem to hold a key
      --version      show the version
  -h, --help         show this text
`;
const fail = (message, code) => {
  console.error(message);
  process.exit(code);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      site: { type: 'string' },
      serve: { type: 'boolean' },
      port: { type: 'string' },
      since: { type: 'string' },
      name: { type: 'string' },
      include: { type: 'string', multiple: true },
      exclude: { type: 'string', multiple: true },
      untracked: { type: 'boolean' },
      force: { type: 'boolean' },
      verbose: { type: 'boolean', short: 'v' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (e) {
  fail(`${e.message}\n\n${HELP}`, 2);
}
const { values: o, positionals } = args;
if (o.help) {
  console.log(HELP);
  process.exit(0);
}
if (o.version) {
  console.log(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../package.json'), 'utf8')).version);
  process.exit(0);
}
if (positionals.length > 1) fail(`One folder at a time: ${positionals.join(' ')}`, 2);
if (!positionals.length) fail(HELP, 2);
const dir = path.resolve(positionals[0]);
if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`Not a folder: ${positionals[0]}`, 2);
// An option that would do nothing is a mistake that is better named than ignored.
for (const name of ['out', 'site', 'since', 'name']) if (o[name] === '') fail(`--${name} needs a value`, 2);
for (const name of ['include', 'exclude']) if (o[name]?.some((p) => !p.trim())) fail(`--${name} needs a value`, 2);
if (o.port !== undefined && !o.serve) fail('--port goes with --serve', 2);
const outputs = ['out', 'site', 'serve'].filter((name) => o[name]);
if (outputs.length > 1) fail(`Choose one of --${outputs.join(' and --')}`, 2);
if (o.since !== undefined && !baseOf(dir, o.since)) fail(`Not a git revision in ${positionals[0]}: ${o.since}`, 2);

const { name, since, include, exclude, untracked } = o;
const options = { name, since, include, exclude, untracked };
const summary = (model) => {
  const refs = model.files.reduce((t, f) => t + f.r.length / 4, 0);
  return `${model.files.length} files, ${model.syms.n.length} symbols, ${refs} references`;
};

if (o.serve) {
  const port = Number(o.port ?? 4170);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`Not a port: ${o.port}`, 2);
  try {
    const { url, model } = await serve(dir, { ...options, port, log: console.log });
    console.log(summary(model));
    console.log(`Open ${url} (Ctrl C stops)`);
  } catch (e) {
    fail(e.code === 'EADDRINUSE' ? `Port ${port} is taken. Choose another with --port.` : e.message, 1);
  }
} else {
  const started = Date.now();
  const { result, model } = await build(dir, options).catch((e) => fail(e.message, 1));
  const { skipped } = result;
  const fresh = skipped.filter(([, why]) => why === UNTRACKED).length;
  const hint = fresh
    ? ` ${fresh} new ${fresh === 1 ? 'file is' : 'files are'} not tracked by git: --untracked takes them too.`
    : '';
  if (!model.files.length) fail(`No readable source files found.${hint}`, 1);
  console.log(`${summary(model)} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  if (hint) console.log(hint.trim());
  if (skipped.length) console.log(`${skipped.length} files left out${o.verbose ? ':' : ' (-v lists them)'}`);
  if (o.verbose) for (const [file, why] of skipped) console.log(`  ${file}: ${why}`);
  const keys = result.table.files.map((f) => [f.path, linesWithKeys(f.src || '')]).filter(([, lines]) => lines.length);
  if (keys.length) {
    const some = keys.length === 1 ? '1 file seems' : `${keys.length} files seem`;
    console.log(`${some} to hold a key, and with it the map${o.verbose ? ':' : ' (-v says where)'}`);
  }
  if (o.verbose) for (const [file, lines] of keys) for (const line of lines) console.log(`  ${file}:${line}`);
  try {
    let size;
    let written;
    if (o.site) {
      written = path.join(o.site, 'data.json');
      size = writeSite(model, o.site, o);
      console.log(`Wrote ${path.join(o.site, 'index.html')}`);
    } else {
      const out = o.out || `${model.name.replace(/[\\/:*?"<>|]/g, '-')}.map.html`;
      written = out;
      size = writeSingle(model, out, o);
      console.log(`Wrote ${out} (${(size / 1e6).toFixed(1)} MB)`);
    }
    if (sizeWarning(size)) console.log(sizeWarning(size));
    if (isInTheWay(written))
      console.log('It holds all of the source, and git would take it in here: add it to .gitignore, or write it elsewhere.');
  } catch (e) {
    fail(e.message, 1);
  }
}
