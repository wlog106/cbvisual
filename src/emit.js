// Write the viewer and the model as one self-contained HTML file, or as a page plus data.json.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const VIEWER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'viewer');
const read = (f) => fs.readFileSync(path.join(VIEWER, f), 'utf8');
const MARK = '<meta name="generator" content="cbvisual">'; // in viewer/index.html
const IMPORT = /^import\s+\{[^}]*\}\s+from\s+'\.\/([\w-]+\.js)';\n/gm;

/**
 * The viewer is a handful of ES modules, but a page opened from disk may not load modules. So they
 * are joined into one script: dependencies first, import lines and `export` keywords dropped.
 * This works because no two modules use the same top-level name, which `bundle` checks.
 */
export function bundle(entry = 'main.js') {
  const done = new Set();
  const names = new Map();
  let out = '';
  const add = (file) => {
    if (done.has(file)) return;
    done.add(file);
    const src = read(file);
    for (const m of src.matchAll(IMPORT)) add(m[1]);
    const body = src.replace(IMPORT, '').replace(/^export (?=(async )?(const|let|class|function)\b)/gm, '');
    if (/^(import|export)\b/m.test(body))
      throw new Error(`viewer/${file}: only \`import { a } from './b.js'\` and \`export <declaration>\` can be bundled`);
    for (const [, name] of body.matchAll(/^(?:async )?(?:const|let|class|function) (\w+)/gm)) {
      if (names.has(name)) throw new Error(`"${name}" is declared in both viewer/${names.get(name)} and viewer/${file}`);
      names.set(name, file);
    }
    out += `// ---- viewer/${file}\n${body}\n`;
  };
  add(entry);
  return out;
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

/** `live` makes the page listen for changes from src/serve.js. */
export function page(model, { inline = true, live = false } = {}) {
  const css = read('style.css').replace(
    /url\((fonts\/[^)]+)\)/g,
    (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(VIEWER, f)).toString('base64')})`,
  );
  const packed = inline && zlib.gzipSync(JSON.stringify(model), { level: 9 }).toString('base64');
  const parts = {
    TITLE: escapeHtml(`${model.name} map`),
    CSS: css,
    JS: bundle().replace(/<\/script/gi, '<\\/script'),
    DATA: inline
      ? `<script id="cbv-data" type="text/plain">${packed}</script>`
      : live
        ? '<script id="cbv-live" type="text/plain"></script>'
        : '',
  };
  return read('index.html').replace(/\/\*(CSS|JS)\*\/|\{\{(TITLE|DATA)\}\}/g, (_, a, b) => parts[a || b]);
}

/** A file somebody else wrote is not ours to replace. */
function guardFile(file, force) {
  if (force || !fs.existsSync(file)) return;
  if (fs.statSync(file).isDirectory()) throw new Error(`${file} is a folder`);
  const head = fs.readFileSync(file, 'utf8').slice(0, 2000);
  if (head.includes(MARK) || /^\{"v":\d+,"name":/.test(head)) return;
  throw new Error(`${file} exists and is not a map. Use --force to replace it.`);
}

export function writeSingle(model, out, { force = false } = {}) {
  guardFile(out, force);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, page(model));
  return fs.statSync(out).size;
}

export function writeSite(model, dir, { force = false } = {}) {
  const files = { 'index.html': page(model, { inline: false }), 'data.json': JSON.stringify(model) };
  for (const name of Object.keys(files)) guardFile(path.join(dir, name), force);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
}
