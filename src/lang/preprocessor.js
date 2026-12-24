// The C preprocessor, as far as a map needs it: which #if branch counts, and which words are there
// only for the compiler. The map shows one build, the most common one: Linux, gcc, C11, no options.
import { common } from './walk.js';

const NO = 0;
const MAYBE = 1;
const YES = 2;
const ELSEWHERE =
  /WIN32|WIN64|WINDOWS|_MSC_|MINGW|CYGWIN|__APPLE__|__MACH__|BORLANDC|SUNPRO|WATCOM|__OS2__|__VMS|AMIGA|MSDOS|__arm|ARM64|__aarch64__|__clang|__INTEL|BIG_ENDIAN__$/;
const HERE =
  /^(__(GNUC|STDC|STDC_HOSTED|linux|gnu_linux|unix|x86_64|amd64|LP64|ELF|CHAR_BIT|GLIBC|SSE2?|OPTIMIZE|FILE|LINE|COUNTER)__|_LP64|__GLIBC__|__has_\w+|__SIZE\w*__|__SIZEOF_\w+__|__\w+_(TYPE|MAX)__|__GCC_\w+|__EXCEPTIONS|__cpp_(exceptions|rtti|(if_)?constexpr|inline_variables|deduction_guides)|linux|unix)$/;
const VALUE = {
  __proto__: null, // so that a macro may be called constructor
  __STDC_VERSION__: 201112,
  __GNUC__: 13,
  __GNUC_MINOR__: 2,
  __GNUC_PATCHLEVEL__: 0,
  __BYTE_ORDER__: 1234,
  __ORDER_LITTLE_ENDIAN__: 1234,
  __ORDER_BIG_ENDIAN__: 4321,
  __SIZEOF_POINTER__: 8,
  __SIZEOF_LONG__: 8,
  __SIZEOF_INT__: 4,
  CHAR_BIT: 8,
  INT_MAX: 2 ** 31 - 1,
  UINT_MAX: 2 ** 32 - 1,
  LONG_MAX: 2 ** 63,
  ULONG_MAX: 2 ** 64,
  SIZE_MAX: 2 ** 64,
  LLONG_MAX: 2 ** 63,
  ULLONG_MAX: 2 ** 64,
};
/** What __has_cpp_attribute(...) says where it is more than yes. */
const HAS = {
  __proto__: null,
  nodiscard: 201907,
  fallthrough: 201603,
  maybe_unused: 201603,
  likely: 201803,
  unlikely: 201803,
  deprecated: 201309,
};
// Names of the C library that a repository may define for systems without them.
const STANDARD =
  /^(SEEK_(SET|CUR|END)|(SCHAR|UCHAR|CHAR|SHRT|USHRT|INT|LONG|LLONG|SSIZE|U?INT(PTR|MAX|\d+))_(MIN|MAX)|PATH_MAX|S_I[A-Z]{3,6}|O_(RDONLY|WRONLY|RDWR|CREAT|EXCL|TRUNC|APPEND|NONBLOCK|CLOEXEC)|SIG[A-Z]{3,5}|E(INTR|AGAIN|INVAL|NOENT|EXIST|WOULDBLOCK|OVERFLOW|LOOP)|STD(IN|OUT|ERR)_FILENO|EXIT_(SUCCESS|FAILURE)|M_(PI|E)|CLOCK_(MONOTONIC|REALTIME)|NULL|EOF)$/;

const MAX_INCLUDES = 200; // gcc's own limit for headers inside headers

const DECORATION =
  /^(noexcept|constexpr|override|final|throw|explicit|virtual|friend|mutable|thread_local|consteval|constinit|extern|static|inline|const|register|volatile|restrict|far|__?\w+|(?:[A-Z][A-Z0-9_]*\()?\[\[.*|"C")(?=[\s(]|$)/;

/**
 * What the files of the repository define: all names, and the `noise` among them, words that
 * expand to nothing or to an attribute, such as ZEXPORT or GIT_FORMAT_PRINTF(1, 2).
 */
export function macrosDefinedIn(files, branches) {
  const defs = [];
  for (const f of files) {
    f.src.split('\n').forEach((line, i) => {
      const [, name, params, rest] = /^[ \t]*#[ \t]*define[ \t]+(\w+)(\([^)]*\))?(.*)/.exec(line) || [];
      if (!name) return;
      const dead = branches.level(f, i) === NO; // ZEXPORT stands for WINAPI, but not here
      defs.push({ name, params, dead, text: rest.replace(/\/\*.*?(\*\/|$)|\/\/.*/g, '').trim() });
    });
  }
  const names = new Set(defs.map((d) => d.name));
  const live = defs.filter((d) => !d.dead);
  let noise = new Set();
  // Macros are built from other macros, so look again until nothing new turns up.
  for (let size = -1; noise.size !== size;) {
    size = noise.size;
    const meaning = new Set();
    for (const { name, text } of live) if (text && !DECORATION.test(text) && !noise.has(/^\w*/.exec(text)[0])) meaning.add(name);
    noise = new Set(live.map((d) => d.name).filter((n) => !meaning.has(n) && n.length > 2));
  }
  const calls = new Set(defs.filter((d) => d.params).map((d) => d.name));
  // GIT_EXTERN(type) stands for some attributes and then the type.
  const wraps = new Set();
  for (const { name, params, text } of live) {
    const only = /^\(\s*(\w+)\s*\)$/.exec(params || '')?.[1];
    if (only && noise.has(name) && new RegExp(`(^|\\W)${only}(\\s+__\\w+)?$`).test(text)) wraps.add(name);
  }
  const tries = live.filter((d) => /^(try$|catch\s*\()/.test(d.text)).map((d) => d.name);
  const either = (list) => (list.length ? new RegExp(`(?<!\\w)(${list.join('|')})(?!\\w)`, 'g') : null);
  return {
    names,
    words: either([...noise].filter((n) => !calls.has(n))),
    calls: either([...noise].filter((n) => calls.has(n))),
    tries: either([...new Set(tries)]), // JSON_TRY { } JSON_CATCH (error&) { }
    wraps,
  };
}

/**
 * Reads the directives of a file from top to bottom, as the preprocessor does, but with three
 * answers: a branch is compiled, is not, or depends on things that the repository does not settle.
 */
export class Branches {
  constructor(files) {
    this.seen = new Map(); // file -> { levels by line, defs, includes }
    this.byName = new Map(); // last part of the path -> files
    this.definers = new Map(); // name -> files that define it
    for (const f of files) {
      const base = f.path.split('/').pop();
      this.byName.set(base, [...(this.byName.get(base) || []), f]);
      for (const m of f.src.matchAll(/^[ \t]*#[ \t]*define[ \t]+(\w+)/gm)) {
        if (!this.definers.has(m[1])) this.definers.set(m[1], new Set());
        this.definers.get(m[1]).add(f);
      }
    }
  }
  /** Is this line compiled? 0 no, 1 cannot tell, 2 yes. */
  level(f, line) {
    return this.read(f).levels[line] ?? YES;
  }
  read(f, depth = 0) {
    let r = this.seen.get(f);
    if (r) return r;
    const lines = withoutComments(f.src).split('\n');
    r = { levels: new Uint8Array(lines.length), defs: new Map(), includes: [], file: f, cpp: f.lang === 'cpp' };
    this.seen.set(f, r); // before reading on: headers include each other
    const open = []; // { outer, rest }: the level around an #if, and what is left for its other branches
    let now = YES;
    let i = 0;
    while (i < lines.length) {
      const m = /^[ \t]*#[ \t]*(ifdef|ifndef|if|elif|else|endif|define|undef|include)\b(.*)/.exec(lines[i]);
      const first = i;
      let text = m?.[2] || '';
      if (m) for (; /\\\s*$/.test(text) && i + 1 < lines.length; i++) text = text.replace(/\\\s*$/, ` ${lines[i + 1]}`);
      i++;
      const word = /^\s*(\w+)/.exec(text)?.[1];
      const top = open.at(-1);
      switch (m?.[1]) {
        case 'if':
        case 'ifdef':
        case 'ifndef': {
          const c =
            m[1] === 'if' ? this.holds(text, r) : m[1] === 'ifdef' ? this.isDefined(word, r) : YES - this.isDefined(word, r);
          open.push({ outer: now, rest: YES - c });
          now = Math.min(now, c);
          break;
        }
        case 'elif':
          if (!top) break;
          {
            const c = this.holds(text, r);
            now = Math.min(top.outer, top.rest, c);
            top.rest = Math.min(top.rest, YES - c);
          }
          break;
        case 'else':
          if (top) now = Math.min(top.outer, top.rest);
          break;
        case 'endif':
          if (top) now = open.pop().outer;
          break;
        case 'define': {
          const old = r.defs.get(word);
          const [, params, value] = /^\s*\w+(\([^)]*\))?(.*)/s.exec(text) || [];
          if (now === YES || (now === MAYBE && !old))
            r.defs.set(word, { level: now, value: value?.trim(), params: namesIn(params) });
          break;
        }
        case 'undef':
          if (now !== NO) r.defs.set(word, { level: now === YES ? NO : MAYBE, value: null });
          break;
        case 'include':
          if (now !== NO) {
            const g = this.find(f, /["<]([^">]+)[">]/.exec(text)?.[1]);
            if (g && depth < MAX_INCLUDES) {
              this.read(g, depth + 1);
              r.includes.push(g);
            }
          }
          break;
        default:
      }
      // A directive counts with what is around it, so that names in a condition are found.
      const around = /^(if|elif|else|endif)/.test(m?.[1] || '') ? (open.at(-1)?.outer ?? now) : now;
      r.levels.fill(around, first, i);
    }
    return r;
  }
  find(f, spec) {
    if (!spec) return null;
    const all = (this.byName.get(spec.split('/').pop()) || []).filter(
      (g) => g.path === spec || g.path.endsWith(`/${spec.replace(/^(\.\.?\/)+/, '')}`),
    );
    return all.sort((a, b) => common(f.path, b.path) - common(f.path, a.path) || (a.path < b.path ? -1 : 1))[0] || null;
  }
  /** Files that may be read before this one in some build: those that include it, and all that they include. */
  around(f) {
    if (!this.users) {
      this.users = new Map();
      this.uses = new Map();
      for (const list of this.byName.values()) {
        for (const g of list) {
          const to = [...g.src.matchAll(/^[ \t]*#[ \t]*include[ \t]*["<]([^">]+)[">]/gm)]
            .map((m) => this.find(g, m[1]))
            .filter(Boolean);
          this.uses.set(g, to);
          for (const h of to) this.users.set(h, [...(this.users.get(h) || []), g]);
        }
      }
    }
    const r = this.read(f);
    if (r.around) return r.around;
    const reach = (from, next) => {
      const all = new Set(from);
      for (const g of all) for (const h of next.get(g) || []) all.add(h);
      return all;
    };
    return (r.around = reach(reach([f], this.users), this.uses));
  }
  /** What is known about a name: { level, value }. */
  lookup(name, r, seen = new Set()) {
    seen.add(r);
    const own = r.defs.get(name);
    if (own) return own;
    for (let i = r.includes.length - 1; i >= 0; i--) {
      const g = this.seen.get(r.includes[i]);
      const hit = seen.has(g) ? null : this.lookup(name, g, seen);
      if (hit) return hit;
    }
    return null;
  }
  isDefined(name, r) {
    if (name === '__cplusplus') return r.cpp ? YES : NO;
    if (ELSEWHERE.test(name)) return NO;
    const d = this.lookup(name, r);
    if (d) return d.level;
    if (HERE.test(name) || STANDARD.test(name) || name in VALUE) return YES;
    // Another file defines it, perhaps before including this one. This file may do so further down.
    for (const g of this.definers.get(name) || []) if (g !== r.file && this.around(r.file).has(g)) return MAYBE;
    return NO;
  }
  holds(text, r) {
    this.budget = 5000;
    const v = this.evaluate(text, r, new Set());
    return v === null ? MAYBE : v ? YES : NO;
  }
  /**
   * The value of a condition, or null. Names that mean nothing count as 0, as in C, and so does a
   * macro inside itself: `open` has those being replaced. The budget stops macros that double at every step.
   */
  evaluate(text, r, open) {
    const tokens = text.match(/\w+|&&|\|\||[<>=!]=|<<|>>|\S/g) || [];
    this.budget -= tokens.length;
    if (open.size > 8 || tokens.length > 400 || this.budget < 0) return null;
    let i = 0;
    const word = (w) => {
      if (/^0[0-7]+[uUlL]*$/.test(w)) return Number.parseInt(w, 8);
      if (/^\d/.test(w)) return Number(w.replace(/[uUlL]+$/, '')) || Number.parseInt(w, 10) || 0;
      const args = tokens[i] === '(' ? takeArguments() : null;
      if (args && /^__has_(feature|extension)$/.test(w)) return 0; // clang only
      const header = args && w === '__has_include' && /^"(.*)"$/.exec(args.join().replace(/\s/g, ''))?.[1];
      if (header) return this.find(r.file, header) ? 1 : null; // a file that a script makes, maybe
      if (args && /^__has_/.test(w)) return HAS[args.join()] ?? 1;
      const is = this.isDefined(w, r);
      const said = this.lookup(w, r);
      if (args) {
        const text2 = is === YES && !open.has(w) ? replaced(said, args) : null;
        return text2 === null ? null : this.evaluate(text2, r, new Set([...open, w]));
      }
      if (is === NO || open.has(w)) return 0;
      if (said?.params) return null;
      if (said) return is === YES && said.value ? this.evaluate(said.value, r, new Set([...open, w])) : null;
      if (w === '__cplusplus' || w.startsWith('__cpp_')) return 201703;
      return VALUE[w] ?? (is === YES ? 1 : null);
    };
    /** What stands between brackets, one text for each argument. */
    const takeArguments = () => {
      const args = [''];
      for (let d = 0; i < tokens.length;) {
        const t = tokens[i++];
        if (t === ')' && --d === 0) break;
        if (t === ',' && d === 1) args.push('');
        else if (d > 0) args[args.length - 1] += `${args.at(-1) && ' '}${t}`;
        if (t === '(') d++;
      }
      return args;
    };
    const unary = () => {
      const t = tokens[i++];
      if (t === '(') {
        const v = either();
        i++;
        return v;
      }
      if (t === '!' || t === '-' || t === '+' || t === '~') {
        const v = unary();
        return v === null ? null : t === '!' ? Number(!v) : t === '-' ? -v : t === '~' ? ~v : v;
      }
      if (t === 'defined') {
        const inside = tokens[i] === '(';
        const is = this.isDefined(tokens[inside ? i + 1 : i], r);
        i += inside ? 3 : 1;
        return is === MAYBE ? null : is / YES;
      }
      return t === undefined || !/^\w/.test(t) ? null : word(t);
    };
    const binary = (level) => {
      if (level === ORDER.length) return unary();
      let a = binary(level + 1);
      while (ORDER[level][tokens[i]]) {
        const op = ORDER[level][tokens[i++]];
        const b = binary(level + 1);
        a = op(a, b);
      }
      return a;
    };
    const either = () => {
      const c = binary(0);
      if (tokens[i] !== '?') return c;
      i++;
      const a = either();
      i++;
      const b = either();
      return c === null ? null : c ? a : b;
    };
    return either();
  }
}
const namesIn = (params) =>
  params
    ? params
        .slice(1, -1)
        .split(',')
        .map((p) => p.trim())
    : null;

/** The text of `#define CHECK(a, b) (VERSION >= a * 10 + b)` for some arguments, or null when that is beyond us. */
function replaced(macro, args) {
  if (!macro?.params || macro.params.length !== args.length || /#|\.\.\./.test(macro.value + macro.params)) return null;
  return macro.value.replace(/[A-Za-z_]\w*/g, (w) => {
    const at = macro.params.indexOf(w);
    return at < 0 ? w : `(${args[at]})`;
  });
}

const known = (f) => (a, b) => (a === null || b === null ? null : Number(f(a, b)));
const ORDER = [
  { '||': (a, b) => (a || b ? 1 : a === null || b === null ? null : 0) },
  { '&&': (a, b) => (a === 0 || b === 0 ? 0 : a === null || b === null ? null : 1) },
  /* eslint-disable no-bitwise */
  { '|': known((a, b) => a | b) },
  { '&': known((a, b) => a & b) },
  /* eslint-enable no-bitwise */
  { '==': known((a, b) => a === b), '!=': known((a, b) => a !== b) },
  { '<': known((a, b) => a < b), '>': known((a, b) => a > b), '<=': known((a, b) => a <= b), '>=': known((a, b) => a >= b) },
  { '<<': known((a, b) => a * 2 ** b), '>>': known((a, b) => Math.floor(a / 2 ** b)) },
  { '+': known((a, b) => a + b), '-': known((a, b) => a - b) },
  { '*': known((a, b) => a * b), '/': known((a, b) => (b ? Math.trunc(a / b) : 0)), '%': known((a, b) => (b ? a % b : 0)) },
];
function withoutComments(src, norStrings = false) {
  return src.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) =>
    m[0] === '/' || norStrings ? m.replace(/[^\n]/g, ' ') : m,
  );
}

/** The same text without the comments inside a #define: the grammar takes them for its end. Offsets stay the same. */
export function plainDefines(src) {
  return src.replace(/^[ \t]*#[ \t]*define\b(?:[^\\\n]|\\[\s\S])*/gm, (m) =>
    m.includes('/*') ? withoutComments(m).replace(/ +$/, (end) => m.slice(m.length - end.length)) : m,
  );
}

/**
 * Words such as GIT_BEGIN_DECL on a line of their own, LUA_API before a type, or ZEXPORT before a
 * name make the parser lose its way. Blank them out, and call note(name, start) for each. Offsets
 * stay the same.
 */
export function hideMacroWords(src, defined, note, { isCpp = false, withOperators = false, hidden = [] } = {}) {
  const cuts = []; // [from, to, name]
  if (defined.words)
    for (const m of src.matchAll(defined.words))
      if (!isDirective(src, m.index)) cuts.push([m.index, m.index + m[1].length, m[1]]);
  if (defined.calls) {
    for (const m of src.matchAll(defined.calls)) {
      const end = closing(src, m.index + m[1].length);
      if (!end || isDirective(src, m.index)) continue;
      if (defined.wraps.has(m[1])) cuts.push([m.index, src.indexOf('(', m.index) + 1, m[1]], [end - 1, end]);
      else cuts.push([m.index, end, m[1]]);
    }
  }
  const spots = [
    /^()([A-Z][A-Z0-9_]{2,})[ \t]*$/gm,
    /^((?:(?:static|extern|inline)[ \t]+)*)([A-Z][A-Z0-9_]{2,})(?=[ \t]+(?:\w+[ \t*]+)+\(?\w+\)?[ \t]*\()/gm,
  ];
  for (const re of spots) {
    for (const m of src.matchAll(re)) {
      const from = m.index + m[1].length;
      if (!m[1] && /[,({=|&?:+*\\-]\s*$/.test(src.slice(Math.max(0, from - 200), from))) continue; // part of an expression
      cuts.push([from, from + m[2].length, m[2]]);
    }
  }
  if (isCpp) cuts.push(...hardForGrammar(src, defined, withOperators));
  if (!cuts.length) return src;
  const quiet = withoutComments(src, true);
  cuts.sort((a, b) => a[0] - b[0]);
  let out = '';
  let at = 0;
  for (const [from, to, name, more = []] of cuts) {
    if (from < at || (quiet[from] === ' ' && src[from] !== ' ')) continue; // in a comment or a text
    if (name) note(name, from);
    hidden.push(...more);
    out += src.slice(at, from) + src.slice(from, to).replace(/[^\n]/g, ' ');
    at = to;
  }
  return out + src.slice(at);
}

const isDirective = (src, at) => /^[ \t]*#/.test(src.slice(src.lastIndexOf('\n', at - 1) + 1, at + 1));

/**
 * An #if in the middle of a statement, say between the arguments of a call or before the body of a
 * constructor, makes the parser lose the rest of the class. There only the branch that counts is
 * kept, and the directives go. Everywhere else both branches stay. Offsets stay the same.
 */
export function joinStatements(f, branches, defined, note) {
  if (!/^[ \t]*#[ \t]*if/m.test(f.src)) return f.src;
  const lines = f.src.split('\n');
  const code = withoutComments(f.src).split('\n');
  const open = []; // the #if around: { inside: a statement, kept: a branch of it already, on: this branch is kept }
  const before = []; // the lines of code so far
  let wasTaken = false; // the directive that goes on
  let goesOn = false; // a directive that ends in \\, whose next line looks like code
  let end = 0;
  lines.forEach((line, i) => {
    const from = end;
    end += line.length + 1;
    const group = open.at(-1);
    const blank = () => (lines[i] = ' '.repeat(line.length));
    /** The directive goes, but the macros that it asks for are used all the same. */
    const take = () => {
      for (const m of code[i].matchAll(/[A-Za-z_]\w*/g)) if (defined.names.has(m[0])) note(m[0], from + m.index);
      blank();
    };
    const isPart = goesOn;
    goesOn = (isPart || /^[ \t]*#/.test(code[i])) && /\\\s*$/.test(code[i]);
    if (isPart) return void (wasTaken ? take() : group?.inside && !group.on && blank());
    wasTaken = false;
    const word = /^[ \t]*#[ \t]*(if|elif|else|endif)/.exec(code[i])?.[1];
    const start = (g) => {
      const isEmpty = /^[ \t]*#[ \t]*(elif|else|endif)/.test(code[i + 1] || '');
      g.on = !g.kept && !isEmpty && branches.level(f, i + 1) !== NO;
      g.kept ||= g.on;
    };
    if (word === 'if') {
      const inside = group?.inside || isOpen(before.slice(-300).join('\n'));
      const next = { inside, kept: Boolean(group?.inside) && !group.on, on: true };
      open.push(next);
      if (inside) {
        start(next);
        take();
        wasTaken = true;
      }
    } else if (word) {
      if (word === 'endif') open.pop();
      else if (group?.inside) start(group);
      if (group?.inside) take();
      wasTaken = Boolean(group?.inside);
    } else if (group?.inside && !group.on) blank();
    else if (code[i].trim()) before.push(code[i].trimEnd());
  });
  return lines.join('\n');
}
/** Does this code stop in the middle of something? */
function isOpen(code) {
  if (!code || /[;{}\\]$/.test(code)) return false;
  if (/(\b(public|private|protected|signals|default)|\bcase\b[^;:]*)\s*:$/.test(code)) return false;
  if (/\benum\b[^{};]*\{[^{}]*$/.test(code)) return false; // the grammar knows about these
  if (/\}\s*,$/.test(code) || (/,$/.test(code) && /=\s*\{[^;]*$/.test(code))) return false; // rows of a table: all of them count
  return !/^[ \t]*(#|[A-Z][A-Z0-9_]*[ \t]*(\(.*\))?$)/.test(code.slice(code.lastIndexOf('\n') + 1));
}

/**
 * C++ that the grammar cannot read, and that costs whole classes: after it, fields look like
 * variables of the file. Each cut leaves something that says the same as far as names go.
 */
function hardForGrammar(src, { names, tries }, withOperators) {
  const cuts = [];
  const cut = (re, isMacro = false) => {
    for (const m of src.matchAll(re)) {
      const from = m.index + m[1].length;
      if (!isMacro) cuts.push([from, from + m[2].length]);
      else if (names.has(m[2])) cuts.push([from, from + m[2].length + (m[3]?.length || 0), m[2]]);
    }
  };
  cut(/^([ \t]*)([A-Z][A-Z0-9_]{2,})([ \t]*:)[ \t]*$/gm, true); // PRIVATE_UNLESS_TESTED:
  // BINARY_OP(IsEq, ==) on a line of its own: it makes a method, but no code takes an operator like that
  if (!withOperators)
    cut(/^([ \t]*)([A-Z][A-Z0-9_]{2,})(\((?:[^()\n]*,)?[ \t]*[-+*/%&|^<>=!~]+[ \t]*(?:,[^()\n]*)?\))[ \t]*;?[ \t]*$/gm, true);
  cut(/((?:\.|->|::)\s*)(template)(?=\s+\w+\s*<)/g); // j.template get<T>()
  cut(/((?:[=(]|\breturn)\s*)(typename)\b/g); // x = typename T::iterator();
  cut(/(\w*has_include\w*\s*\()(<[^)\n]*)/gi); // __has_include(<version>)
  cut(/()(,\s*void\(\))(?=\s*\))/g); // decltype(f(x), void())
  // template <typename T, ENABLE_IF(is_small<T>())>
  for (const m of src.matchAll(/,\s*([A-Z][A-Z0-9_]{2,})(?=\()/g)) {
    const start = m.index + m[0].length - m[1].length;
    const end = names.has(m[1]) ? closing(src, start + m[1].length) : 0;
    if (end && /^\s*[>,]/.test(src.slice(end, end + 20)))
      cuts.push([m.index, start], [start, end, m[1], templatesIn(src.slice(start, end), start)]);
  }
  for (const m of tries ? src.matchAll(tries) : [])
    if (!isDirective(src, m.index)) cuts.push([m.index, closing(src, m.index + m[1].length) || m.index + m[1].length, m[1]]);
  return cuts;
}

/**
 * The templates in a text that is going to be hidden: is_string<T>::value has arguments of its own.
 * `Width<8` has none: the bracket never closes.
 */
function templatesIn(text, at) {
  const plain = withoutComments(text, true);
  const found = [];
  for (const { 0: all, 1: path, 2: name, index } of plain.matchAll(/(?<![\w:])((?:\w+::)*)(\w+)(?=<[^<=])/g)) {
    let depth = 0;
    let i = index + all.length;
    for (; i < plain.length; i++) {
      if (plain[i] === '<' || plain[i] === '(') depth++;
      else if ((plain[i] === '>' || plain[i] === ')') && --depth <= 0) break;
    }
    if (plain[i] === '>') found.push({ name, s: at + index + all.length - name.length, ns: path.slice(0, -2) });
  }
  return found;
}

/**
 * The same text with templates that only have the names of their parameters. For files that do not
 * parse otherwise: conditions such as enable_if<(N > 0), int>::type = 0 are what the grammar fails at.
 */
export function plainTemplates(src, hidden = []) {
  let out = '';
  let at = 0;
  for (const m of src.matchAll(/\btemplate\s*</g)) {
    if (m.index < at) continue;
    const parts = []; // where each parameter starts
    let i = m.index + m[0].length;
    let angles = 1;
    let rounds = 0;
    parts.push(i);
    for (const end = Math.min(src.length, i + 4000); i < end; i++) {
      const c = src[i];
      if (c === '(' || c === '[' || c === '{') rounds++;
      else if (c === ')' || c === ']' || c === '}') rounds--;
      else if (rounds || src[i - 1] === '-') continue;
      else if (c === '<') angles++;
      else if (c === '>' && --angles === 0) break;
      else if (c === ',' && angles === 1) parts.push(i);
    }
    if (angles) continue;
    out += src.slice(at, parts[0]);
    let isFirst = true;
    parts.forEach((from, k) => {
      const text = src.slice(from, parts[k + 1] ?? i);
      const named =
        /^,?\s*(?:(?:typename|class)\b\s*(?:\.\.\.)?\s*\w*|[\w:]+\s+(?:\.\.\.\s*)?\w+)(?=\s*(=|$))/.exec(text)?.[0] || '';
      const keep = isFirst ? named.replace(',', ' ') : named;
      const rest = text.slice(keep.length);
      hidden.push(...templatesIn(rest, from + keep.length));
      out += keep + rest.replace(/[^\n]/g, ' ');
      if (named) isFirst = false;
    });
    at = i;
  }
  return out + src.slice(at);
}

/** Where the brackets that open after `at` close, or 0. */
function closing(src, at) {
  while (src[at] === ' ' || src[at] === '\t') at++;
  if (src[at] !== '(') return 0;
  for (let i = at, depth = 0; i < Math.min(src.length, at + 400); i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i + 1;
  }
  return 0;
}
