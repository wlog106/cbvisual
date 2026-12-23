// Shared symbol and reference store that every language analyser writes to.
import { lineIndex } from './parse.js';

export const KINDS = ['func', 'method', 'type', 'interface', 'const', 'var', 'macro', 'class'];

export class Table {
  constructor(files) {
    this.files = files;
    files.forEach((f, i) => {
      f.id = i;
      f.refs = [];
      f.syms = [];
      f.external = new Map();
      if (f.lang) f.ix = lineIndex(f.src);
    });
    this.syms = [];
    this.tooDeep = []; // files nested deeper than the stack is
    this.kin = []; // [symbol, what it implements or extends], for types and for their methods
    this.byPath = new Map(files.map((f) => [f.path, f]));
  }

  /** Run fn on a file. One absurdly nested file must not cost the whole map: it is then shown as plain text. */
  guard(file, fn) {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      if (!this.tooDeep.includes(file)) this.tooDeep.push(file);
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
