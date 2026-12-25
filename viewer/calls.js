// What a function calls, in the order in which it is written.
import { isFunction, isTypeSymbol } from './symbols.js';

/** Is one of these made here? new Shop(), Shop(...), Shop{...}. */
function isMade(src, at, { name }) {
  const after = src.slice(at + name.length, at + name.length + 80);
  return (
    /\bnew\s+[\w.:\\]*$/.test(src.slice(Math.max(0, at - 60), at)) || /^\s*(?:<[^<>()]*>|::<[^<>()]*>)?(?:\s*\(|\{)/.test(after)
  );
}
/** What runs when it is called: of a class, its constructor. */
export function runOf(graph, node) {
  if (isFunction(node)) return node;
  const all = node.file.syms.filter((s) => s.up === node.id);
  return all.find((s) => s.kind === 'constructor' || /^(constructor|__init__|__construct)$/.test(s.name)) || null;
}

/** @returns {{ node: object, line: number, count: number }[]} each once, where it is called first */
export function callsIn(graph, s) {
  const { file: f } = s;
  const calls = new Map();
  let line = 0;
  let next = 0; // where the line after that begins
  for (let i = 0; i < f.refAt.length; i++) {
    if (f.refFrom[i] !== s.id) continue;
    const node = graph.target(f.refTo[i]);
    if (node === s || !(isFunction(node) || (isTypeSymbol(node) && isMade(f.src, f.refAt[i], node)))) continue;
    while (next <= f.refAt[i] && next !== -1) {
      const end = f.src.indexOf('\n', next);
      if (end !== -1 && end < f.refAt[i]) line++;
      else break;
      next = end + 1;
    }
    const known = calls.get(node);
    if (known) known.count++;
    else calls.set(node, { node, line, count: 1 });
  }
  return [...calls.values()];
}
