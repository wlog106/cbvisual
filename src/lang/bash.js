// Shell scripts: functions and what sources what.
import { field } from '../parse.js';
import { each } from './walk.js';

/** `load test_helper` means test_helper.bash, so does `load common.bash`. */
const nameOf = (spec, word) => (word === 'load' && !/\.(ba)?sh$/.test(spec) ? `${spec}.bash` : spec);

export function walkBash(root, x) {
  const loads = /\.(bats|bash)$/.test(x.f.path); // `load` is a word of the test framework bats
  /** trap cleanup EXIT, trap 'cleanup; exit 1' INT */
  const handler = (n) => {
    const quote = /^["']/.test(x.text(n)) ? 1 : 0;
    for (const m of x
      .text(n)
      .slice(quote)
      .matchAll(/(^\s*|[;&|]\s*)([\w:.-]+)/g)) {
      const s = n.s + quote + m.index + m[1].length;
      x.want({ s, e: s + m[2].length });
    }
  };
  const go = (n) => {
    if (n.t === 'function_definition') {
      const id = field(n, 'name');
      const s = x.def(x.text(id), 'func', n, id);
      return x.within(s, () => go(field(n, 'body')));
    }
    if (n.t === 'command') {
      const nm = field(n, 'name'),
        w = nm?.k[0],
        t = x.text(nm);
      if ((t === 'source' || t === '.' || (t === 'load' && loads)) && n.k[1])
        x.f.star.push({ spec: nameOf(x.text(n.k[1]).replace(/^["']|["']$/g, ''), t), node: n.k[1] });
      else if (w?.t === 'word') x.want(w);
      if (t === 'trap' && n.k.length > 2) handler(n.k[1]);
    }
    each(n, go);
  };
  go(root);
}
