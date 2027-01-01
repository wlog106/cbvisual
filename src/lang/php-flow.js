// What is known at one point of PHP code, and how that changes on the way through it.
import { either } from './php-types.js';

/** Variables, and paths such as $this->shop or $order->shop() that something was found out about: text -> type. */
export class State {
  constructor(vars = new Map(), isDead = false) {
    this.vars = vars;
    this.isDead = isDead; // nothing gets here: it stands after a return
  }
  copy() {
    return new State(new Map(this.vars), this.isDead);
  }
  /** The variable or path has a new value, and what was known of anything below it is out of date. */
  set(key, type) {
    this.forget(key);
    this.vars.set(key, type);
  }
  /** Something was found out about it, which leaves the rest as it is. */
  tell(key, type) {
    this.vars.set(key, type);
  }
  forget(key) {
    for (const k of this.vars.keys()) if (k.length > key.length && isPartOf(key, k)) this.vars.delete(k);
  }
}
const WORD = /[\w\x80-\uffff]/;
/** $a is a part of $a->b and of $c[$a], but not of $ab. */
function isPartOf(key, path) {
  for (let i = path.indexOf(key); i !== -1; i = path.indexOf(key, i + 1)) if (!WORD.test(path[i + key.length] || '')) return true;
  return false;
}
const isPath = (key) => /[^$\w\x80-\uffff]/.test(key);

/** What holds whichever of two ways was taken. */
export function meet(a, b) {
  if (a === b || b.isDead) return a;
  if (a.isDead) return b;
  const vars = new Map();
  for (const [key, type] of a.vars) {
    if (b.vars.has(key)) {
      const other = b.vars.get(key);
      vars.set(key, other === type ? type : either([type, other]));
    } else if (!isPath(key)) vars.set(key, type);
  }
  for (const [key, type] of b.vars) if (!a.vars.has(key) && !isPath(key)) vars.set(key, type);
  return new State(vars);
}
