// Which of several methods a C# call means: what the arguments suit, what the type parameters are, which one is
// the better choice, and whether it is an extension. As the language has it, as far as the types are known.
import { field } from '../parse.js';
import { extensionsOf } from './csharp-library.js';
import { SKIP } from './walk.js';
import { awaited, canBeGiven, conversion, defOf, isInterface, maybe, plain, same, simple, surely, withoutTask } from './csharp-types.js'; // prettier-ignore
import { bindings, elementOf, fullName, parametersOf, put, resultOf, selfOf, spaceOf, staticOf } from './csharp-names.js';
import { Walker } from './csharp-declare.js';

/** What is read of a chain with `?.` in it may be null. */
export const asRead = (n, type) => (n.isMaybe && type.x !== 'void' ? maybe(type) : type);

/** $"{a}" is made for what takes it apart, then it is a string, and then something to be formatted later. */
function closerToPattern(x, y) {
  const [p, q] = [x, y].map((t) => Boolean(t.d?.isPattern) || /InterpolatedStringHandler$/.test(t.x || ''));
  if (p !== q) return p ? 1 : -1;
  const [first, second] = [x, y].map((t) => /^I?Formattable(String)?$/.test(t.x || ''));
  return first !== second && (first ? y : x).x === 'string' ? (first ? -1 : 1) : 0;
}

/** The part of the second pass that has to do with calls. */
export class Caller extends Walker {
  invocation_expression(n) {
    const fn = field(n, 'function');
    const list = field(n, 'arguments');
    if (fn.t === 'identifier' && this.text(fn) === 'nameof' && this.local('nameof') === undefined)
      return (this.nameof(list), simple('string'));
    const called =
      fn.t === 'member_access_expression'
        ? this.dotted(fn, true)
        : fn.t === 'member_binding_expression'
          ? this.access(this.bound, field(fn, 'name'), true)
          : this.go(fn, null, true);
    const args = this.args(list, true);
    const v = this.call(called, args);
    this.late(args);
    return v;
  }
  /** Names in nameof(...) are looked at, not used; still they say what is meant. */
  nameof(list) {
    for (const a of list.k) this.ex(a.k.at(-1));
  }
  /** What a call gives, with the arrow for the method. */
  call(called, args) {
    if (!called) return null;
    if (called.fn) {
      // A function inside a function.
      this.lateFor(args, called.fn.params, new Map());
      return called.fn.type();
    }
    const { at, on = null } = called;
    if (called.group) {
      // Of a type one can call what is static, and of a value what is not.
      const group = called.on && !called.either ? called.group.filter((x) => Boolean(x.m.isStatic) === Boolean(called.isType_)) : called.group; // prettier-ignore
      const hit = this.pick(group, args, called.args);
      if (hit && called.either) this.note(called.either.at, hit.m.isStatic ? called.either.type : called.either.member);
      if (hit) return this.called(at, hit, args, called.args);
      if (!this.isDoubtful && on && !called.isType_) {
        // Perhaps the one that is meant is an extension.
        const more = this.extension(on, at, args, called.args);
        if (more) return more.type;
      }
      return this.inCommon(group, args, called.args);
    }
    if (called.outside) return called.isType_ ? null : (this.extension(called.outside, at, args, called.args)?.type ?? null);
    if (called.lost) return this.extension(null, at, args, called.args)?.type ?? null;
    if (called.ns !== undefined || called.isType) return null;
    // A delegate that is called.
    const params = parametersOf(called);
    if (params) this.lateFor(args, params.map((type) => ({ type: () => type })), new Map()); // prettier-ignore
    return resultOf(called);
  }
  /** What a call gives when it is not known which of several methods it is, but all of them give the same. */
  inCommon(group, args, given) {
    const fit = group.filter((x) => this.fits(x, args, given));
    const all = (fit.length ? fit : group).map((x) => {
      const known = bindings(x.on);
      if (given?.length === x.m.generic.length) x.m.generic.forEach((g, i) => known.set(g, given[i]));
      else if (x.m.generic.length) return null;
      return put(x.m.type(), known);
    });
    return all.length && all.every((t) => t && same(t, all[0])) ? all[0] : null;
  }
  called(at, hit, args, given) {
    // An extension that calls what the type has itself by the same name: static void Add(this List<T> it) => it.Add()
    const isItself = args[0]?.isSelf && hit.m.sym === this.from;
    if (!isItself) this.note(at, hit.m.sym);
    const known = hit.known || bindings(hit.on);
    if (!hit.known) hit.m.generic.forEach((g, i) => known.set(g, given?.[i]));
    const { params } = hit.m;
    this.lateFor(args, params, known, hit.m.generic);
    return put(hit.m.type(), known);
  }
  /** An extension method: void Run(this IJob job). The nearest namespace that has one that suits decides. */
  extension(type, at, args, given) {
    const { program } = this;
    const name = this.text(at);
    // Whatever stands before the dot, it is an object. But it may have a method of that name itself.
    if (!type && program.isMember(name)) return null;
    const near = (this.f.cs.extensions ||= new Map());
    if (!near.has(name))
      near.set(
        name,
        (program.extensions.get(name) || []).filter((m) => program.reaches(this.f, m.file)),
      );
    let own = near
      .get(name)
      .filter((m) => program.isOpenTo(this.ctx, m) && program.isOpenTo(this.ctx, { ...m.of, of: m.of.outer }));
    if (own.some((m) => !program.isLoose(m.file))) own = own.filter((m) => !program.isLoose(m.file));
    const self = { type, isSelf: true };
    const all = [self, ...args];
    let mayBe = false;
    for (let c = this.ctx; c; c = c.up) {
      if (c.space === undefined) continue;
      const { spaces, statics } = this.saidAt(c);
      const here = own.filter((m) => spaceOf(m.of) === c.space);
      const said = own.filter((m) => !here.includes(m) && (spaces.has(spaceOf(m.of)) || statics.has(m.of)));
      for (const [mine, theirs] of [
        [here, [c.space]],
        [said, [...spaces]],
      ]) {
        const outside = type ? theirs.flatMap((s) => extensionsOf(s, name)) : [];
        const hits = [...mine, ...outside].filter((m) => this.suits(m, type)).map((m) => ({ m, on: selfOf(m.of) }));
        if (!hits.length) continue;
        mayBe = true;
        let hit = this.pick(hits, all, given);
        if (!hit && hits.length > 1) {
          // The same file may be a part of several projects.
          const mineOnly = hits.filter((x) => x.m.file.project === this.f.project);
          if (mineOnly.length < hits.length) hit = this.pick(mineOnly, all, given);
        }
        if (hit) return { type: this.called(at, hit, all, given) };
        if (this.isDoubtful) return { type: this.inCommon(hits, all, given) };
      }
    }
    // Read as an attempt only: no such thing can be called on it.
    if (this.isDry && !mayBe && type && this.isKnownInFull(type)) this.hasFailed = true;
    return null;
  }
  /** What the `using` lines of a file or a namespace bring in. */
  saidAt(c) {
    c.spaces ||= new Set(c.says.flatMap((x) => x.usings.map((u) => fullName(this.program, u, c.space))));
    c.statics ||= new Set(c.says.flatMap((x) => x.statics.map((s) => staticOf(this.program, s, this.ctx)?.d)));
    return c;
  }
  /** Fill in what type parameters stand for, going by one thing that was given. */
  learnFrom(wanted, type, known) {
    infer(wanted, type, known, [...known.keys()], this);
  }
  /** May something of this type be the `this` of an extension? */
  suits(m, type) {
    const wanted = m.params[0].type();
    if (!type)
      return wanted?.x === 'object' || this.program.isOnly(m) || Boolean(wanted?.p && !m.limits.get(wanted.p)?.().length);
    if (wanted?.p && m.generic.includes(wanted.p)) {
      const limits = m.limits.get(wanted.p)?.() || [];
      const it = wanted.maybe ? surely(type) : type;
      const self = new Map([[wanted.p, it]]);
      return this.isFor(it, wanted.p, m.limits) && limits.every((l) => l.p || conversion(it, put(l, self), this) !== 0);
    }
    const c = conversion(type, put(wanted, new Map(m.generic.map((g) => [g, null]))), this);
    // Only of what is known in full can it be said that it does not suit; of the rest it is not likely.
    const isVague = type.p ? !this.limitsOf(type.p).length : !defOf(type);
    // Of two names from elsewhere, one is hardly the other where any class may have a method like that: Add.
    if (c === null && isVague && type.x && wanted?.x && type.x !== wanted.x && this.program.isMember(m.name)) return false;
    return c === null ? !(wanted?.x && isVague && isInterface(wanted)) : c !== 0;
  }
  /** where T : struct, where T : class */
  isFor(type, p, limits) {
    if (!canBeGiven(type, limits?.structs?.has(p), limits?.free?.has(p))) return false;
    return !limits?.classes?.has(p) || !(type.maybe || /^(struct|enum)$/.test(defOf(type)?.kind));
  }

  /** The arguments of a call. Functions among them wait until it is known what they are for: see `late`. */
  args(list, canWait = false) {
    const out = [];
    for (const a of list?.k || []) {
      if (a.t !== 'argument' && a.t !== 'attribute_argument') continue;
      let node = a.k.filter((k) => !SKIP.has(k.t) || /literal/.test(k.t)).at(-1);
      while (node?.t === 'postfix_unary_expression' && this.text(node).endsWith('!')) [node] = node.k;
      const inner = node?.t === 'parenthesized_expression' && node.k.find((k) => /^(lambda_expression|anonymous_method_expression)$/.test(k.t)); // prettier-ignore
      if (inner) node = inner; // f((x => x))
      const name = field(a, 'name');
      const how = /^(ref|out|in)\s/.exec(name && name !== node ? this.f.src.slice(name.e + 1, a.e).trimStart() : this.f.src.slice(a.s, a.e))?.[1]; // prettier-ignore
      const arg = { node, name: name && name !== node ? this.text(name) : null, type: null, how };
      if (!node) continue;
      if (canWait && /^(lambda_expression|anonymous_method_expression)$/.test(node.t)) arg.isFunction = arg.isWaiting = true;
      else if (canWait && node.t === 'collection_expression') arg.isList = arg.isWaiting = true;
      else if (canWait && /^(implicit_object_creation_expression|default_expression)$/.test(node.t) && !field(node, 'type'))
        arg.isAny = arg.isWaiting = true; // new() and default are of whatever type is wanted
      else if (canWait && node.t === 'declaration_expression' && field(node, 'type')?.t === 'implicit_type') arg.isWaiting = true;
      else if (node.t === 'null_literal') arg.type = simple('null');
      else {
        const v = this.go(node);
        if (v?.group) Object.assign(arg, { group: v, isWaiting: true });
        else if (v?.fn)
          Object.assign(arg, { group: { group: [{ m: { name: '', ...v.fn }, on: simple('object') }], at: node }, isWaiting: true }); // prettier-ignore
        else if (v?.outside && !v.isType && this.program.extensions.has(v.name))
          Object.assign(arg, { group: { group: [], at: v.at, on: v.outside, args: v.args }, isWaiting: true });
        else arg.type = v && v.ns === undefined && !v.isType ? asRead(node, v) : null;
      }
      out.push(arg);
    }
    return out;
  }
  /** Read the arguments that waited, now that the parameters are known. */
  lateFor(args, params, known, generic = []) {
    const paramOf = (a, i) => (a.name ? params.find((p) => p.name === a.name) : params[Math.min(i, params.length - 1)]);
    const typeFor = (a, i) => {
      const p = paramOf(a, i);
      const type = p?.type();
      const one = p?.isOpen && i >= params.length - 1 ? oneOf(type) : null;
      return one &&
        a.type?.x !== type.x &&
        !(a.isList && args.length <= params.length && this.suitsList(a, put(type, known)) !== 0)
        ? one
        : type;
    };
    args.forEach((a, i) => a.type && infer(typeFor(a, i), a.type, known, generic, this));
    args.forEach((a, i) => {
      if (!a.isWaiting) return;
      a.isWaiting = false;
      const type = typeFor(a, i);
      a.type = a.group ? this.grouped(a.group, put(type, known)) : this.ex(a.node, put(type, known));
      if (a.isFunction || a.group) infer(resultOf(type), a.type, known, generic, this);
      else if (a.type) infer(type, a.type, known, generic, this);
    });
  }
  late(args) {
    for (const a of args) {
      if (!a.isWaiting) continue;
      a.isWaiting = false;
      if (a.group) this.grouped(a.group, null);
      else this.ex(a.node);
    }
  }
  /** Methods given to something that takes a function: what does it return? */
  grouped({ group, at, on, args }, wanted) {
    const hit = this.pickFor(args ? group.filter((x) => x.m.generic.length === args.length) : group, wanted, args);
    const takes = parametersOf(wanted);
    if (takes && on && !(hit && isFor(hit.m, takes))) {
      // An extension may be given as well.
      const more = this.extension(on, at, takes.map((type) => ({ type })), args); // prettier-ignore
      if (more) return more.type;
    }
    if (!hit) return null;
    this.note(at, hit.m.sym);
    return put(hit.m.type(), hit.known || bindings(hit.on));
  }
  /** Of several methods the one that such a function can be made of. */
  pickFor(group, wanted, given = null) {
    const takes = parametersOf(wanted);
    if (!takes) return group.length === 1 ? { ...group[0], known: null } : null;
    const as = (x) => x && { ...x, known: this.knownFor(x.m, x.on, takes, given) };
    const fit = group.filter((x) => isFor(x.m, takes));
    if (fit.length < 2) return as(fit[0] || (group.length === 1 ? group[0] : null));
    return this.pick(
      fit,
      takes.map((type) => ({ type })),
      given,
    );
  }
  /** What the type parameters of a method are that is given for a function: Pair<A, B>(A a, B b) for a Func<int, string, T>. */
  knownFor(m, on, takes, given) {
    const known = bindings(on);
    m.generic.forEach((g, i) => known.set(g, given?.[i] || null));
    if (!given) takes.forEach((t, i) => m.params[i] && infer(m.params[i].type(), t, known, m.generic, this));
    return known;
  }

  /** Of several methods with one name, the one that these arguments are for. */
  pick(hits, args, given = null) {
    let fit = [];
    for (const x of hits) {
      const how = this.fits(x, args, given);
      if (how) fit.push({ ...x, ...how });
    }
    this.isDoubtful = fit.length > 0;
    if (fit.some((x) => x.m.priority)) fit = foremost(fit);
    const suits = (x, isSure) => args.every((a, i) => !a.isFunction || (isSure && !this.returnsFor(a, x, i, true)) || this.returnsFor(a, x, i) !== 0); // prettier-ignore
    if (fit.length > 1) fit = fit.filter((x) => suits(x, false));
    // Of one alone it matters only where an extension of that name may be meant, and only what is known for sure.
    else if (fit.length && this.program.extensions.has(fit[0].m.name) && !suits(fit[0], true)) {
      fit = [];
      this.isDoubtful = false;
    }
    if (this.isDry && this.isDoubtful && !fit.length) this.hasFailed = true;
    // One of a class comes before all that are further up, if it suits at all.
    const sure = fit.filter((x) => !x.scores.includes(null));
    const least = Math.min(...sure.map((x) => x.depth ?? 0));
    if (sure.length) fit = fit.filter((x) => (x.depth ?? 0) <= least);
    if (fit.length < 2) return fit[0] || null;
    fit = fit.filter((x) => this.learnt(x, args));
    const best = fit.filter((a) => fit.every((b) => a === b || this.isBetter(a, b, args)));
    return best.length === 1 ? best[0] : null;
  }
  /** Learn type parameters from what functions return. False if a function then no longer suits. */
  learnt(x, args) {
    if (![...x.known.values()].includes(null)) return true;
    let isMore = false;
    for (const [i, a] of args.entries()) {
      const wanted = (a.isFunction || a.group) && x.raw[i] && resultOf(x.raw[i]);
      if (!wanted) continue;
      const hit = a.group && this.pickFor(a.group.group, x.types[i]);
      let gives = a.group ? hit && put(hit.m.type(), hit.known || bindings(hit.on)) : this.returnsFor(a, x, i, true);
      if (!gives) {
        // Of () => { throw e; } nothing can be learnt.
        if (a.isFunction && isNeverDone(bodyOf(a.node)) && x.m.generic.some((g) => !x.known.get(g) && mentions(wanted, g) && !args.some((o) => o !== a && mayTell(o, x.raw[args.indexOf(o)], g)))) return false; // prettier-ignore
        continue;
      }
      if (a.isFunction && this.isAsync(a.node)) gives = simple(wanted.x || 'Task', gives.x === 'void' ? [] : [gives]);
      if (gives.x === 'void') continue;
      learn(wanted, gives, (p, t) => !x.known.get(p) && x.m.generic.includes(p) && (isMore = x.known.set(p, t)), this);
    }
    if (!isMore) return true;
    x.types = x.raw.map((t) => put(t, x.known));
    x.scores = args.map((a, i) => (a.isFunction && this.returnsFor(a, x, i) === 0 ? 0 : this.suited(a, x.types[i], x.raw[i], x.m.generic, x.known))); // prettier-ignore
    return !x.scores.includes(0) && this.isWithin(x.m, x.known);
  }
  /** Is one method the better choice? As the language has it: by every argument, then by how it is written. */
  isBetter(a, b, args) {
    // What is nearer goes first, as soon as it is known to suit.
    const further = (a.depth ?? 0) - (b.depth ?? 0);
    if (further > 0) return false;
    if (further < 0) return a.scores.every((s, i) => s !== null || (a.types[i] && b.types[i] && same(a.types[i], b.types[i])));
    let isAhead = false;
    for (const i of args.keys()) {
      const c = this.closer(args[i], a, b, i);
      if (c === null || c < 0) return false;
      isAhead ||= c > 0;
    }
    if (isAhead) return true;
    // f(params ReadOnlySpan<T>) before f(params T[])
    const [open, other] = [a, b].map((x) => (x.isOpen ? x.m.params.at(-1).type() : null));
    if (open && other && spanned(open) !== spanned(other)) return spanned(open) > spanned(other);
    // From here on it goes as the compiler does it, which is not quite as the language is described.
    const used = (x) => (x.isOpen ? Math.max(args.length, x.m.params.length - 1) : x.m.params.length);
    const [m, n] = [used(a), used(b)];
    if (m !== n || !args.every((_, i) => same(a.types[i], b.types[i]))) {
      if (m === n) return false;
      return a.isOpen === b.isOpen ? m === args.length : !a.isOpen;
    }
    if (Boolean(a.m.generic.length) !== Boolean(b.m.generic.length)) return !a.m.generic.length;
    if (a.isOpen !== b.isOpen) return !a.isOpen;
    if (a.m.params.length !== b.m.params.length) return a.m.params.length > b.m.params.length;
    // f(List<T>) before f(T)
    const all = a.raw.map((t, i) => narrower(t, b.raw[i]));
    return all.some((c) => c > 0) && !all.some((c) => c < 0);
  }
  /** 1 when an argument suits the first method better, -1 the second, 0 neither, null when that is not known. */
  closer(arg, a, b, i) {
    const [x, y] = [a.types[i], b.types[i]];
    if (x && y && same(x, y)) return 0;
    if (arg.isFunction || arg.group) return this.closerToFunction(arg, a, b, i);
    if ((arg.isList || arg.isAny) && x && y) {
      if (arg.isList && spanned(x) !== spanned(y)) return spanned(x) > spanned(y) ? 1 : -1;
      return this.narrowerOf(x, y);
    }
    if (arg.type) return this.closerToType(arg.type, a, b, i);
    // f<T>(T) is made for it, whatever it is, and f(object) is not, unless it is no more than an object.
    if (isOwn(a, i) && !x && y?.x === 'object') return 1;
    return isOwn(b, i) && !y && x?.x === 'object' ? -1 : null;
  }
  /** 1 when the first of two types can be given for the second and not the other way round, -1 when it is the second. */
  narrowerOf(x, y) {
    const [there, back] = [conversion(x, y, this), conversion(y, x, this)];
    return there === null || back === null ? null : there && !back ? 1 : back && !there ? -1 : 0;
  }
  closerToFunction(arg, a, b, i) {
    const [x, y] = [a.types[i], b.types[i]];
    if (isOwn(a, i) !== isOwn(b, i)) {
      // For f<T>(T) it is a Func<int, int>, and that comes before a Delegate, which takes any function.
      const [own, other] = isOwn(a, i) ? [1, y] : [-1, x];
      return ANY_FUNCTION.has(other?.x) ? own : -own;
    }
    const [p, q] = [parametersOf(x), parametersOf(y)];
    // Action before Delegate or object, which take any function.
    if (x && y && Boolean(p) !== Boolean(q) && ANY_FUNCTION.has((p ? y : x).x)) return p ? 1 : -1;
    const isAlike = (t, k) => (t || a.raw[i]) && (t === q[k] || (t && q[k] && same(t, q[k])));
    return p && q && p.length === q.length && p.every(isAlike) ? this.closerToResult(arg, a, b, i) : null;
  }
  /** Two methods take a function of the same parameters: which one wants what it returns? */
  closerToResult(arg, a, b, i) {
    let [r, t] = [a, b].map((one) => resultOf(one.types[i]));
    // Func<int> before Action, when it can be both.
    const [m, n] = [a, b].map((one) => resultOf(one.raw[i]));
    const [isVoid, isOther] = [m?.x === 'void', n?.x === 'void'];
    if (isVoid !== isOther && m && n) return this.isSureOf(arg, a, i, isVoid ? t : r) ? (isVoid ? -1 : 1) : null;
    if (isVoid || (r && t && same(r, t))) return 0;
    const gives = arg.isFunction ? this.returnsFor(arg, a, i, true) : null;
    if (!gives || !r || !t) return null;
    if (this.isAsync(arg.node)) [r, t] = [withoutTask(r), withoutTask(t)];
    if (r && same(gives, r)) return 1;
    if (t && same(gives, t)) return -1;
    return this.narrowerOf(r, t);
  }
  /** What is called in () => f() may give nothing, or something else than is asked for. */
  isSureOf(arg, x, i, result) {
    if (!arg.isFunction || !/^(invocation|conditional_access|await)/.test(bodyOf(arg.node)?.t)) return true;
    const known = this.returnsFor(arg, x, i, true);
    return known && (!result || known.x === 'void' || this.isAsync(arg.node) || conversion(known, result, this));
  }
  closerToType(type, a, b, i) {
    const [x, y] = [a.types[i], b.types[i]];
    const exact = () => (same(type, x) ? 1 : same(type, y) ? -1 : 0);
    // Nothing suits a number better than a number, whatever the other method takes.
    if (x && y && !type.isPattern && isWhole(type) && isWhole(x) && isWhole(y) && exact()) return exact();
    if (!x || !y || a.scores[i] === null || b.scores[i] === null) return null;
    const found = (type.isPattern && closerToPattern(x, y)) || exact();
    if (found) return found;
    const c = this.narrowerOf(x, y);
    if (c !== 0) return c;
    // sbyte before byte, int before uint, as the language has it for numbers that are not converted to each other.
    if (conversion(x, y, this)) return 0;
    return SIGNED.get(x.x)?.includes(y.x) ? 1 : SIGNED.get(y.x)?.includes(x.x) ? -1 : 0;
  }
  /**
   * What a function returns when it is given what a method would give it: 0 if that does not suit the method, null if it
   * is not known. The function is read for that without leaving any arrows.
   */
  returnsFor(arg, x, i, asType = false) {
    const wanted = x.types[i];
    const takes = parametersOf(wanted);
    if (!takes || takes.includes(null)) return null;
    arg.tried ||= [];
    let known = arg.tried.find((t) => t.takes.length === takes.length && t.takes.every((p, k) => same(p, takes[k])));
    if (!known) {
      if ((this.trying || 0) > 3) return null; // functions in functions in functions
      this.trying = (this.trying || 0) + 1;
      const old = this.isDoubtful;
      const { hasFailed } = this;
      this.hasFailed = false;
      const body = bodyOf(arg.node);
      let gives;
      try {
        gives = this.dry(() => this.functionOf(arg.node, simple('Func', [...takes, null])));
      } finally {
        this.trying--;
        this.isDoubtful = old;
      }
      const fails = this.hasFailed;
      this.hasFailed = hasFailed;
      if (this.isAsync(arg.node)) gives = body?.t !== 'block' || returnsValue(body) ? withoutTask(gives) : simple('void');
      arg.tried.push((known = { takes, gives, fails }));
    }
    const { gives } = known;
    if (known.fails) return asType ? null : 0;
    if (asType || !gives) return gives;
    const result = this.isAsync(arg.node) ? awaited(resultOf(wanted)) : resultOf(wanted);
    const isBlock = bodyOf(arg.node)?.t === 'block';
    if (gives.x === 'void' && this.isAsync(arg.node) && resultOf(x.raw[i])?.p) return null;
    if (gives.x === 'void') return isBlock || result?.x === 'void' || !(result || resultOf(x.raw[i])) ? null : 0;
    return result && result.x !== 'void' && conversion(gives, result, this) === 0 ? 0 : null;
  }
  /** How well arguments suit a method: for each of them see conversion(); or null if they do not. */
  fits({ m, on }, args, given) {
    const { params, generic } = m;
    if (given && generic.length !== given.length && m.own !== given.length) return null;
    const open = params.at(-1)?.isOpen;
    if (args.length > params.length && !open) return null;
    const at = args.map((a, i) => (a.name ? params.findIndex((p) => p.name === a.name) : Math.min(i, params.length - 1)));
    if (at.includes(-1)) return on.d ? null : this.unknownFit(args, m);
    // f(ref x) is for f(ref T it), and f(x) is not.
    const isForText = (a, p) =>
      a.type?.isPattern && (p.type()?.d?.isPattern || /InterpolatedStringHandler$/.test(p.type()?.x || '')); // $"{a}" for a `ref` one
    if (args.some((a, i) => !a.isSelf && !isGivenAs(a.how, params[at[i]], m) && !isForText(a, params[at[i]]))) return null;
    const taken = new Set(at);
    if (!params.every((p, i) => taken.has(i) || p.isOptional || p.isOpen)) return null;
    let isOpen = open && args.length < params.length;
    const known = bindings(on);
    const unknown = new Map([...known, ...generic.map((g) => [g, null])]);
    const raw = at.map((k, i) => {
      const type = params[k].type();
      const one = params[k].isOpen ? oneOf(type) : null;
      if (!one) return type;
      const { type: own } = args[i];
      if (
        args.length === params.length &&
        ((args[i].isList && this.suitsList(args[i], put(type, unknown)) !== 0) ||
          own?.x === 'null' ||
          (own && conversion(own, put(type, unknown), this) !== 0))
      )
        return type;
      isOpen = true;
      return one;
    });
    if (given && m.isBlock && given.length < generic.length) {
      // Those of the block are known by what stands before the dot.
      const first = generic.length - given.length;
      if (!this.inferred({ ...m, generic: generic.slice(0, first) }, args, raw, known)) return null;
      given.forEach((t, i) => known.set(generic[first + i], t));
    } else if (given) {
      generic.forEach((g, i) => known.set(g, given[i]));
      if (!this.isWithin(m, known)) return null;
    } else if (generic.length && !this.inferred(m, args, raw, known)) return null;
    const types = raw.map((t) => put(t, known));
    const scores = args.map((a, i) => this.suited(a, types[i], raw[i], generic, known));
    return scores.includes(0) ? null : { scores, types, raw, known, isOpen: Boolean(isOpen) };
  }
  /** Of what .NET has the names of parameters are not known. */
  unknownFit(args, m) {
    const nothing = args.map(() => null);
    const known = new Map(m.generic.map((g) => [g, null]));
    return { scores: nothing, types: nothing, raw: nothing, known, isOpen: false };
  }
  suited(a, type, raw, generic, known) {
    // () => 1 is a Func<int> where nothing else is asked for.
    if (a.isFunction)
      return raw?.p && generic.includes(raw.p) ? (isTyped(a.node) ? 1 : 0) : this.takesFunction(type || null, a.node);
    if (a.group) return a.group.group.length ? this.suitsGroup(a.group.group, type, raw) : null;
    if (a.isList) return raw?.p && generic.includes(raw.p) ? 0 : this.suitsList(a, type);
    if (a.isAny && type) return 2;
    if (raw?.p && generic.includes(raw.p) && !known.get(raw.p)) return a.type ? 2 : null;
    if (!a.type) return null;
    // Task<T> is made for any Task<...>, also where it is not known of what.
    const isMadeFor = raw?.args?.length && same(raw, a.type, false) && raw.args.every((t, i) => t?.p && generic.includes(t.p) && raw.args.findIndex((o) => o?.p === t.p) === i); // prettier-ignore
    return isMadeFor && raw.args.length === a.type.args?.length ? 3 : conversion(a.type, type, this);
  }
  /** [a, b] */
  suitsList(a, type) {
    if (!type) return null;
    const of = type.x === 'string' ? null : elementOf(type, this.program);
    if (!of) return type.d || type.args?.length === 1 ? null : 0;
    return this.listed(a).some((t) => conversion(t, of, this) === 0) ? 0 : 2;
  }
  /** Can one of several methods be given where a type is wanted? */
  suitsGroup(group, type, raw) {
    const takes = parametersOf(type);
    if (!takes) return type && defOf(type) && !/^(Delegate|MulticastDelegate|Expression)$/.test(type.x) ? 0 : null;
    const result = resultOf(type);
    const isTaking = ({ m, on }) => {
      const known = bindings(on);
      return isFor(m, takes) && (m.generic.length > 0 || !m.params.some((p, i) => takes[i] && !p.isOpen && conversion(takes[i], put(p.type(), known), this) === 0)); // prettier-ignore
    };
    const isFit = ({ m, on }) => {
      if (!isTaking({ m, on })) return false;
      if (m.generic.length) return true;
      const known = bindings(on);
      const gives = put(m.type(), known);
      if (gives?.x === 'void' && resultOf(raw) && resultOf(raw).x !== 'void') return false;
      if (!result || !gives) return true;
      return result.x === 'void' || (gives.x !== 'void' && conversion(gives, result, this) !== 0);
    };
    // An extension of the name may do as well.
    if (group.some(isFit)) return null;
    return !group.some(isTaking) && this.program.extensions.has(group[0].m.name) ? null : 0;
  }
  /** Find the type parameters of a method from its arguments. False if they do not go together. */
  inferred(m, args, raw, known) {
    const { generic, params } = m;
    // f<T>(T? it) where T is a struct is for nothing that is not nullable.
    if (args.some((a, i) => raw[i]?.p && raw[i].maybe && a.type && !a.type.maybe && a.type.x !== 'null')) return false;
    for (const g of generic) {
      if (!params.some((p) => mentions(p.type(), g))) return false;
      const all = [];
      const exact = []; // Task<T> given a Task<int> leaves no choice
      args.forEach((a, i) => a.type && learn(raw[i], a.type, (p, t, isExact) => p === g && (isExact ? exact : all).push(t), this)); // prettier-ignore
      args.forEach((a, i) => {
        if (!a.isList || !mentions(raw[i], g)) return;
        const wanted = elementOf(raw[i], this.program);
        for (const type of this.listed(a)) learn(wanted, type, (p, t) => p === g && all.push(t), this);
      });
      // (string name) => ... tells by itself what it takes.
      args.forEach((a, i) => a.isFunction && hasTypes(a.node) && this.typesOf(a.node).forEach((t, k) => learn(parametersOf(raw[i])?.[k], t, (p, x) => p === g && exact.push(x), this))); // prettier-ignore
      if (exact.some((t) => !same(t, exact[0]) && isWhole(t) && isWhole(exact[0]))) return false;
      if (exact.length) all.splice(0, all.length, ...(all.some((t) => conversion(t, exact[0], this) === 0) ? [] : [exact[0]]));
      if (exact.length && !all.length) return false;
      if (!all.length) {
        if (!args.some((a, i) => mayTell(a, raw[i], g))) return false;
        known.set(g, null);
        continue;
      }
      // The one that all others can be given for.
      const best = all.find((t) => all.every((o) => o === t || same(o, t) || conversion(o, t, this)));
      if (!best && !all.some((t) => all.some((o) => conversion(o, t, this) === null))) return false;
      known.set(g, plain(best) || null);
    }
    return this.isWithin(m, known);
  }
  /** The types of what stands in [a, b, ..more], as far as they are known before it is known what is wanted. */
  listed(arg) {
    if ((this.trying || 0) > 3) return []; // lists in calls in lists
    if (arg.parts) return arg.parts;
    this.trying = (this.trying || 0) + 1;
    arg.parts = this.dry(() =>
      arg.node.k.map((k) => {
        const inner = /^(collection_element|argument)$/.test(k.t) ? k.k[0] : k;
        if (/^(implicit_object_creation|default|lambda|collection|anonymous_method)_expression$/.test(inner?.t)) return null;
        const isMore = inner?.t === 'range_expression' && !this.f.src.slice(inner.s).search(/\.\./);
        return isMore ? elementOf(this.ex(inner.k[0]), this.program) : this.ex(inner);
      }),
    ).filter(Boolean);
    this.trying--;
    return arg.parts;
  }
  /** Is what stands for the type parameters within their limits? */
  isWithin({ generic, limits }, known) {
    return generic.every((g) => {
      const type = known.get(g);
      const suits = (l) => conversion(type, l, this) !== 0 && !(type.maybe && isInterface(l));
      return !type || (this.isFor(type, g, limits) && (limits?.get(g)?.() || []).every((l) => suits(put(l, known))));
    });
  }
  /** The type of `var f = (int a) => a`: Func<int, int>. */
  naturally(node, gives) {
    if (!isTyped(node) || !gives) return null;
    const takes = node.t === 'lambda_expression' || field(node, 'parameters') ? this.typesOf(node) : [];
    if (takes.includes(null)) return null;
    return gives.x === 'void' ? simple('Action', takes) : simple('Func', [...takes, plain(gives)]);
  }
  /** What the parameters of a function are said to be. */
  typesOf(node) {
    return this.dry(() => field(node, 'parameters').k.map((p) => (field(p, 'type') ? this.type_(field(p, 'type')) : null)));
  }
  takesFunction(type, node) {
    if (!type) return null;
    const params = parametersOf(type);
    if (!params) return /^(Delegate|MulticastDelegate|LambdaExpression)$/.test(type.x || '') ? 2 : defOf(type) || isInterface(type) ? 0 : null; // prettier-ignore
    const list = field(node, 'parameters');
    if (!list) return 2;
    const count = list.t === 'implicit_parameter' ? 1 : list.k.length;
    if (count !== params.length) return 0;
    // (string s) => ... takes strings and nothing else.
    if (hasTypes(node) && this.typesOf(node).some((t, i) => t && params[i] && !same(t, params[i]) && conversion(t, params[i], this) === 0)) return 0; // prettier-ignore
    const body = bodyOf(node);
    // An async function that is done without a value gives a Task.
    const result = this.isAsync(node) ? awaited(resultOf(type)) : resultOf(type);
    const isAction = result?.x === 'void';
    if (body?.t === 'block') return returnsValue(body) === isAction && !(isNeverDone(body) && !isAction) ? 0 : 2;
    return isAction && !/^(invocation|assignment|object_creation|await|postfix_unary|prefix_unary|conditional_access|throw)_expression$/.test(body?.t) ? 0 : 2; // prettier-ignore
  }
}

const isFunction = (n) => n?.t === 'lambda_expression' || n?.t === 'anonymous_method_expression';
/** What a function does: in `delegate (int a) { }` the block is not called its body. */
export const bodyOf = (n) => field(n, 'body') || n.k.at(-1);
/** What `params` takes one of: T for T[], ReadOnlySpan<T>, IEnumerable<T> and the like. */
const oneOf = (type) => (type?.args?.length === 1 ? type.args[0] : null);
const spanned = (type) => (type.x === 'ReadOnlySpan' ? 2 : type.x === 'Span' ? 1 : 0);
/** Has a method as many parameters as a function that is asked for is given? */
const isFor = (m, takes) => m.params.filter((p) => !p.isOpen).length <= takes.length && (m.params.length >= takes.length || Boolean(m.params.at(-1)?.isOpen)); // prettier-ignore
/** Is the type of a function known by itself? (int a) => a, () => 1 */
const isTyped = (n) => (field(n, 'parameters') ? field(n, 'parameters').t !== 'implicit_parameter' && field(n, 'parameters').k.every((k) => field(k, 'type')) : n.t !== 'lambda_expression'); // prettier-ignore
/** Does a block return something, not counting the functions inside it? */
export function returnsValue(n) {
  return n.k.some((k) =>
    k.t === 'return_statement' ? k.k.length > 0 : !/lambda|local_function|anonymous_method/.test(k.t) && returnsValue(k),
  );
}
/** Does a block never come to its end? () => { throw new Error(); } can be given for any function. */
export function isNeverDone(n) {
  if (n.t === 'throw_expression') return true;
  if (returnsValue(n)) return false;
  const last = n.k.at(-1);
  if (last?.t === 'throw_statement') return true;
  return last?.t === 'while_statement' && field(last, 'condition')?.t === 'boolean_literal' && !hasBreak(last);
}
const hasBreak = (n) =>
  n.k.some((k) => k.t === 'break_statement' || (!/lambda|^(while|for|foreach|do|switch)_/.test(k.t) && hasBreak(k)));
const SIGNED = new Map(
  Object.entries({
    sbyte: ['byte', 'ushort', 'uint', 'ulong'],
    short: ['ushort', 'uint', 'ulong'],
    int: ['uint', 'ulong'],
    long: ['ulong'],
  }),
);
/** Is a type parameter in a type? */
const mentions = (type, p) => Boolean(type) && (type.p === p || (type.args || []).some((a) => mentions(a, p)));
const isWhole = (type) => Boolean(type) && (type.args || []).every(isWhole);
/** May an argument whose type is not known in full tell what a type parameter is? A function tells it by what it returns. */
function mayTell(arg, type, p) {
  if (arg.isAny) return false; // f(default) says nothing
  if (arg.isFunction || arg.group)
    return parametersOf(type) ? mentions(resultOf(type), p) || hasTypes(arg.node) : mentions(type, p);
  return !isWhole(arg.type) && mentions(type, p);
}
/** (int a) => a */
const hasTypes = (n) => isFunction(n) && (field(n, 'parameters')?.k || []).some((k) => field(k, 'type'));
/** 1 if the first of two types says more than the second, as List<int> does than List<T>; -1 if less. */
function narrower(a, b) {
  if (!a || !b || (a.p && b.p)) return 0;
  if (a.p || b.p) return b.p ? 1 : -1;
  const all = (a.args || []).map((x, i) => narrower(x, b.args?.[i]));
  return all.some((c) => c < 0) ? (all.some((c) => c > 0) ? 0 : -1) : all.some((c) => c > 0) ? 1 : 0;
}
/** f(ref x) is for f(ref T it), and f(x) is not; f(ref readonly T it) takes all, and `in x` is for nothing that has no `in`. */
function isGivenAs(how, p, m) {
  if (p.isIn) return how !== 'out';
  if (how === 'in') return !m.file?.path;
  return (how === 'ref' || how === 'out') === Boolean(p.isRef);
}
/** Of what one class has, only those count that go first: [OverloadResolutionPriority(1)]. */
function foremost(fit) {
  const most = new Map();
  for (const { m } of fit) most.set(m.of, Math.max(most.get(m.of) ?? -Infinity, m.priority || 0));
  return fit.filter(({ m }) => (m.priority || 0) === most.get(m.of));
}
/** f<T>(T it) */
const isOwn = (x, i) => Boolean(x.raw[i]?.p) && x.m.generic.includes(x.raw[i].p);
/** Learn type parameters from what was given for them. */
function infer(wanted, given, known, generic, place) {
  learn(wanted, given, (p, type) => generic.includes(p) && !known.get(p) && known.set(p, type), place);
}
/** All types that something can be taken for; for a type parameter those are in its limits. */
const takenFor = (type, place, depth = 0) =>
  type.p ? place.limitsOf(type.p).flatMap((l) => (depth > 4 ? [] : takenFor(l, place, depth + 1))) : place.program.above(type);
/** What takes a function of any kind. */
const ANY_FUNCTION = new Set(['Delegate', 'MulticastDelegate', 'object', 'LambdaExpression', 'Expression']);
function learn(wanted, given, tell, place, isInside = false, isExact = false) {
  if (!wanted || !given || given.x === 'null') return;
  if (wanted.p)
    return void (wanted.maybe && isInside && !given.maybe
      ? null
      : tell(wanted.p, plain(wanted.maybe ? surely(given) : given), isExact));
  if (!wanted.args?.length) return;
  const isLike = (x) => (wanted.d ? x.d === wanted.d : x.x === wanted.x && x.args?.length === wanted.args.length);
  const all = isLike(given) ? [given] : takenFor(given, place).filter(isLike);
  if (all.some((x) => !same(x, all[0]))) return; // IEquatable<int> and IEquatable<string>: neither
  const [like] = all;
  const how = defOf(wanted)?.variance;
  like?.args?.forEach((a, i) => {
    let to = wanted.args[i];
    // Action<IShop<int>> given for Action<Shop<T>>: what Shop<T> has above it says what T is.
    if (how?.[i] === 'in' && a && to?.args?.length && defOf(a) !== defOf(to)) to = takenFor(to, place).find((t) => defOf(t) === defOf(a)) || to; // prettier-ignore
    learn(to, a, tell, place, true, Boolean(how && !how[i] && wanted.x !== '[]'));
  });
  if (!like && wanted.args.length === 1 && /^I?(Async)?Enumerable$/.test(wanted.x || '')) learn(wanted.args[0], elementOf(given, place.program), tell, place, true); // prettier-ignore
}
