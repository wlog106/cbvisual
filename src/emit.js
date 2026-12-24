// Write the viewer and the model as one self-contained HTML file, or as a page plus data.json.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const VIEWER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'viewer');
const read = (f) => fs.readFileSync(path.join(VIEWER, f), 'utf8').replace(/\r\n/g, '\n'); // as a browser reads it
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

/**
 * What the page may do: run its own script and nothing else. The text of a repository is shown on it,
 * and must not be able to run or to send anything, should it ever get into the page as markup.
 */
function policy(html, connect) {
  const hashes = (tag) =>
    [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map(
      ([, text]) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`,
    );
  return [
    "default-src 'none'",
    `script-src ${hashes('script').join(' ')}`,
    `style-src ${hashes('style').join(' ')}`,
    'font-src data:',
    `connect-src ${connect ? "'self'" : "'none'"}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/** `live` makes the page listen for changes from src/serve.js. */
export function page(model, { inline = true, live = false } = {}) {
  const css = read('style.css').replace(
    /url\((fonts\/[^)]+)\)/g,
    (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(VIEWER, f)).toString('base64')})`,
  );
  const packed = inline && zlib.gzipSync(textOf(model), { level: 9 }).toString('base64');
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
  const [head, ...rest] = read('index.html').split('{{POLICY}}');
  const fill = (s) => s.replace(/\/\*(CSS|JS)\*\/|\{\{(TITLE|DATA)\}\}/g, (_, a, b) => parts[a || b]);
  const body = fill(rest.join(''));
  return fill(head) + policy(body, !inline) + body;
}

/** A file somebody else wrote is not ours to replace. */
function guardFile(file, force) {
  if (force || !fs.existsSync(file)) return;
  if (fs.statSync(file).isDirectory()) throw new Error(`${file} is a folder`);
  const head = fs.readFileSync(file, 'utf8').slice(0, 2000);
  if (head.includes(MARK) || /^\{"v":\d+,"name":/.test(head)) return;
  throw new Error(`${file} exists and is not a map. Use --force to replace it.`);
}

const LARGE = 50e6;

/** What to say about an output that a browser will have a hard time with, or ''. */
export function sizeWarning(bytes) {
  if (bytes <= LARGE) return '';
  const size = `${Math.round(bytes / 1e6)} MB is a lot for a browser to open.`;
  return `${size} --include, --exclude or a file .cbvisualignore can leave out what does not matter.`;
}

/** The model as text. There is a longest string, and a repository can be longer. */
function textOf(model) {
  try {
    return JSON.stringify(model);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    throw new Error('Too much for one map. Choose a part of it with --include or --exclude.', { cause: e });
  }
}

export function writeSingle(model, out, { force = false } = {}) {
  guardFile(out, force);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, page(model));
  return fs.statSync(out).size;
}

export function writeSite(model, dir, { force = false } = {}) {
  const files = { 'index.html': page(model, { inline: false }), 'data.json': textOf(model) };
  for (const name of Object.keys(files)) guardFile(path.join(dir, name), force);
  fs.mkdirSync(dir, { recursive: true });
  let size = 0;
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text);
    size += Buffer.byteLength(text);
  }
  return size;
}
