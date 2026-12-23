// Serve the map on this machine and redraw it whenever the code changes.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { analyse } from './analyse.js';
import { changesSince, headOf, listTracked } from './git.js';
import { buildModel } from './model.js';
import { page } from './emit.js';
import { listFiles } from './scan.js';

const PAUSE = 700; // ms between two looks at the files, at least

/** Changes when any file does. Asking the file system beats watching it: no limits, no missed events. */
function fingerprint(root) {
  let out = headOf(root);
  for (const f of listTracked(root) || listFiles(root)) {
    try {
      const s = fs.statSync(path.join(root, f));
      out += `\n${f} ${s.size} ${s.mtimeMs}`;
    } catch {
      out += `\n${f} gone`;
    }
  }
  return out;
}

export async function build(root, { name, since }) {
  const result = await analyse(root);
  return { result, model: buildModel(result, { name, changes: since ? changesSince(result.root, since) : null }) };
}

/**
 * @param {{ port: number, name?: string, since?: string, log: (line: string) => void }} options
 * @returns {Promise<{ url: string, close: () => void }>}
 */
export async function serve(root, { port, log, ...options }) {
  let seen = fingerprint(root);
  let { model } = await build(root, options);
  let data = zlib.gzipSync(JSON.stringify(model));
  const listeners = new Set();
  let hosts = new Set();

  const server = http.createServer((req, res) => {
    // The map holds the whole source. Only answer to our own name, or any web page could read it
    // through a domain that it points at this address.
    if (!hosts.has(req.headers.host)) return void res.writeHead(403).end();
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return void res.writeHead(405).end();
    const head = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (pathname === '/') {
      res.writeHead(200, { ...head, 'Content-Type': 'text/html; charset=utf-8' }).end(page(model, { inline: false, live: true }));
    } else if (pathname === '/data.json') {
      res.writeHead(200, { ...head, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }).end(data);
    } else if (pathname === '/events') {
      res.writeHead(200, { ...head, 'Content-Type': 'text/event-stream' }).write('retry: 1000\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
    } else res.writeHead(404).end();
  });
  await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  const at = server.address().port;
  hosts = new Set([`localhost:${at}`, `127.0.0.1:${at}`]);

  let timer;
  const look = async () => {
    const t = Date.now();
    try {
      const now = fingerprint(root);
      if (now !== seen) {
        seen = now;
        ({ model } = await build(root, options));
        data = zlib.gzipSync(JSON.stringify(model));
        log(`Redrawn: ${model.files.length} files, ${model.syms.n.length} symbols (${((Date.now() - t) / 1000).toFixed(1)} s)`);
        for (const res of listeners) res.write('event: change\ndata: 1\n\n');
      }
    } catch (e) {
      log(`Could not redraw: ${e.message}`); // half-saved files; the next look will do
    }
    timer = setTimeout(look, Math.max(PAUSE, (Date.now() - t) * 4));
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
