// Shared symbol and reference store that every language analyser writes to.
import { lineIndex, Unreadable } from './parse.js';

export const KINDS = [
  'func',
  'method',
  'type',
  'interface',
  'const',
  'var',
  'macro',
  'class',
  'struct',
  'record',
  'enum',
  'delegate',
  'constructor',
  'property',
  'trait',
];

export class Table {
  /** In tests a fault in an analyser is an error. For everybody else it costs the arrows of one file. */
  static isStrict = false;

  constructor(files) {
    this.files = files;
    this.manifests = files; // where package.json and the like are found, also those that are not on the map
    files.forEach((f, i) => {
      f.id = i;
      f.refs = [];
      f.syms = [];
      f.external = new Map();
      if (f.lang) f.ix = lineIndex(f.src);
    });
    this.syms = [];
    this.partly = new Map(); // file -> why not all names in it were found
    this.kin = []; // [symbol, what it implements or extends], for types and for their methods
    this.parts = []; // of a class that several files hold: the ids of all parts, the main one first
    this.byPath = new Map(files.map((f) => [f.path, f]));
  }

  /** A link: what lies at `to`, a file or a folder, can also be reached at `name`. */
  alsoAt(name, to) {
    if (to === null) return;
    for (const f of this.files)
      if ((f.path === to || f.path.startsWith(`${to}/`)) && !this.byPath.has(name + f.path.slice(to.length)))
        this.byPath.set(name + f.path.slice(to.length), f);
  }

  /** Run fn on a file. One absurd file must not cost the whole map: it is then shown as plain text. */
  guard(file, fn) {
    try {
      return fn();
    } catch (e) {
      if (e instanceof Unreadable) this.partly.set(file, e.message);
      else if (e instanceof RangeError)
        this.partly.set(file, 'nested too deeply'); // deeper than the stack is
      else if (Table.isStrict) throw e;
      else this.partly.set(file, `cbvisual stumbled over it: ${e.message}`);
      return undefined;
    }
  }

  /** nameNode is where a jump lands; node is the full extent drawn on the map. */
  def(file, name, kind, node, nameNode, parent = -1) {
    const [line, col] = file.ix.pos(nameNode.s);
    const sym = {
      id: this.syms.length,
      name,
      kind,
      file,
      l0: file.ix.line(node.s),
      l1: file.ix.line(Math.max(node.s, node.e - 1)),
      line,
      col,
      parent,
    };
    this.syms.push(sym);
    file.syms.push(sym);
    return sym.id;
  }

  /** target: symbol id, or ~fileId for a link to a whole file. from: symbol id or -1 for file scope. */
  ref(file, node, target, from) {
    if (target === null || target === undefined) return;
    if (target >= 0 && target === from && this.syms[target].line === file.ix.line(node.s)) return;
    file.refs.push([node.s, node.e - node.s, target, from]);
  }

  external(file, name) {
    file.external.set(name, (file.external.get(name) || 0) + 1);
  }
}
