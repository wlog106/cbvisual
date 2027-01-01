// What a name means in C and C++: what the files that one includes define, in which namespace, and which of several
// definitions a build would take.
import { CLASS } from '../scan.js';
import { Places, nearestSym } from './locate.js';
import { found } from './walk.js';

const TEST = CLASS.test;
const isHeader = (f) => /\.(h|hh|hpp|hxx|inl)$/i.test(f.path);
export const isType = (sym) => sym.kind === 'type' || sym.kind === 'class';
const UNCLEAR = undefined;
/** Do the words of a::c stand in a::b::c, in this order, up to the last? b may be inline. */
function isAlong(parts, words) {
  let from = words.length;
  for (const p of parts.toReversed()) {
    from = from ? words.lastIndexOf(p, from - 1) : -1;
    if (from === -1) return false;
  }
  return true;
}

export class NamesInC extends Places {
  constructor(table, files) {
    super(table);
    this.files = files;
    this.memoC = new Map();
    this.memoOwn = new Map();
    this.namespaces = new Set();
  }

  /** ::Foo, whatever namespace the use stands in. */
  atTop(f, name) {
    const { syms } = this.table;
    const all = (this.names.get(`c ${name}`) || []).filter((s) => !syms[s].space && this.closure(f).has(syms[s].file));
    return nearestSym(this.table, f, all);
  }
  /** a::b::name, where a::b are namespaces or classes. Undefined: neither is known. */
  inPathOfC(f, { name, q, space }) {
    if (/^(::)?std(::|$)/.test(q.ns)) return null;
    const parts = this.unaliased(f, q.ns).split('::').filter(Boolean);
    if (parts[0] === 'std') return null;
    const inside = this.alongPath(f, parts, name, space);
    if (inside !== null) return inside;
    const ahead = this.inSpaces(f, parts, name, space);
    if (ahead === UNCLEAR) return null;
    if (ahead !== null && this.table.syms[ahead].kind !== 'proto') return this.fromLibrary(ahead);
    if (ahead !== null) {
      // Only announced so far: the body may be further on.
      // void os::now() { } looks like a method of a class called os.
      const bodies = (this.memberNames.get(`c ${name}`) || []).filter((s) => {
        const { recv, kind } = this.table.syms[s];
        return recv === parts.at(-1) && kind !== 'proto';
      });
      const { syms } = this.table;
      const isBody = (s) => syms[s].kind !== 'proto' && syms[s].space === syms[ahead].space && !syms[s].file.priv.has(name);
      const same = (this.names.get(`c ${name}`) || []).filter(isBody);
      return nearestSym(this.table, f, bodies) ?? nearestSym(this.table, f, same) ?? ahead;
    }
    return undefined;
  }
  /** What the files that f includes define in a namespace, when that is one thing. */
  inNamespace(f, space, name, tag) {
    if (!space) return null;
    if (!this.spaceNames) {
      this.spaceNames = new Map(); // 'a::b name' -> symbols
      for (const g of this.files)
        for (const s of g.spaces)
          for (const [n, id] of s.top)
            this.spaceNames.set(`${s.path} ${n}`, [...(this.spaceNames.get(`${s.path} ${n}`) || []), id]);
    }
    const { syms } = this.table;
    const all = this.spaceNames.get(`${space} ${name}`);
    const near = (all || []).filter((s) => syms[s].kind !== 'proto' && this.fitsC(s, tag) && this.closure(f).has(syms[s].file));
    const best = near.length ? this.liveOnes(near) : [];
    if (best.length !== 1 || syms[best[0]].special) return null;
    // Of overloads only the last is known by the name; which one is meant is not decided here.
    const isOverload = syms[best[0]].kind === 'func' && syms[best[0]].file.overloads.get(`.${name}`)?.length > 1;
    return isOverload ? null : best[0];
  }

  /** A function that a class defines as its friend, for a call that is given one of that class. */
  friendOf(f, { name, node, given }) {
    const { syms } = this.table;
    const hits = new Set();
    for (const { id, cls, s, e } of this.friends.get(name) || []) {
      const isInside = syms[id].file === f && s <= node.s && node.s < e;
      const isOne = (type) => {
        const at = type && this.typeOf(f, type);
        return at ? this.typeNamed(at.f, at.type) === cls : isInside && type === null;
      };
      if (given.some(isOne)) hits.add(id);
    }
    return hits.size === 1 ? [...hits][0] : null;
  }

  /** fs::path with `namespace fs = std::filesystem` in this file or one that it includes. */
  unaliased(f, written) {
    const at = /^(\w+)(.*)$/s.exec(written);
    if (!at || !this.files.some((g) => g.spaceAlias?.has(at[1]))) return written;
    for (const g of this.closure(f)) if (g.spaceAlias.has(at[1])) return g.spaceAlias.get(at[1]) + at[2];
    return written;
  }

  /**
   * What a::b::name means, where a and b are namespaces: `parts` are a and b. There may be several
   * that end in the same words: the one that shares most with where the use stands counts.
   */
  inSpaces(f, parts, name, space) {
    const isKnown = parts.every((p) => this.namespaces.has(p));
    const here = space?.path ? space.path.split('::') : [];
    const all = [];
    for (const g of this.closure(f)) {
      for (const s of g.spaces || []) {
        const id = s.name === parts.at(-1) ? s.top.get(name) : undefined;
        if (id === undefined) continue;
        const words = s.path.split('::');
        if (isKnown && !isAlong(parts, words)) continue;
        let same = 0;
        while (same < here.length && here[same] === words[same]) same++;
        all.push({ id, path: s.path, rank: same * 100 - words.length });
      }
    }
    if (!all.length) return null;
    const most = Math.max(...all.map((c) => c.rank));
    const best = all.filter((c) => c.rank === most);
    if (best.some((c) => c.path !== best[0].path)) return UNCLEAR;
    return (best.find((c) => this.table.syms[c.id].kind !== 'proto') || best[0]).id;
  }

  /** json::lexer::token_type in C++: a name in a class that is in a class, or null. */
  alongPath(f, parts, name, space) {
    if (parts.length < 2) return null;
    let first = 0;
    while (first < parts.length && this.namespaces.has(parts[first])) first++;
    let id = null;
    // A word may be a namespace here and a class there, so try the longest path of namespaces first.
    for (let n = Math.min(first, parts.length - 1); n > 0 && !this.isClass(id); n--)
      id = this.inSpaces(f, parts.slice(0, n), parts[n], space);
    if (id === UNCLEAR) return null;
    if (this.isClass(id)) first = parts.findIndex((p, i) => i > 0 && p === this.table.syms[id].name);
    else id = first ? null : this.bareC(f, parts[0], true);
    let at = this.classAt(id);
    for (const p of parts.slice(first + 1)) at &&= this.classAt(this.memberOf(at.f, at.type, p));
    return at && this.memberOf(at.f, at.type, name);
  }

  /** C++ declares a method in its class and may define it elsewhere: the definition is what one looks for. */
  bodyOf(f, id) {
    const { syms } = this.table;
    const { recv, name, file } = syms[id];
    const all = this.memberNames.get(`c ${name}`) || [];
    // The body reads the declaration. A class of the same name in another namespace has another header.
    const c = all.filter((s) => syms[s].recv === recv && syms[s].kind !== 'proto' && this.closure(syms[s].file).has(file));
    const isTold = c.every((s) => syms[s].file === syms[c[0]]?.file);
    return c.length ? nearestSym(this.table, f, c, !isTold) : null;
  }

  /** A bare name in C or C++; `tag` when the grammar says that it names a type. */
  bareC(f, name, tag, at = Infinity) {
    const from = f.used.get(name); // using a::Foo;
    if (from) {
      f.used.delete(name); // while looking: that may ask for the bare name again
      const id = this.resolve(f, { name, q: { ns: from } });
      f.used.set(name, from);
      if (found(id) && this.fitsC(id, tag)) return id;
    }
    const own = this.earlier(f, name, tag, at);
    if (own !== null) return this.fromLibrary(own);
    const key = `${f.id} ${name} ${tag}`;
    if (!this.memoC.has(key)) this.memoC.set(key, this.bareC1(f, name, tag));
    return this.fromLibrary(this.memoC.get(key));
  }

  /** `using std::enable_if_t` where the library has it, and else a definition of one's own: that is not compiled. */
  fromLibrary(id) {
    const s = found(id) ? this.table.syms[id] : null;
    return s?.live < 2 && s.file.library.has(s.name) ? null : id;
  }

  outer(c) {
    const { syms } = this.table;
    return c.some((s) => !syms[s].nested) ? c.filter((s) => !syms[s].nested) : c;
  }

  fitsC(s, tag) {
    const { kind } = this.table.syms[s];
    return !tag || /^(type|class|macro|proto)$/.test(kind);
  }

  /** Of several definitions, those that the build shown here compiles and that parsed well. */
  liveOnes(list) {
    const { syms } = this.table;
    const level = (s) => syms[s].live ?? 2;
    const best = Math.max(...list.map(level));
    list = list.filter((s) => level(s) === best);
    const prefer = (isGood) => {
      if (list.some(isGood)) list = list.filter(isGood);
    };
    prefer((s) => !syms[s].lost);
    prefer((s) => !syms[s].special); // the template itself, not `template <> struct hash<Foo>`
    prefer((s) => !syms[s].ahead);
    // `struct git_oid;` or its typedef in one header, the struct itself in another
    if (list.every((s) => isType(syms[s]))) prefer((s) => syms[s].l1 > syms[s].l0);
    return list;
  }

  /** A definition in the same file. The preprocessor reads downwards: the last one above the use counts. */
  earlier(f, name, tag, at) {
    const { syms } = this.table;
    const key = `${f.id} ${name} ${tag}`;
    let list = this.memoOwn.get(key);
    if (!list) {
      list = (f.defs.get(name) || []).filter((s) => this.fitsC(s, tag));
      if (!tag && list.some((s) => !isType(syms[s]))) list = list.filter((s) => !isType(syms[s]));
      list = this.liveOnes(list).sort((a, b) => syms[a].line - syms[b].line || syms[a].col - syms[b].col);
      this.memoOwn.set(key, list);
    }
    if (!list.length) return null;
    if (list.every((s) => syms[s].special)) {
      const general = this.bareC1(f, name, tag, f);
      if (general !== null) return general;
    }
    let count = 0; // how many of them stand above the use
    for (let end = list.length; count < end;) {
      const middle = (count + end) >> 1;
      const s = syms[list[middle]];
      if (f.ix.at[s.line] + s.col <= at) count = middle + 1;
      else end = middle;
    }
    if (count) return list[count - 1];
    // Functions may be called above their body. A macro or a type cannot: a header has it too.
    const id = list[0];
    const isWord = syms[id].kind === 'macro' || isType(syms[id]) || syms[id].live === 0;
    const other = isWord ? this.bareC1(f, name, tag, f) : null;
    return other !== null && syms[other].kind === syms[id].kind ? other : id;
  }

  bareC1(f, name, tag, except = null) {
    const { syms } = this.table;
    const reach = this.closure(f);

    const visible = (s) => {
      const g = syms[s].file;
      if (f.included.has(g)) return isHeader(g) || !g.priv.has(name); // static in a header: a copy for everyone
      if (reach.has(g)) return !g.priv.has(name) && /^(func|method|var|proto)$/.test(syms[s].kind);
      if (isHeader(g) && f.lang === 'cpp') return false; // what an unknown header defines cannot be linked with
      return !g.priv.has(name) && /^(func|var)$/.test(syms[s].kind) && (g.cls !== TEST || f.cls === TEST);
    };
    const all = (this.names.get(`c ${name}`) || []).filter((s) => syms[s].file !== except && this.fitsC(s, tag) && visible(s));
    // Nothing that this file includes declares it: strlen, errno and the like. But some headers
    // count on being included after others.
    if (!all.some((s) => reach.has(syms[s].file))) return this.throughIncluder(f, name, tag);
    let c = all.filter((s) => syms[s].kind !== 'proto');
    if (c.some((s) => syms[s].live !== 0)) c = c.filter((s) => syms[s].live !== 0);
    // What this file reads itself comes before what it may be linked with.
    if (c.some((s) => f.included.has(syms[s].file))) c = c.filter((s) => f.included.has(syms[s].file));
    // Words are replaced before anything is called: a macro comes before a function of its name.
    const macros = c.filter((s) => syms[s].kind === 'macro' && reach.has(syms[s].file) && isHeader(syms[s].file));
    if (macros.length) c = macros;
    else if (!tag && c.some((s) => !isType(syms[s]))) c = c.filter((s) => !isType(syms[s]));
    c = this.outer(this.liveOnes(c));
    if (!c.length) return nearestSym(this.table, f, this.liveOnes(all));
    if (c.length === 1) return c[0];
    const near = c.filter((s) => reach.has(syms[s].file));
    // Overloads in several files: which one depends on types.
    if (f.lang === 'cpp' && near.length > 1 && near.every((s) => syms[s].kind === 'func')) return null;
    // Of several namespaces: guess only when one of them is nearer.
    const isTie = f.lang === 'cpp' && near.some((s) => syms[s].space !== syms[near[0]].space);
    return near.length ? nearestSym(this.table, f, near, isTie) : nearestSym(this.table, f, c, true);
  }

  throughIncluder(f, name, tag) {
    if (!this.includers) {
      this.includers = new Map();
      for (const g of this.files)
        for (const s of g.star) if (s.file) this.includers.set(s.file, [...(this.includers.get(s.file) || []), g]);
    }
    const hits = new Set();

    for (const g of this.includers.get(f) || []) {
      for (const s of this.names.get(`c ${name}`) || []) {
        const sym = this.table.syms[s];
        if (
          sym.kind !== 'proto' &&
          (f.lang === 'c' || isHeader(sym.file)) &&
          this.fitsC(s, tag) &&
          this.closure(g).has(sym.file) &&
          sym.live !== 0
        )
          hits.add(s);
      }
    }
    return hits.size === 1 ? [...hits][0] : null;
  }

  closure(f) {
    if (f.closure) return f.closure;
    const seen = (f.closure = new Set([f])),
      stack = [f];
    while (stack.length)
      for (const s of stack.pop().star || [])
        if (s.file && s.live !== 0 && !seen.has(s.file)) {
          seen.add(s.file);
          stack.push(s.file);
        }
    f.included = new Set(seen);
    // foo.h is implemented by foo.c next to it
    for (const h of [...seen])
      for (const x of this.stem.get(
        h.path
          .split('/')
          .pop()
          .replace(/\.[^.]+$/, ''),
      ) || [])
        if (x.dir === h.dir) seen.add(x);
    return seen;
  }
}
