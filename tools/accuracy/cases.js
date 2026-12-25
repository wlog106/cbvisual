// Small programs, each about something that once went wrong: test/csharp/cases.txt, test/php/cases.txt. Where their
// arrows go is not for us to say but for the compiler (for PHP: PHPStan), and what it says is kept in arrows.txt beside
// them, so that `npm test` needs neither. A line there is `use -> definition`, and after `--` stands what the map does if
// that is something else. Where the compiler names nothing, for what is written is too new for it or wrong, stands a
// question mark.
//
//   node tools/accuracy/cases.js csharp|php           asks the compiler and writes arrows.txt (needs the .NET SDK, or PHP)
//   node tools/accuracy/cases.js csharp|php --check   fails if the compiler says something else than arrows.txt
//   node tools/accuracy/cases.js csharp|php --marks   writes only what the map does, after a change to the map
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyse } from '../../src/analyse.js';
import { isOwnLine } from './compare.js';
import { phpstan } from './phpstan.js';

const here = import.meta.dirname;
const PROJECT =
  '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup></Project>\n';
const LANGUAGES = {
  csharp: { first: 'A.cs', extra: ['App.csproj', PROJECT], ask: (root, out) => ['oracle-csharp.js', root, out] },
  php: { first: 'a.php', ask: async (root, out) => ['oracle-php.js', root, out, await phpstan()] },
};
const keptIn = (lang, name) => path.join(here, '../../test', lang, `${name}.txt`);

/** PHPStan reads all programs as one, so each has a namespace of its own: `trait-own-before-parent` is TraitOwnBeforeParent. */
const spaceOf = (name) => name.replace(/(^|-)(\w)/g, (_, dash, letter) => letter.toUpperCase());
/** The programs that an older compiler reads in another way: name -> the first C# that has it right. */
const since = new Map();
/**
 * path -> text, for all programs: each has a folder of its own. `=== name` starts one, `=== name (C# 13)` one that needs
 * a compiler of that year, and `--- file` a file in it.
 */
export function programs(lang) {
  const { first: usual, extra } = LANGUAGES[lang];
  const files = new Map();
  for (const part of fs.readFileSync(keptIn(lang, 'cases'), 'utf8').split(/^=== /m).slice(1)) {
    const [title, ...lines] = part.split('\n');
    const [, name, version] = /^(\S+)(?: \(C# (\d+)\))?$/.exec(title) || [];
    if (!name) throw new Error(`What is this program called? ${title}`);
    if (version) since.set(name, Number(version));
    const [first, ...others] = lines.join('\n').split(/^--- /m);
    const list = first.trim() ? [[usual, lang === 'php' ? `<?php namespace ${spaceOf(name)};\n${first}` : first]] : [];
    for (const f of others) list.push([f.slice(0, f.indexOf('\n')).trim(), f.slice(f.indexOf('\n') + 1)]);
    if (extra && !list.some(([f]) => f.endsWith('.csproj'))) list.push(extra);
    if (files.has(`${name}/${list[0][0]}`)) throw new Error(`Two programs are called ${name}`);
    for (const [f, src] of list) files.set(`${name}/${f}`, src);
  }
  return files;
}
/** Calls `run` with a folder that has all programs in it. */
async function unpacked(lang, run) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cbvisual-cases-')));
  const root = path.join(base, 'cases');
  try {
    for (const [f, src] of programs(lang)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), src);
    }
    return await run(root, base);
  } finally {
    fs.rmSync(base, { recursive: true });
  }
}

const place = (table, file, offset) => {
  const [line, col] = table.byPath.get(file).ix.pos(offset);
  return `${file}:${line + 1}:${col + 1}`;
};
/** use -> what it stands for, as arrows.txt has it. */
function saidIn(text) {
  const said = new Map();
  for (const line of text.split('\n')) {
    const [, use, targets] = /^ {2}(\S+ \S+) -> (.*?)(?: -- .*)?$/.exec(line) || [];
    if (use) said.set(use, targets === 'nothing' ? [] : targets.split(' or '));
  }
  return said;
}
/** The same from the compiler. */
function saidBy(truth, table) {
  const said = new Map();
  const isDrawn = (u) => table.byPath.get(u.f).refs.some(([o]) => o === u.o);
  for (const u of truth.uses) {
    const use = `${place(table, u.f, u.o)} ${u.n}`;
    if (u.c === 'unknown') said.set(use, ['?']);
    else if (u.c === 'in' && (isDrawn(u) || !isOwnLine(u, table)))
      said.set(use, [...new Set(u.d.map(([file, at]) => place(table, file, at)))].sort());
  }
  return said;
}
/** What is said, with what the map makes of it. */
function written(said, table) {
  const drawn = new Map();
  for (const f of table.files)
    for (const [o, length, target] of f.refs) {
      const s = table.syms[target];
      if (s) drawn.set(`${place(table, f.path, o)} ${f.src.slice(o, o + length)}`, `${s.file.path}:${s.line + 1}:${s.col + 1}`);
    }
  const order = new Intl.Collator('en', { numeric: true }).compare;
  const uses = [...new Set([...said.keys(), ...drawn.keys()])].sort(order);
  let out = '';
  let last = '';
  for (const use of uses) {
    if (said.get(use)?.[0] === '?' && !drawn.has(use)) continue;
    const [name] = use.split('/');
    if (name !== last) out += `${name}\n`;
    last = name;
    const right = said.get(use) || [];
    const to = drawn.get(use);
    const does = right.includes(to) ? '' : to ? ` -- drawn to ${to}` : ' -- not drawn';
    out += `  ${use} -> ${right.join(' or ') || 'nothing'}${does}\n`;
  }
  return out;
}

/** arrows.txt as it is, and as it would be with what the map does now. */
export const compared = (lang) =>
  unpacked(lang, async (root) => {
    const now = fs.readFileSync(keptIn(lang, 'arrows'), 'utf8');
    const { table } = await analyse(root, { untracked: true });
    return { is: now, wouldBe: written(saidIn(now), table) };
  });

const asked = (lang) =>
  unpacked(lang, async (root, base) => {
    const out = path.join(base, 'truth.json');
    const [oracle, ...args] = await LANGUAGES[lang].ask(root, out);
    execFileSync(process.execPath, [path.join(here, oracle), ...args], { stdio: 'inherit' });
    const { table } = await analyse(root, { untracked: true });
    const said = saidBy(JSON.parse(fs.readFileSync(out, 'utf8')), table);
    return { said, text: written(said, table) };
  });
/** Where the compiler at hand contradicts what is kept. An older one may not know what a newer one said. */
function contradictions(lang, said) {
  const kept = saidIn(fs.readFileSync(keptIn(lang, 'arrows'), 'utf8'));
  const text = (to) => to?.join(' or ') || 'nothing';
  // .NET 8 has C# 12
  const now = lang === 'csharp' ? parseInt(execFileSync('dotnet', ['--version'], { encoding: 'utf8' })) + 4 : Infinity;
  return [...new Set([...kept.keys(), ...said.keys()])]
    .filter((use) => !(since.get(use.split('/')[0]) > now))
    .filter((use) => ![kept, said].some((s) => s.get(use)?.[0] === '?') && text(kept.get(use)) !== text(said.get(use)))
    .map((use) => `  ${use} -> ${text(said.get(use))}, and not ${text(kept.get(use))}`);
}

if (process.argv[1] === import.meta.filename) {
  const lang = process.argv[2];
  if (!LANGUAGES[lang]) throw new Error(`Which language? ${Object.keys(LANGUAGES).join(', ')}`);
  const { text, said } = process.argv.includes('--marks') ? { text: (await compared(lang)).wouldBe } : await asked(lang);
  if (!process.argv.includes('--check')) fs.writeFileSync(keptIn(lang, 'arrows'), text);
  else {
    const others = contradictions(lang, said);
    if (others.length) console.error(`The compiler says something else than test/${lang}/arrows.txt:\n${others.join('\n')}`);
    if (others.length) process.exitCode = 1;
  }
  const lines = text.split('\n').filter((l) => l.startsWith('  '));
  const count = (what) => lines.filter((l) => l.includes(what)).length;
  console.log(`${lines.length} arrows, ${count(' -- not drawn')} of them not drawn, ${count(' -- drawn to')} wrong`);
}
