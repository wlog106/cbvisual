// Compares the arrows of a table with what an oracle says about every name.
//
// A truth file lists names as { f: file, o: offset, n: name, c: class, k: kind, d: definitions }, where
// the class is `in` for a definition that a map shows, `out` for anything else (a local, a field, a
// library), `def` for a name that is being defined and `unknown` where the oracle has no answer.
// Each definition is [file, offset, kind, shown, owner]. `isTrait`: it is a method of a trait, and the map
// may well know the one of the type.
const FAMILY = {
  ts: /^(javascript|typescript|tsx)$/,
  py: /^python$/,
  c: /^(c|cpp)$/,
  rust: /^rust$/,
  java: /^java$/,
  cs: /^csharp$/,
  php: /^php$/,
};

export function compare(table, truth) {
  const seen = new Set(truth.seen);
  const said = new Map();
  for (const u of truth.uses) if (!said.has(`${u.f}:${u.o}`)) said.set(`${u.f}:${u.o}`, u);
  const at = (s) => `${s.file.path}:${s.file.ix.at[s.line] + s.col}`;
  const line = (file, offset) => {
    const f = table.byPath.get(file);
    return f ? `${file}:${f.ix.pos(offset)[0] + 1}` : file;
  };
  const wrong = [];
  const missing = [];
  const answered = new Map(); // use -> was it right
  let right = 0;

  for (const f of table.files) {
    if (!FAMILY[truth.lang].test(f.lang) || !seen.has(f.path)) continue;
    let end = -1;
    for (const [o, length, target] of [...f.refs].sort((a, b) => a[0] - b[0])) {
      if (o < end) continue; // the map drops overlapping arrows too
      end = o + length;
      if (target < 0) continue; // an arrow to a whole file
      const use = `${f.path}:${o}`;
      const u = said.get(use);
      const s = table.syms[target];
      if (!u || u.c === 'unknown' || (u.c === 'def' && truth.lang !== 'py')) continue;
      const good = (u.d || []).some((d) => `${d[0]}:${d[1]}` === at(s) || describes(d, s, u.n) || isNameless(d, s));
      if (!good && u.isTrait && s.kind === 'method' && s.name === u.n) {
        answered.set(use, true);
        continue;
      }
      if (good) right++;
      else
        wrong.push(
          `${line(f.path, o)} ${u.n} -> ${line(...splitPlace(at(s)))}, should be ${u.d?.length ? line(...u.d[0]) : u.k || u.c}`,
        );
      answered.set(use, good);
    }
  }
  let uses = 0;
  let found = 0;
  for (const [use, u] of said) {
    if (u.c !== 'in' || (!answered.has(use) && isOwnLine(u, table))) continue;
    uses++;
    if (answered.get(use)) found++;
    else if (!answered.has(use)) missing.push(`${line(u.f, u.o)} ${u.n} -> ${line(...u.d[0])}`);
  }

  return {
    precision: (100 * right) / (right + wrong.length || 1),
    recall: (100 * found) / (uses || 1),
    uses,
    wrong,
    missing,
  };
}
/** class Money : IComparable<Money>, all on one line: the map draws no arrow from a definition to its own line. */
export function isOwnLine(u, table) {
  const f = table.byPath.get(u.f);
  const [[file, at], ...others] = u.d;
  if (!f || others.length || file !== u.f || at > u.o || f.ix.line(at) !== f.ix.line(u.o)) return false;
  return f.syms.some((s) => f.ix.at[s.line] + s.col === at);
}
function splitPlace(place) {
  const i = place.lastIndexOf(':');
  return [place.slice(0, i), Number(place.slice(i + 1))];
}
/** export default function () {}: there is no name to point at, so the line has to do. */
function isNameless(d, s) {
  return s.name === 'default' && d[0] === s.file.path && s.file.ix.pos(d[1])[0] === s.line;
}
/** A hand-written .d.ts and the .js that it describes are one definition. */
function describes(d, s, name) {
  return d[0].endsWith('.d.ts') && !s.file.path.endsWith('.d.ts') && s.name === name && (s.recv || null) === (d[4] || null);
}
