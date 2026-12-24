// What pyright says about every name in Python files: "go to definition", asked for each of them.
//   node oracle-py.js <folder> <files.json> <truth.json> [python]
// The format of the truth file is described in compare.js.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const [rootArg, listFile, outFile, python = 'python3'] = process.argv.slice(2);
const here = import.meta.dirname;
const root = path.resolve(rootArg);
const files = JSON.parse(fs.readFileSync(listFile, 'utf8'))
  .filter((f) => f.lang === 'python')
  .map((f) => f.path);
// Names and definitions come from Python's own tokenizer and parser.
const names = JSON.parse(
  execFileSync(python, ['-I', path.join(here, 'names.py'), root], { input: files.join('\n'), maxBuffer: 1 << 30 }),
);

/** One pyright language server. */
async function start() {
  const srv = spawn(
    'node',
    ['--max-old-space-size=3000', path.join(here, 'node_modules/pyright/langserver.index.js'), '--stdio'],
    { stdio: ['pipe', 'pipe', 'ignore'] },
  );
  let buf = Buffer.alloc(0),
    id = 0;
  const wait = new Map();
  const send = (m) => {
    const b = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...m }));
    srv.stdin.write(`Content-Length: ${b.length}\r\n\r\n`);
    srv.stdin.write(b);
  };
  srv.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const h = buf.indexOf('\r\n\r\n');
      if (h < 0) return;
      const n = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, h).toString())[1]);
      if (buf.length < h + 4 + n) return;
      const m = JSON.parse(buf.subarray(h + 4, h + 4 + n).toString());
      buf = buf.subarray(h + 4 + n);
      if (m.method === 'workspace/configuration')
        send({ id: m.id, result: m.params.items.map((i) => i.section?.split('.').reduce((o, k) => o?.[k], settings) ?? null) });
      else if (m.method && m.id !== undefined) send({ id: m.id, result: null });
      else if (m.id !== undefined && wait.has(m.id)) {
        wait.get(m.id)(m.error ? null : m.result);
        wait.delete(m.id);
      }
    }
  });
  const ask = (method, params) =>
    new Promise((r) => {
      wait.set(++id, r);
      send({ id, method, params });
    });
  const rootUri = pathToFileURL(root).href;
  await ask('initialize', {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: 'p' }],
    capabilities: {
      workspace: { configuration: true, workspaceFolders: true },
      textDocument: { definition: { linkSupport: true } },
    },
  });
  send({ method: 'initialized', params: {} });
  return { ask, send, srv };
}
const settings = {
  python: {
    pythonPath: python,
    analysis: {
      diagnosticMode: 'openFilesOnly',
      typeCheckingMode: 'off',
      useLibraryCodeForTypes: true,
      autoSearchPaths: true,
      extraPaths: [root, path.join(root, 'src')],
    },
  },
};

const uses = [],
  seen = [];
const todo = files.filter((f) => names[f]).sort((a, b) => names[b].names.length - names[a].names.length);
async function work() {
  const { ask, send, srv } = await start();
  for (let f; (f = todo.shift());) await one(f, ask, send);
  srv.kill();
}
async function one(f, ask, send) {
  const info = names[f];
  seen.push(f);
  const uri = pathToFileURL(path.join(root, f)).href;
  const text = fs.readFileSync(path.join(root, f), 'utf8');
  send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'python', version: 1, text } } });
  const got = await Promise.all(
    info.names.map(([line, col]) =>
      ask('textDocument/definition', { textDocument: { uri }, position: { line, character: col } }),
    ),
  );
  send({ method: 'textDocument/didClose', params: { textDocument: { uri } } });
  info.names.forEach(([line, col, o, n, where], i) => {
    const res = [got[i]]
      .flat()
      .filter(Boolean)
      .map((r) => ({ uri: r.targetUri || r.uri, at: (r.targetSelectionRange || r.range).start }));
    const u = { f, o, n };
    const d = [];
    let self = false;
    for (const r of res) {
      const p = path.relative(root, fileURLToPath(r.uri));
      if (p.startsWith('..') || !names[p]) {
        continue;
      }
      if (p === f && r.at.line === line && r.at.character === col) self = true;
      const def = names[p].defs[`${r.at.line}:${r.at.character}`];
      if (def) d.push([p, def[0], def[1], def[2], def[3]]);
      else
        d.push([
          p,
          names[p].bol[r.at.line] + r.at.character,
          r.at.line === 0 && r.at.character === 0 ? 'module' : 'other',
          0,
          null,
        ]);
    }
    let c, k;
    if (self || where === 'def') c = 'def';
    else if (!res.length) ((c = 'unknown'), (k = where || 'no answer'));
    else {
      const hit = d.find((x) => x[3]);
      if (hit) ((c = 'in'), (k = hit[2]));
      else ((c = 'out'), (k = d[0]?.[2] || 'external'));
    }
    if (c === 'out' && d.length && d.every((x) => x[2] === 'import')) ((c = 'unknown'), (k = 'unresolved import'));
    uses.push({ ...u, c, k, d: d.length ? d : undefined, w: where || undefined });
  });
}
await Promise.all(Array.from({ length: 4 }, work));
fs.writeFileSync(outFile, JSON.stringify({ lang: 'py', seen, uses }));
process.exit(0);
