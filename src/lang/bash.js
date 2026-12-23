// Shell scripts: functions and what sources what.
import { field } from '../parse.js';
import { each } from './walk.js';

export function walkBash(root, x) {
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
      if ((t === 'source' || t === '.' || t === 'load') && n.k[1])
        x.f.star.push({ spec: x.text(n.k[1]).replace(/^["']|["']$/g, ''), node: n.k[1] });
      else if (w?.t === 'word') x.want(w);
    }
    each(n, go);
  };
  go(root);
}
