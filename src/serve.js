// Serve the map on this machine and redraw it whenever the code changes.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { analyse } from './analyse.js';
import { changesSince, headOf } from './git.js';
import { historyOf } from './history.js';
import { buildModel } from './model.js';
import { page } from './emit.js';
import { listFiles } from './scan.js';

const PAUSE = 700; // ms between two looks at the files, at least
/**
 * How long to wait before the next look: looking should take no more than a fifth of the time. One look that took long
 * because the machine was busy says nothing, so the quicker one of the last two counts; nor does drawing the map anew.
 */
export const pauseAfter = (took, before) => Math.max(PAUSE, Math.min(took, before) * 4);

/** Changes when any file does. Asking the file system beats watching it: no limits, no missed events. */
function fingerprint(root) {
  let out = headOf(root);
  for (const f of listFiles(root, { untracked: true })) {
    try {
      const s = fs.statSync(path.join(root, f));
      out += `\n${f} ${s.size} ${s.mtimeMs}`;
    } catch {
      out += `\n${f} gone`;
    }
  }
  return out;
}

/** The model as it is sent, and a version that changes only when it does, also from one run to the next. */
function pack(model) {
  const text = JSON.stringify(model);
  return [zlib.gzipSync(text), `"${createHash('sha256').update(text).digest('hex').slice(0, 16)}"`];
}
const news = (version) => `event: version\ndata: ${version}\n\n`;

/** options: name and since, and what scan() takes. */
export async function build(root, { name, since, ...options }) {
  const result = await analyse(root, options);
  const changes = since ? changesSince(result.root, since, listFiles(result.root, options)) : null;
  return { result, model: buildModel(result, { name, changes, history: historyOf(result.root) }) };
}

/**
 * @param {{ port: number, name?: string, since?: string, log: (line: string) => void }} options
 * @returns {Promise<{ url: string, close: () => void }>}
 */
export async function serve(root, { port, log, ...rest }) {
  const options = { ...rest, untracked: true }; // stays on this machine, and new files are what one works on
  let seen = fingerprint(root);
  let { model } = await build(root, options);
  let [data, version] = pack(model);
  const listeners = new Set();
  let hosts = new Set();

  const server = http.createServer((req, res) => {
    // The map holds the whole source. Only answer to our own name, or any web page could read it
    // through a domain that it points at this address.
    if (!hosts.has(req.headers.host)) return void res.writeHead(403).end();
    const [pathname] = req.url.split('?'); // not new URL(): that throws on what any page may ask for
    if (req.method !== 'GET') return void res.writeHead(405).end();
    const head = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "frame-ancestors 'none'", // the rest stands in the page
    };
    if (pathname === '/') {
      res.writeHead(200, { ...head, 'Content-Type': 'text/html; charset=utf-8' }).end(page(model, { inline: false, live: true }));
    } else if (pathname === '/data.json') {
      const type = { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', ETag: version };
      res.writeHead(200, { ...head, ...type }).end(data);
    } else if (pathname === '/events') {
      res.writeHead(200, { ...head, 'Content-Type': 'text/event-stream' }).write(`retry: 1000\n${news(version)}`);
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
    } else res.writeHead(404).end();
  });
  await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  const at = server.address().port;
  hosts = new Set([`localhost:${at}`, `127.0.0.1:${at}`]);
  if (at === 80) for (const name of ['localhost', '127.0.0.1']) hosts.add(name); // browsers leave it out

  let timer;
  let trouble = '';
  let before = 0;
  const look = async () => {
    const t = Date.now();
    let took = 0;
    try {
      const now = fingerprint(root);
      took = Date.now() - t;
      if (now !== seen) {
        ({ model } = await build(root, options));
        [data, version] = pack(model);
        seen = now;
        trouble = '';
        log(`Redrawn: ${model.files.length} files, ${model.syms.n.length} symbols (${((Date.now() - t) / 1000).toFixed(1)} s)`);
        for (const res of listeners) res.write(news(version));
      }
    } catch (e) {
      // Half-saved files; the next look will do.
      if (e.message !== trouble) log(`Could not redraw: ${e.message}`);
      trouble = e.message;
    }
    timer = setTimeout(look, pauseAfter(took, before));
    before = took;
  };
  timer = setTimeout(look, PAUSE);
  return {
    url: `http://localhost:${at}/`,
    model,
    close() {
      clearTimeout(timer);
      for (const res of listeners) res.end();
      server.close();
    },
  };
}
