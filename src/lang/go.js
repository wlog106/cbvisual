// Go: a small slice of a type checker, enough to resolve `x.Method()` to the method it names.
// Two passes. Pass 1 collects declarations per package, with type expressions kept as data.
// Pass 2 walks function bodies with a scope chain, infers operand types and records references.
import { parse, field, fields, child } from '../parse.js';
import { CLASS } from '../scan.js';

const FORGES = /^(github\.com|gitlab\.com|bitbucket\.org|gitee\.com|codeberg\.org)\//; // whose projects have an owner
const NAMED = 'n',
  LIST = 'l',
  SEQ = 'q2',
  MAP = 'm',
  FUNC = 'f',
  TUPLE = 't',
  STRUCT = 's',
  IFACE = 'i',
  TYPE = 'T',
  PKG = 'p';
// What well-known interfaces from outside ask for, since others are often built from them.
const KNOWN = {
  __proto__: null,
  error: ['Error'],
  any: [],
  'fmt.Stringer': ['String'],
  'io.Reader': ['Read'],
  'io.Writer': ['Write'],
  'io.Closer': ['Close'],
  'io.ByteWriter': ['WriteByte'],
  'io.StringWriter': ['WriteString'],
  'io.Seeker': ['Seek'],
  'io.ReaderAt': ['ReadAt'],
  'io.WriterAt': ['WriteAt'],
  'io.ReadWriter': ['Read', 'Write'],
  'io.ReadCloser': ['Read', 'Close'],
  'io.WriteCloser': ['Write', 'Close'],
  'io.ReadSeeker': ['Read', 'Seek'],
  'io.ReadSeekCloser': ['Read', 'Seek', 'Close'],
  'io.ReadWriteCloser': ['Read', 'Write', 'Close'],
  'sync.Mutex': ['Lock', 'Unlock', 'TryLock'],
  'sync.RWMutex': ['Lock', 'Unlock', 'TryLock', 'RLock', 'RUnlock', 'TryRLock'],
  'sort.Interface': ['Len', 'Less', 'Swap'],
  'heap.Interface': ['Len', 'Less', 'Swap', 'Push', 'Pop'],
  'http.Handler': ['ServeHTTP'],
  'json.Marshaler': ['MarshalJSON'],
  'json.Unmarshaler': ['UnmarshalJSON'],
  'encoding.TextMarshaler': ['MarshalText'],
  'encoding.TextUnmarshaler': ['UnmarshalText'],
};
const KEEP = 12_000_000; // characters of source whose trees are kept between the passes
const BUILTIN_TYPES = new Set(
  'bool string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr byte rune float32 float64 complex64 complex128 error any comparable'.split(
    ' ',
  ),
);

/** All Go packages of a repository: what they declare first, and then what their code refers to. */
class GoAnalysis {
  constructor(table) {
    this.table = table;
  }
  /** The folder that an import means: in this repository, or else where a copy of it would be kept. */
  dirOf(f, im) {
    const own = resolveImport(im.path, this.modules);
    if (own !== null) return own;
    const home = moduleOf(f.dir, this.modules)?.dir;
    const beside = `${home ? `${home}/` : ''}vendor/${im.path}`;
    const isShared = this.modules.hasWork && !this.dirPkg.has(beside); // all in a go.work have one vendor folder
    return isShared ? `vendor/${im.path}` : beside;
  }
  /**
   * Without a go.mod, as before there were modules, or with one under another name: the path before which nearly
   * everything that is imported names a folder here.
   */
  guessModule() {
    const votes = new Map(); // github.com/docker/docker -> [imports of what is here, of what is not, which folders]
    for (const f of this.files) {
      if (/(^|\/)vendor\//.test(f.path)) continue;
      for (const im of f.go.rawImports) {
        const parts = im.path.split('/');
        if (!parts[0].includes('.') || this.dirPkg.has(`vendor/${im.path}`)) continue;
        // github.com/pkg is somebody and not a project.
        for (let n = FORGES.test(im.path) ? 3 : 1; n < parts.length && n < 5; n++) {
          const path = parts.slice(0, n).join('/');
          if (!votes.has(path)) votes.set(path, [0, 0, new Set()]);
          const folder = parts.slice(n).join('/');
          const isHere = this.dirPkg.has(folder);
          votes.get(path)[isHere ? 0 : 1]++;
          if (isHere) votes.get(path)[2].add(folder);
        }
      }
    }
    const [best] = [...votes]
      .filter(([, [yes, no, folders]]) => folders.size > 1 && yes > 9 * no)
      .sort((a, b) => b[1][0] - a[1][0]);
    return best ? [{ dir: '', path: best[0] }] : [];
  }
  readImport(f, im) {
    const target = this.dirPkg.get(this.dirOf(f, im));
    const alias = im.alias || target?.name || guessName(im.path);
    if (im.alias === '.') {
      if (target) f.go.dot.push(target);
      return;
    }
    if (alias !== '_') f.go.imports.set(alias, target || { external: im.path });
    // import _ "m/plugin": it is there for what its init() does.
    else if (target?.start) this.table.ref(f, im.node, target.start.sym, -1);
    if (!target) this.table.external(f, externalName(im.path));
  }
  run() {
    this.files = this.table.files.filter((f) => f.lang === 'go');
    if (!this.files.length) return;
    this.modules = readModules(this.table);
    this.pkgs = new Map(); // key -> { key, name, members: Map, }
    this.dirPkg = new Map(); // dir -> the package an import of that folder means

    // ---- pass 1: declarations -------------------------------------------------------------
    this.kept = 0;
    for (const f of this.files) this.declare(f);
    for (const pkg of this.pkgs.values()) this.joinMethods(pkg);
    if (!this.modules.length) this.modules = this.guessModule();
    for (const f of this.files) {
      for (const im of f.go.rawImports) this.readImport(f, im);
    }
    this.EMPTY = { get: () => undefined };
    this.findImplementations();

    // ---- pass 2: references --------------------------------------------------------------------
    for (const f of this.files) this.table.guard(f, () => this.references(f));
  }

  /** What a file declares, for its package. */
  declare(f) {
    const root = this.table.guard(f, () => parseGo(f.src)) || { k: [] };
    // The trees are needed again below. Keep them while memory allows, parse again after that.
    if ((this.kept += f.src.length) < KEEP) f.go = { tree: root };
    const text = (n) => f.src.slice(n.s, n.e);
    const clause = child(root, 'package_clause');
    const name = clause ? text(clause.k[0]) : 'main';
    // A folder can hold more than its package: foo_test beside foo, and tools marked `ignore`.
    const key = `${f.dir}#${name}`;
    if (!this.pkgs.has(key)) this.pkgs.set(key, { key, name, members: new Map(), dir: f.dir, standing: 0 });
    const pkg = this.pkgs.get(key);
    f.go = { tree: f.go?.tree, pkg, imports: new Map(), dot: [], version: moduleOf(f.dir, this.modules)?.go ?? Infinity };
    if (!name.endsWith('_test')) pkg.standing += builtOnLinux(f) ? 1 : 0.01;
    if (!this.dirPkg.has(f.dir) || pkg.standing > this.dirPkg.get(f.dir).standing) this.dirPkg.set(f.dir, pkg);
    f.go.rawImports = [];
    for (const n of root.k) {
      if (n.t === 'import_declaration') {
        const specs = n.k.flatMap((c) => (c.t === 'import_spec_list' ? c.k : [c])).filter((c) => c.t === 'import_spec');
        for (const sp of specs) {
          const p = field(sp, 'path'),
            nm = field(sp, 'name');
          f.go.rawImports.push({ path: text(p).slice(1, -1), alias: nm ? text(nm) : null, node: p });
        }
      } else if (n.t === 'function_declaration') {
        const id = field(n, 'name'),
          nm = text(id);
        const sym = this.table.def(f, nm, 'func', n, id);
        n.sym = sym;
        if (nm === 'init' && f.cls !== CLASS.test && !(pkg.start && standing(pkg.start.f) >= standing(f))) pkg.start = { sym, f };
        if (nm !== '_' && nm !== 'init') this.addMember(pkg, nm, { sym, kind: 'func', type: this.funcType(n, f), file: f });
      } else if (n.t === 'method_declaration') {
        const id = field(n, 'name');
        const recv = this.receiverName(field(n, 'receiver'), text);
        const sym = this.table.def(f, text(id), 'method', n, id);
        this.table.syms[sym].recv = recv;
        (pkg.methods ||= []).push({ recv, name: text(id), sym, type: this.funcType(n, f), file: f });
      } else if (n.t === 'type_declaration') this.declareTypes(n, f, pkg, text);
      else if (/^(const|var)_declaration$/.test(n.t)) this.declareValues(n, f, pkg, text);
    }
  }
  declareTypes(n, f, pkg, text) {
    for (const sp of n.k) {
      if (sp.t !== 'type_spec' && sp.t !== 'type_alias') continue;
      const id = field(sp, 'name'),
        ty = field(sp, 'type');
      const isIface = ty?.t === 'interface_type';
      const extent = n.k.length === 1 ? n : sp;
      const sym = this.table.def(f, text(id), isIface ? 'interface' : 'type', extent, id);
      const m = {
        sym,
        kind: 'type',
        type: this.typeExpr(ty, f),
        file: f,
        methods: new Map(),
        alias: sp.t === 'type_alias',
        generic: Boolean(field(sp, 'type_parameters')),
      };
      if (isIface) {
        for (const me of ty.k) {
          if (me.t !== 'method_elem' && me.t !== 'method_spec') continue;
          const mid = field(me, 'name');
          const msym = this.table.def(f, text(mid), 'method', me, mid, sym);
          this.table.syms[msym].recv = text(id);
          m.methods.set(text(mid), { sym: msym, type: this.funcType(me, f), file: f });
        }
      }
      this.addMember(pkg, text(id), m);
    }
  }
  declareValues(n, f, pkg, text) {
    const kind = n.t === 'const_declaration' ? 'const' : 'var';
    const specs = n.k
      .flatMap((c) => (c.t === 'var_spec_list' ? c.k : [c]))
      .filter((c) => c.t === 'const_spec' || c.t === 'var_spec');
    let lastType = null;
    for (const sp of specs) {
      const ty = field(sp, 'type'),
        val = field(sp, 'value');
      const names = fields(sp, 'name').filter((c) => c.t === 'identifier');
      if (ty) lastType = this.typeExpr(ty, f);
      else if (val) lastType = null;
      names.forEach((id, i) => {
        const nm = text(id);
        if (nm === '_') return;
        const sym = this.table.def(f, nm, kind, specs.length === 1 ? n : sp, id);
        this.addMember(pkg, nm, {
          sym,
          kind,
          type: ty ? this.typeExpr(ty, f) : lastType,
          init: val,
          initIndex: i,
          initCount: names.length,
          file: f,
        });
      });
    }
  }
  /**
   * A type and its methods may come in several variants, one per platform or build tag. Each variant
   * of the type takes the methods written beside it, then the ones that stand higher.
   */
  joinMethods(pkg) {
    if (!pkg.methods) return;
    const variants = new Map();
    for (const [name, t] of [...pkg.members, ...(pkg.dups || [])]) {
      if (t.kind !== 'type') continue;
      const key = name.split('@')[0];
      if (!variants.has(key)) variants.set(key, new Set());
      variants.get(key).add(t);
    }
    for (const m of pkg.methods) {
      for (const t of variants.get(m.recv) || []) {
        const worth = (x) => standing(x.file) + (x.file === t.file ? 8 : 0);
        const old = t.methods.get(m.name);
        if (!old || worth(m) > worth(old)) t.methods.set(m.name, m);
      }
    }
  }
  /** Which types have what an interface asks for. */
  findImplementations() {
    this.concrete = [];
    this.interfaces = [];
    for (const pkg of this.pkgs.values()) {
      for (const m of pkg.members.values()) {
        if (m.kind !== 'type' || m.alias || m.generic) continue;
        if (this.under(m.type)?.k !== IFACE) this.concrete.push({ m, pkg });
        else {
          const wants = this.demands(this.memberType(m));
          if (wants?.size) this.interfaces.push({ m, pkg, wants });
        }
      }
    }
    // Of thousands of types only those are asked that have the rarest of the names at all.
    const having = new Map();
    for (const c of this.concrete)
      for (const name of this.namesIn(c.m)) {
        if (!having.has(name)) having.set(name, []);
        having.get(name).push(c);
      }
    for (const { m, pkg, wants } of this.interfaces) {
      const names = [...wants.keys()];
      const few = names.map((name) => having.get(name) || []).reduce((a, b) => (b.length < a.length ? b : a));
      for (const c of few) {
        const pairs = [];
        const fits = names.every((name) => {
          const want = wants.get(name);
          const have = this.select(this.memberType(c.m), name);
          if (have?.sym === undefined) return !want?.sym && this.embedsKnown(c.m, name);
          // A private method only counts when it is the very one of the interface's own package.
          if (!/^\p{Lu}/u.test(name) && this.table.syms[have.sym].file.go.pkg !== pkg) return false;
          if (want && this.spell(have.type) !== this.spell(want.type)) return false;
          if (want?.sym !== undefined) pairs.push([have.sym, want.sym]);
          return true;
        });
        if (fits) this.table.kin.push([c.m.sym, m.sym], ...pairs);
      }
    }
  }

  addMember(pkg, name, m) {
    const old = pkg.members.get(name);
    if (!old || standing(m.file) > standing(old.file)) pkg.members.set(name, m);
    if (old) (pkg.dups ||= new Map()).set(`${name}@${m.file.id}`, m).set(`${name}@${old.file.id}`, old);
  }

  // ---- types ------------------------------------------------------------------------------
  // A type expression is plain data plus the file it was written in; resolve() turns it into a value.
  typeExpr(n, f, env) {
    if (!n) return null;
    const text = (x) => f.src.slice(x.s, x.e);
    const go = (x) => this.typeExpr(x, f, env);
    switch (n.t) {
      case 'type_identifier':
      case 'identifier': {
        const local = env?.get(text(n));
        if (local !== undefined) return local?.k === TYPE ? local.t : null;
        return { k: 'id', name: text(n), f };
      }
      case 'qualified_type':
        if (env && env.get(text(n.k[0])) !== undefined) return this.select(env.get(text(n.k[0])), text(n.k[1]))?.type || null;
        return { k: 'q', pkg: text(n.k[0]), name: text(n.k[1]), f };
      case 'pointer_type':
      case 'parenthesized_type':
      case 'negated_type':
        return go(n.k[0]);
      case 'slice_type':
      case 'array_type':
      case 'implicit_length_array_type':
        return { k: LIST, e: go(field(n, 'element')) };
      case 'channel_type':
        return { k: LIST, e: go(field(n, 'value')), chan: true };
      case 'map_type':
        return { k: MAP, key: go(field(n, 'key')), e: go(field(n, 'value')) };
      case 'generic_type': {
        // iter.Seq[V] and iter.Seq2[K, V] are what `for range` runs over.
        const base = field(n, 'type');
        if (base.t === 'qualified_type' && /^iter\.Seq2?$/.test(text(base)) && f.go.rawImports.some((im) => im.path === 'iter')) {
          const args = (field(n, 'type_arguments')?.k || []).map((a) => this.typeExpr(a.t === 'type_elem' ? a.k[0] : a, f, env));
          return { k: SEQ, a: args };
        }
        return go(base);
      }
      case 'function_type':
        return this.funcType(n, f);
      case 'struct_type': {
        const out = { k: STRUCT, fields: new Map(), embeds: [] };
        for (const d of child(n, 'field_declaration_list')?.k || []) {
          if (d.t !== 'field_declaration') continue;
          const ty = go(field(d, 'type')),
            names = fields(d, 'name');
          if (names.length) for (const nm of names) out.fields.set(text(nm), ty);
          else if (ty) {
            out.embeds.push(ty);
            if (ty.name) out.fields.set(ty.name, ty);
          }
        }
        return out;
      }
      case 'interface_type': {
        const out = { k: IFACE, methods: new Map(), embeds: [] };
        for (const m of n.k) {
          if (m.t === 'method_elem' || m.t === 'method_spec')
            out.methods.set(text(field(m, 'name')), { type: this.funcType(m, f), file: f });
          else if (m.t === 'type_elem' || m.t === 'constraint_elem') {
            // `~int | string` limits type parameters. Nothing implements it.
            const only =
              m.k.length === 1 && !/^(negated|slice|map|array|pointer|struct|function|channel)_type$/.test(m.k[0].t)
                ? text(m.k[0])
                : '';
            if (!only || only === 'comparable' || (BUILTIN_TYPES.has(only) && !/^(error|any)$/.test(only))) out.constraint = true;
            for (const c of m.k) out.embeds.push(go(c));
          }
        }
        return out;
      }
      default:
        return null;
    }
  }

  /** Parameter types `p` and result types `r`, one entry per value. */
  funcType(n, f) {
    const list = (l) => {
      const out = [];
      for (const p of l?.k || []) {
        const one = this.typeExpr(field(p, 'type'), f);
        const ty = p.t === 'variadic_parameter_declaration' ? { k: LIST, e: one, dots: true } : one;
        for (let i = 0; i < (fields(p, 'name').length || 1); i++) out.push(ty);
      }
      return out;
    };
    const r = field(n, 'result');
    return { k: FUNC, p: list(field(n, 'parameters')), r: !r ? [] : r.t === 'parameter_list' ? list(r) : [this.typeExpr(r, f)] };
  }

  receiverName(list, text) {
    let t = list && field(list.k[0], 'type');
    while (t && (t.t === 'pointer_type' || t.t === 'generic_type' || t.t === 'parenthesized_type')) t = t.k[0];
    return t ? text(t) : '';
  }

  lookupPkg(f, name) {
    const p = f.go.pkg;
    let m = p.dups?.get(`${name}@${f.id}`) || p.members.get(name);
    if (!m) for (const d of f.go.dot) if ((m = d.members.get(name))) break;
    return m || null;
  }

  memberType(m) {
    return { k: NAMED, m };
  }

  /** Turn a type expression into a value type whose outermost layer is known. */
  resolve(t, depth = 0) {
    if (!t || depth > 20) return null;
    if (t.k === 'id') {
      const m = this.lookupPkg(t.f, t.name);
      if (!m || m.kind !== 'type') return null;
      return m.alias ? this.resolve(m.type, depth + 1) || this.memberType(m) : this.memberType(m);
    }
    if (t.k === 'q') {
      const p = t.f.go.imports.get(t.pkg),
        m = p?.members?.get(t.name);
      if (!m || m.kind !== 'type') return null;
      return m.alias ? this.resolve(m.type, depth + 1) || this.memberType(m) : this.memberType(m);
    }
    return t;
  }

  /** Look through named types to their structure: `type Queue []Event` ranges as a list. */
  under(t, depth = 0) {
    t = this.resolve(t);
    if (t?.k === NAMED && depth < 20) return this.under(t.m.type, depth + 1);
    return t;
  }

  /** What a type itself has under a name. An interface answers for the interfaces it embeds. */
  ownMember(t, name, depth = 0) {
    if (!t || depth > 8) return null;
    if (t.k === NAMED && t.m.methods.has(name)) return t.m.methods.get(name);
    const u = t.k === NAMED ? this.under(t.m.type) : t;
    if (u?.k === STRUCT && u.fields.has(name)) return { type: u.fields.get(name) };
    if (u?.k !== IFACE) return null;
    if (u.methods.has(name)) return u.methods.get(name);
    for (const e of u.embeds) {
      const m = this.ownMember(this.resolve(e), name, depth + 1);
      if (m) return m;
    }
    return null;
  }

  /** Find a field or method the way Go does: the shallowest wins, and two at one depth cancel out. */
  select(t, name) {
    let level = [this.resolve(t)];
    const seen = new Set();
    for (let depth = 0; depth < 6 && level.length; depth++) {
      const hits = [];
      const next = [];
      for (const cur of level) {
        if (!cur || (cur.k === NAMED && seen.has(cur.m))) continue;
        if (cur.k === NAMED) seen.add(cur.m);
        const m = this.ownMember(cur, name);
        if (m) hits.push(m);
        const u = cur.k === NAMED ? this.under(cur.m.type) : cur;
        if (u?.k === STRUCT) for (const e of u.embeds) next.push(this.resolve(e));
        // `type A B` with B an interface keeps B's methods.
        const base =
          cur.k === NAMED && cur.m.type && (cur.m.type.k === 'id' || cur.m.type.k === 'q') ? this.resolve(cur.m.type) : null;
        if (!m && base?.k === NAMED && this.table.syms[base.m.sym].kind === 'interface') next.push(base);
      }
      if (hits.length) return hits.length === 1 ? { sym: hits[0].sym, type: hits[0].type } : null;
      level = next;
    }
    return null;
  }

  elem(t) {
    const u = this.under(t);
    return u?.k === LIST || u?.k === MAP ? u.e : null;
  }

  // ---- expression types ---------------------------------------------------------------------
  infer(n, env, f, depth = 0) {
    if (!n || depth > 60) return null;
    const go = (x) => this.infer(x, env, f, depth + 1);
    const text = (x) => f.src.slice(x.s, x.e);
    switch (n.t) {
      case 'identifier':
      case 'type_identifier': {
        const nm = text(n),
          v = env.get(nm);
        if (v !== undefined) return v;
        const p = f.go.imports.get(nm);
        if (p) return { k: PKG, p };
        const m = this.lookupPkg(f, nm);
        if (m) return this.memberValue(m);
        return BUILTIN_TYPES.has(nm) ? { k: TYPE, t: null } : null;
      }
      case 'selector_expression':
      case 'qualified_type': {
        const o = go(n.k[0]);
        if (o?.k === PKG) {
          const m = o.p.members?.get(text(n.k[1]));
          return m ? this.memberValue(m) : null;
        }
        if (o?.k === TYPE) return this.select(o.t, text(n.k[1]))?.type || null;
        return this.select(o, text(n.k[1]))?.type || null;
      }
      case 'call_expression': {
        const fn = field(n, 'function'),
          args = field(n, 'arguments')?.k || [];
        if (fn.t === 'identifier' && env.get(text(fn)) === undefined) {
          const b = text(fn);
          if (b === 'new') {
            const t = go(args[0]); // new(T), or since Go 1.26 new(value)
            return t?.k === TYPE ? t.t : t || this.typeExpr(args[0], f, env);
          }
          if (b === 'make') return this.typeExpr(args[0], f, env);
          if (b === 'append') return go(args[0]);
          if (b === 'min' || b === 'max') return go(args[0]);
        }
        const t = go(fn);
        if (t?.k === TYPE) return t.t;
        const u = this.under(t);
        if (u?.k !== FUNC) return null;
        return u.r.length === 1 ? u.r[0] : { k: TUPLE, r: u.r };
      }
      case 'parenthesized_expression':
      case 'unary_expression': {
        const t = go(n.k[0]);
        return f.src[n.s] === '<' ? this.elem(t) : t;
      }
      case 'binary_expression':
        return go(field(n, 'left'));
      case 'index_expression': {
        const o = go(field(n, 'operand'));
        if (o?.k === TYPE || this.under(o)?.k === FUNC) return o;
        return this.elem(o);
      }
      case 'type_instantiation_expression':
        return go(n.k[0]);
      case 'slice_expression':
        return go(field(n, 'operand'));
      case 'composite_literal': {
        const t = field(n, 'type');
        return this.typeExpr(t, f, env);
      }
      case 'type_assertion_expression':
        return this.typeExpr(field(n, 'type'), f, env);
      case 'type_conversion_expression':
        return this.typeExpr(field(n, 'type'), f);
      case 'func_literal':
        return this.funcType(n, f);
      case 'slice_type':
      case 'map_type':
      case 'array_type':
      case 'pointer_type':
      case 'function_type':
      case 'channel_type':
      case 'interface_type':
      case 'struct_type':
        return { k: TYPE, t: this.typeExpr(n, f) };
      default:
        return null;
    }
  }

  /** Types of the variables in `for a, b := range x`. */
  rangeTypes(t) {
    const u = this.under(t);
    if (!u) return [];
    if (u.k === MAP) return [u.key, u.e];
    if (u.k === LIST) return u.chan ? [u.e] : [null, u.e];
    if (u.k === SEQ) return u.a;
    if (u.k === FUNC && u.p.length === 1) return this.under(u.p[0])?.p || []; // func(yield func(K, V) bool)
    return [];
  }

  memberValue(m) {
    if (m.kind === 'type') return { k: TYPE, t: this.memberType(m) };
    if (m.type) return m.type;
    if (m.init && !m.busy) {
      m.busy = true;
      const vals = m.init.k;
      const t =
        m.initCount > 1 && vals.length === 1
          ? this.infer(vals[0], this.EMPTY, m.file)?.r?.[m.initIndex]
          : this.infer(vals[m.initIndex], this.EMPTY, m.file);
      m.type = t || null;
      m.busy = false;
      return m.type;
    }
    return null;
  }

  // ---- who implements what ------------------------------------------------------------------
  /** A spelling of a type that is equal for equal types, whichever file they are written in. */
  spell(t, depth = 0) {
    if (!t || depth > 8) return '?';
    const go = (x) => this.spell(x, depth + 1);
    if (t.k === 'id' || t.k === 'q') {
      const m = t.k === 'id' ? this.lookupPkg(t.f, t.name) : t.f.go.imports.get(t.pkg)?.members?.get(t.name);
      if (m?.kind === 'type') return m.alias ? go(m.type) : `#${m.sym}`;
      if (t.k === 'id') return t.name === 'any' ? 'interface' : t.name;
      return `${t.f.go.imports.get(t.pkg)?.external ?? t.pkg}.${t.name}`;
    }
    if (t.k === NAMED) return `#${t.m.sym}`;
    if (t.k === LIST) return `${t.dots ? '...' : t.chan ? 'chan ' : '[]'}${go(t.e)}`;
    if (t.k === MAP) return `map[${go(t.key)}]${go(t.e)}`;
    if (t.k === FUNC) return `func(${t.p.map(go)})(${t.r.map(go)})`;
    if (t.k === SEQ) return `seq(${t.a.map(go)})`;
    if (t.k === IFACE) return t.methods.size || t.embeds.length ? '?' : 'interface';
    return t.k;
  }

  /** All methods an interface asks for, or null when part of it comes from outside and is unknown. */
  demands(t, depth = 0) {
    const u = this.under(t);
    if (u?.k !== IFACE || u.constraint || depth > 8) return null;
    const own = this.resolve(t)?.k === NAMED ? this.resolve(t).m.methods : u.methods;
    const out = new Map(own);
    for (const e of u.embeds) {
      const known =
        e && (e.k === 'q' || e.k === 'id') && !this.under(e)?.methods && KNOWN[`${e.k === 'q' ? `${e.pkg}.` : ''}${e.name}`];
      if (known) for (const name of known) out.set(name, null);
      else {
        const more = this.demands(e, depth + 1);
        if (!more) return null;
        for (const [name, m] of more) out.set(name, m);
      }
    }
    return out;
  }

  /** Every name that select() and embedsKnown() could find on a type, and perhaps more. */
  namesIn(m) {
    const found = new Set();
    const seen = new Set();
    const open = [this.memberType(m)];
    for (const t of open) {
      if (!t || seen.has(t.k === NAMED ? t.m : t)) continue;
      seen.add(t.k === NAMED ? t.m : t);
      if (t.k === NAMED) {
        for (const name of t.m.methods.keys()) found.add(name);
        open.push(this.resolve(t.m.type));
        continue;
      }
      for (const name of (t.fields || t.methods)?.keys() || []) found.add(name);
      for (const e of t.embeds || []) {
        for (const name of KNOWN[`${e.pkg}.${e.name}`] || []) found.add(name);
        open.push(this.resolve(e));
      }
    }
    return found;
  }

  /** Does a struct get this method from a well-known type it embeds? */
  embedsKnown(m, name) {
    const u = this.under(m.type);
    return u?.k === STRUCT && u.embeds.some((e) => e.k === 'q' && KNOWN[`${e.pkg}.${e.name}`]?.includes(name));
  }

  references(f) {
    const root = f.go.tree || parseGo(f.src);
    f.go.tree = null;
    const text = (n) => f.src.slice(n.s, n.e);
    const ref = (n, target, from) => this.table.ref(f, n, target, from);

    for (const im of f.go.rawImports) {
      const dir = this.dirOf(f, im);
      if (this.dirPkg.get(dir)) (f.pkgImports ||= []).push([im.node.s, im.node.e - im.node.s, dir]);
    }

    class Env {
      constructor(up) {
        this.up = up;
        this.v = new Map();
      }
      get(n) {
        for (let e = this; e; e = e.up) if (e.v.has(n)) return e.v.get(n);
        return undefined;
      }
      set(n, t) {
        if (n !== '_') this.v.set(n, t ?? null);
      }
    }
    let from = -1;

    const typeRef = (n, env) => {
      if (!n) return;
      if (n.t === 'type_identifier') {
        if (env.get(text(n)) !== undefined) return;
        const m = this.lookupPkg(f, text(n));
        if (m) ref(n, m.sym, from);
      } else if (n.t === 'qualified_type') {
        const [p, name] = n.k;
        // In counts[*alert.ID] the grammar sees a type, though alert may be a local variable.
        const local = env.get(text(p));
        const hit = local === undefined ? f.go.imports.get(text(p))?.members?.get(text(name)) : this.select(local, text(name));
        if (hit?.sym !== undefined) ref(name, hit.sym, from);
      } else walk(n, env);
    };
    const params = (list, env) => {
      for (const p of list?.k || []) {
        const ty = field(p, 'type');
        typeRef(ty, env);
        let t = this.typeExpr(ty, f, env);
        if (p.t === 'variadic_parameter_declaration') t = { k: LIST, e: t };
        for (const nm of fields(p, 'name')) env.set(text(nm), t);
      }
    };
    const tparams = (list, env) => {
      for (const p of list?.k || []) {
        for (const nm of fields(p, 'name')) env.set(text(nm), { k: TYPE, t: null });
        typeRef(field(p, 'type'), env);
      }
    };
    const func = (n, env) => {
      const e = new Env(env);
      tparams(field(n, 'type_parameters'), e);
      const recv = field(n, 'receiver');
      if (recv) {
        for (const a of recv.k) {
          const g = findGeneric(field(a, 'type'));
          if (g) for (const x of g.k) for (const y of x.t === 'type_elem' ? x.k : [x]) e.set(text(y), { k: TYPE, t: null });
        }
        params(recv, e);
      }
      params(field(n, 'parameters'), e);
      const r = field(n, 'result');
      if (r?.t === 'parameter_list') params(r, e);
      else typeRef(r, e);
      const b = field(n, 'body');
      if (b) walkAll(b.k, e);
    };
    const findGeneric = (t) => {
      while (t && t.t !== 'generic_type') t = t.k[0];
      return t && child(t, 'type_arguments');
    };
    const assign = (left, right, env) => {
      const L = left.k,
        R = right?.k || [];
      if (R.length === 1 && L.length > 1) {
        const v = R[0],
          t = this.infer(v, env, f);
        L.forEach((l, i) => {
          if (l.t === 'identifier') bind(env, text(l), t?.k === TUPLE ? t.r[i] : i === 0 ? t : null);
        });
      } else {
        const ts = R.map((v) => this.infer(v, env, f));
        L.forEach((l, i) => {
          if (l.t === 'identifier') bind(env, text(l), ts[i]);
        });
      }
    };
    // `x, err := ...` re-uses names already in this scope: keep the known type.
    const bind = (env, name, t) => {
      if (env.v.has(name) && !t) return;
      env.set(name, t);
    };
    const walkAll = (ns, env) => {
      for (const n of ns) walk(n, env);
    };

    const walk = (n, env) => {
      switch (n.t) {
        case 'identifier': {
          const nm = text(n);
          if (nm === '_' || env.get(nm) !== undefined) return;
          if (f.go.imports.has(nm)) return;
          const m = this.lookupPkg(f, nm);
          if (m) ref(n, m.sym, from);
          return;
        }
        case 'type_identifier':
        case 'qualified_type':
          return typeRef(n, env);
        case 'selector_expression': {
          const [o, fl] = n.k;
          const t = this.infer(o, env, f);
          walk(o, env);
          const name = text(fl);
          if (t?.k === PKG) {
            const m = t.p.members?.get(name);
            if (m) ref(fl, m.sym, from);
            return;
          }
          const s = t && this.select(t.k === TYPE ? t.t : t, name);
          if (s?.sym !== undefined) ref(fl, s.sym, from);
          return;
        }
        case 'block':
        case 'for_statement':
        case 'if_statement':
        case 'expression_switch_statement':
        case 'expression_case':
        case 'default_case':
        case 'communication_case':
        case 'select_statement':
          return walkAll(n.k, new Env(env));
        case 'func_literal':
          return func(n, env);
        case 'function_type':
          params(field(n, 'parameters'), new Env(env));
          {
            const r = field(n, 'result');
            if (r?.t === 'parameter_list') params(r, new Env(env));
            else typeRef(r, env);
          }
          return;
        case 'short_var_declaration': {
          const l = field(n, 'left'),
            r = field(n, 'right');
          walk(r, env);
          assign(l, r, env);
          return;
        }
        case 'receive_statement': {
          const l = field(n, 'left'),
            r = field(n, 'right');
          walk(r, env);
          if (l && f.src.slice(l.e, r.s).includes(':=')) assign(l, { k: [r] }, env);
          else if (l) walk(l, env);
          return;
        }
        case 'range_clause': {
          const l = field(n, 'left'),
            r = field(n, 'right');
          walk(r, env);
          if (!l) return;
          if (!f.src.slice(l.e, r.s).includes(':=')) return walk(l, env);
          const types = this.rangeTypes(this.infer(r, env, f));
          l.k.forEach((v, i) => v.t === 'identifier' && env.set(text(v), types[i]));
          return;
        }
        case 'type_switch_statement': {
          const e = new Env(env),
            alias = field(n, 'alias'),
            val = field(n, 'value'),
            init = field(n, 'initializer');
          if (init) walk(init, e);
          if (val) walk(val, e);
          const vt = val && this.infer(val, e, f),
            nm = alias && text(alias);
          for (const c of n.k) {
            if (c.t !== 'type_case' && c.t !== 'default_case') continue;
            const ce = new Env(e),
              tys = fields(c, 'type');
            for (const t of tys) typeRef(t, e);
            if (nm) ce.set(nm, tys.length === 1 ? this.typeExpr(tys[0], f, e) : vt);
            walkAll(
              c.k.filter((x) => x.f !== 'type'),
              ce,
            );
          }
          return;
        }
        case 'var_declaration':
        case 'const_declaration':
          for (const sp of n.k.flatMap((c) => (c.t === 'var_spec_list' ? c.k : [c]))) {
            if (sp.t !== 'var_spec' && sp.t !== 'const_spec') continue;
            const ty = field(sp, 'type'),
              val = field(sp, 'value'),
              names = fields(sp, 'name').filter((c) => c.t === 'identifier');
            typeRef(ty, env);
            if (val) walk(val, env);
            if (ty) {
              const t = this.typeExpr(ty, f, env);
              for (const nm of names) env.set(text(nm), t);
            } else if (val) assign({ k: names }, val, env);
            else for (const nm of names) env.set(text(nm), null);
          }
          return;
        case 'type_declaration':
          for (const sp of n.k) {
            const id = field(sp, 'name');
            if (!id) continue;
            env.set(text(id), { k: TYPE, t: this.typeExpr(field(sp, 'type'), f) });
            typeRef(field(sp, 'type'), env);
          }
          return;
        case 'composite_literal': {
          const ty = field(n, 'type');
          typeRef(ty, env);
          return literal(field(n, 'body'), this.typeExpr(ty, f, env), env);
        }
        case 'field_declaration': {
          typeRef(field(n, 'type'), env);
          return;
        }
        case 'method_elem':
        case 'method_spec': {
          const e = new Env(env);
          params(field(n, 'parameters'), e);
          const r = field(n, 'result');
          if (r?.t === 'parameter_list') params(r, e);
          else typeRef(r, e);
          return;
        }
        case 'labeled_statement':
          return walkAll(
            n.k.filter((c) => c.t !== 'label_name'),
            env,
          );
        case 'ERROR': // the grammar lost its way here, so whatever it saw may not be there
        case 'interpreted_string_literal':
        case 'raw_string_literal':
        case 'label_name':
          return;
        default:
          walkAll(n.k, env);
      }
    };
    // `T{key: value}`: a key is a field name for structs, an expression for maps and arrays.
    const literal = (body, t, env) => {
      if (!body) return;
      const u = this.under(t),
        et = u?.k === LIST || u?.k === MAP ? u.e : null;
      const item = (el, type) => {
        const x = el.t === 'literal_element' ? el.k[0] : el;
        if (!x) return;
        if (x.t === 'literal_value') literal(x, type, env);
        else walk(x, env);
      };
      for (const c of body.k) {
        if (c.t === 'keyed_element') {
          const [key, val] = c.k;
          const kid = key?.t === 'literal_element' ? key.k[0] : key;
          const name = kid?.t === 'identifier' ? text(kid) : null;
          // Of a type from outside we do not know whether it is a struct or a map. But a struct's
          // private fields cannot be set from here, so a lower-case key is a constant or variable.
          const isField = name !== null && (u ? u.k === STRUCT : !(t?.k === 'q' && /^\p{Ll}/u.test(name)));
          if (key && !isField) item(key, u?.key || null);
          if (val) item(val, isField && u ? u.fields.get(name) : et);
        } else item(c, et);
      }
    };

    const top = new Env(null);
    top.get = (n) => (top.v.has(n) ? top.v.get(n) : undefined);
    for (const n of root.k) {
      from = -1;
      if (n.t === 'function_declaration' || n.t === 'method_declaration') {
        from = this.symAt(f, field(n, 'name').s);
        func(n, null);
      } else if (n.t === 'type_declaration') {
        for (const sp of n.k) {
          const id = field(sp, 'name');
          if (!id) continue;
          from = this.symAt(f, id.s);
          const e = new Env(null);
          tparams(field(sp, 'type_parameters'), e);
          typeRef(field(sp, 'type'), e);
        }
      } else if (n.t === 'var_declaration' || n.t === 'const_declaration') {
        for (const sp of n.k.flatMap((c) => (c.t === 'var_spec_list' ? c.k : [c]))) {
          const id = sp.k.find((c) => c.f === 'name' && c.t === 'identifier');
          if (!id) continue;
          from = this.symAt(f, id.s);
          const e = new Env(null);
          typeRef(field(sp, 'type'), e);
          const v = field(sp, 'value');
          if (v) walk(v, e);
        }
      }
    }
  }

  symAt(f, off) {
    f.symAt ||= new Map(f.syms.map((s) => [f.ix.at[s.line] + s.col, s.id]));
    return f.symAt.get(off) ?? -1;
  }
}

export function analyseGo(table) {
  return new GoAnalysis(table).run();
}

/**
 * The grammar only lets new() take a type, and trips over the values that Go 1.26 allows. A name of
 * the same length that means nothing to it reads as an ordinary call, and every offset still fits.
 */
function parseGo(src) {
  return parse('go', src.replace(/\bnew\((?!\s*(\[|map\[|(struct|func|chan|interface)\b))/g, 'neW('));
}

const OTHER_OS =
  /_(windows|darwin|freebsd|netbsd|openbsd|dragonfly|solaris|illumos|aix|plan9|android|ios|js|wasip1)(_[a-z0-9]+)?(_test)?\.go$/;
const OTHER_ARCH = /_(386|arm|arm64|ppc64|ppc64le|mips|mipsle|mips64|mips64le|riscv64|s390x|loong64|wasm)(_test)?\.go$/;
const HOST = /^(linux|amd64|unix|gc|cgo)$/;

/** Which of several definitions of one name to show: what Linux would build, and program over tests. */
function standing(f) {
  f.go.standing ??= (builtOnLinux(f) ? 4 : 0) + [2, 0, 1, 0, 1][f.cls];
  return f.go.standing;
}
function builtOnLinux(f) {
  if (OTHER_OS.test(f.path) || OTHER_ARCH.test(f.path)) return false;
  const m = /^\/\/go:build (.+)$/m.exec(f.src.slice(0, 3000));
  if (!m) return true;
  const words = m[1].match(/[\w.]+|&&|\|\||[!()]/g) || [];
  let i = 0;
  const unit = () => {
    const w = words[i++];
    if (w === '!') return !unit();
    const since = /^go1\.(\d+)$/.exec(w);
    if (since) return Number(since[1]) <= f.go.version;
    if (w !== '(') return HOST.test(w);
    const v = either();
    i++; // the closing bracket
    return v;
  };
  const both = () => {
    let v = unit();
    while (words[i] === '&&') {
      i++;
      v = unit() && v;
    }
    return v;
  };
  const either = () => {
    let v = both();
    while (words[i] === '||') {
      i++;
      v = both() || v;
    }
    return v;
  };
  return either();
}

function readModules(table) {
  const out = [];
  for (const f of table.files) {
    if (f.path === 'go.work') out.hasWork = true;
    if (!/(^|\/)go\.mod$/.test(f.path) || /(^|\/)vendor\//.test(f.path)) continue;
    const m = /^module\s+"?([^\s"]+)/m.exec(f.src);
    const go = /^go\s+1\.(\d+)/m.exec(f.src);
    if (m) out.push({ path: m[1], dir: f.dir, go: go ? Number(go[1]) : Infinity });
  }
  return out.sort((a, b) => b.path.length - a.path.length);
}
function moduleOf(dir, modules) {
  let best = null;
  for (const m of modules)
    if ((!m.dir || dir === m.dir || dir.startsWith(`${m.dir}/`)) && (!best || m.dir.length > best.dir.length)) best = m;
  return best;
}
function resolveImport(p, modules) {
  for (const m of modules) {
    if (p === m.path) return m.dir;
    if (p.startsWith(m.path + '/')) return (m.dir ? m.dir + '/' : '') + p.slice(m.path.length + 1);
  }
  return null;
}
function guessName(p) {
  const seg = p.split('/');
  let s = seg.pop();
  if (/^v\d+$/.test(s) && seg.length) s = seg.pop();
  return s
    .replace(/\.v\d+$/, '')
    .replace(/^go-/, '')
    .replace(/-go$/, '')
    .replace(/[-.].*$/, '');
}
function externalName(p) {
  const seg = p.split('/');
  if (!seg[0].includes('.')) return `std/${p}`;
  return seg.slice(0, seg[0] === 'gopkg.in' || seg[0] === 'go.yaml.in' ? 2 : 3).join('/');
}
