// Which of several methods a C# call means: what the arguments suit, what the type parameters are, which one is
// the better choice, and whether it is an extension. As the language has it, as far as the types are known.
import { field } from '../parse.js';
import { hasItself, isOfLinq, memberOutside } from './csharp-library.js';
import { SKIP } from './walk.js';
import { ELEMENTS, canBeGiven, conversion, elementOf, isInterface, same, simple, surely, withoutTask } from './csharp-types.js';
import { bindings, fullName, parametersOf, put, resultOf, selfOf, spaceOf } from './csharp-names.js';
import { Walker } from './csharp-declare.js';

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
          : this.go(fn);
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
    if (called.group) {
      // Of a type one can call what is static, and of a value what is not.
      const group = called.on ? called.group.filter((x) => Boolean(x.m.isStatic) === Boolean(called.isType_)) : called.group;
      const hit = this.pick(group, args, called.args);
      if (hit) return this.called(called.at, hit, args, called.args);
      if (this.isDoubtful) return null;
      // Perhaps the one that is meant is an extension.
      const more = called.on && !called.isType_ ? this.extension(called.on, called.at, args, called.args, called.group) : null;
      return more?.type ?? null;
    }
    if (called.outside) {
      const { outside, name, at } = called;
      if (!called.isType_) {
        const hit = this.extension(outside, at, args, called.args);
        if (hit) return hit.type;
      }
      return memberOutside(outside, name, args, this, called.args) || null;
    }
    if (called.lost) return this.extension(null, called.at, args, called.args)?.type ?? null;
    if (called.ns !== undefined || called.isType) return null;
    // A delegate that is called.
    const params = parametersOf(called);
    if (params) this.lateFor(args, params.map((type) => ({ type: () => type })), new Map()); // prettier-ignore
    return resultOf(called);
  }
  called(at, hit, args, given) {
    // An extension that calls what the type has itself by the same name: static void Add(this List<T> it) => it.Add()
    const isItself = args[0]?.isSelf && hit.m.sym === this.from;
    if (!isItself) this.note(at, hit.m.sym);
    const known = bindings(hit.on);
    hit.m.generic.forEach((g, i) => known.set(g, given?.[i]));
    const { params } = hit.m;
    this.lateFor(args, params, known, hit.m.generic);
    return put(hit.m.type(), known);
  }
  /** An extension method: void Run(this IJob job). */
  extension(type, at, args, given, instead = []) {
    const { program } = this;
    const spaces = new Set();
    for (let c = this.ctx; c; c = c.up)
      if (c.space !== undefined)
        for (const s of [c.space, ...c.says.flatMap((x) => x.usings.map((u) => fullName(program, u, c.space)))]) spaces.add(s);
    const name = this.text(at);
    // Whatever stands before the dot, it is an object. But it may have a method of that name itself.
    if (!type && program.isMember(name)) return null;
    if (type?.x && hasItself(type, name)) return null;
    // Of the library's own extensions it is not known what they take.
    if (isOfLinq(name) && spaces.has('System.Linq') && (!type || elementOf(type, program))) return null;
    const self = { type, isSelf: Boolean(type?.x) };
    const hits = (program.extensions.get(name) || []).filter(
      (m) =>
        !instead.some((x) => x.m === m) && spaces.has(spaceOf(m.of)) && program.reaches(this.f, m.file) && this.suits(m, type),
    );
    const near = hits.filter((m) => m.file.project === this.f.project);
    const hit = this.pick((near.length ? near : hits).map((m) => ({ m, on: selfOf(m.of) })), [self, ...args], given); // prettier-ignore
    if (!hit) return null;
    return { type: this.called(at, hit, [self, ...args], given) };
  }
  /** May something of this type be the `this` of an extension? */
  suits(m, type) {
    const wanted = m.params[0].type();
    if (!type)
      return wanted?.x === 'object' || this.program.isOnly(m) || Boolean(wanted?.p && !m.limits.get(wanted.p)?.().length);
    if (wanted?.p && m.generic.includes(wanted.p)) {
      const limits = m.limits.get(wanted.p)?.() || [];
      return limits.every((l) => l.p || conversion(type, l, this) !== 0);
    }
    return conversion(type, wanted, this) !== 0;
  }

  /** The arguments of a call. Functions among them wait until it is known what they are for: see `late`. */
  args(list, canWait = false) {
    const out = [];
    for (const a of list?.k || []) {
      if (a.t !== 'argument' && a.t !== 'attribute_argument') continue;
      let node = a.k.filter((k) => !SKIP.has(k.t) || /literal/.test(k.t)).at(-1);
      while (node?.t === 'postfix_unary_expression' && this.text(node).endsWith('!')) [node] = node.k;
      const name = field(a, 'name');
      const arg = { node, name: name && name !== node ? this.text(name) : null, type: null };
      if (!node) continue;
      if (canWait && /^(lambda_expression|anonymous_method_expression)$/.test(node.t)) arg.isFunction = arg.isWaiting = true;
      else if (canWait && node.t === 'collection_expression') arg.isList = arg.isWaiting = true;
      else if (canWait && /^(implicit_object_creation_expression|default_expression)$/.test(node.t) && !field(node, 'type'))
        arg.isWaiting = true; // prettier-ignore
      else if (canWait && node.t === 'declaration_expression' && field(node, 'type')?.t === 'implicit_type') arg.isWaiting = true;
      else if (node.t === 'null_literal') arg.type = simple('null');
      else {
        const v = this.go(node);
        if (v?.group) Object.assign(arg, { group: v, isWaiting: true });
        else arg.type = v && v.ns === undefined && !v.isType ? v : null;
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
      return p?.isOpen && i >= params.length - 1 && type?.x === '[]' && a.type?.x !== '[]' ? type.args[0] : type;
    };
    args.forEach((a, i) => a.type && infer(typeFor(a, i), a.type, known, generic, this.program));
    args.forEach((a, i) => {
      if (!a.isWaiting) return;
      a.isWaiting = false;
      const type = typeFor(a, i);
      a.type = a.group ? this.grouped(a.group, put(type, known)) : this.ex(a.node, put(type, known));
      if (a.isFunction || a.group) infer(resultOf(type), a.type, known, generic, this.program);
      else if (a.type) infer(type, a.type, known, generic, this.program);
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
  grouped({ group, at }, wanted) {
    const takes = parametersOf(wanted);
    let fit = group;
    if (group.length > 1) fit = group.filter((x) => x.m.params.length === takes?.length);
    if (fit.length > 1) fit = fit.filter((x) => x.m.params.every((p, i) => takes[i] && same(p.type(), takes[i])));
    if (fit.length !== 1) return null;
    this.note(at, fit[0].m.sym);
    return put(fit[0].m.type(), bindings(fit[0].on));
  }

  /** Of several methods with one name, the one that these arguments are for. */
  pick(hits, args, given = null) {
    let fit = [];
    for (const x of hits) {
      const how = this.fits(x, args, given);
      if (how) fit.push({ ...x, ...how });
    }
    // One of a class comes before all that are further up, if it suits at all.
    this.isDoubtful = fit.length > 0;
    const sure = fit.filter((x) => !x.scores.includes(null));
    const least = Math.min(...sure.map((x) => x.depth ?? 0));
    if (sure.length) fit = fit.filter((x) => (x.depth ?? 0) <= least);
    if (fit.length < 2) return fit[0] || null;
    const best = fit.filter((a) => fit.every((b) => a === b || this.isBetter(a, b, args)));
    return best.length === 1 ? best[0] : null;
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
    if (a.m.generic.length !== b.m.generic.length && !(a.m.generic.length && b.m.generic.length)) return !a.m.generic.length;
    if (a.isOpen !== b.isOpen) return !a.isOpen;
    const [m, n] = [a.m.params.length, b.m.params.length];
    if (m !== n) return a.isOpen ? m > n : m < n;
    // f(List<T>) before f(T)
    const all = a.raw.map((t, i) => narrower(t, b.raw[i]));
    return all.some((c) => c > 0) && !all.some((c) => c < 0);
  }
  /** 1 when an argument suits the first method better, -1 the second, 0 neither, null when that is not known. */
  closer(arg, a, b, i) {
    const [x, y] = [a.types[i], b.types[i]];
    if (x && y && same(x, y)) return 0;
    if (arg.isFunction || arg.group) {
      const [p, q] = [x, y].map((type) => [resultOf(type), ...(parametersOf(type) || [null])]);
      return p.length === q.length && p.every((t, k) => t && q[k] && same(t, q[k])) ? 0 : null;
    }
    if (!arg.type) {
      // f<T>(T) is made for it, whatever it is, and f(object) is not, unless it is no more than an object.
      if (isOwn(a, i) && !x && y?.x === 'object') return 1;
      return isOwn(b, i) && !y && x?.x === 'object' ? -1 : null;
    }
    if (!x || !y || a.scores[i] === null || b.scores[i] === null) return null;
    if (same(arg.type, x)) return 1;
    if (same(arg.type, y)) return -1;
    const [there, back] = [conversion(x, y, this), conversion(y, x, this)];
    if (there === null || back === null) return null;
    return there && !back ? 1 : back && !there ? -1 : 0;
  }
  /** How well arguments suit a method: for each of them see conversion(); or null if they do not. */
  fits({ m, on }, args, given) {
    const { params, generic } = m;
    if (given && generic.length !== given.length) return null;
    const open = params.at(-1)?.isOpen;
    if (args.length > params.length && !open) return null;
    const at = args.map((a, i) => (a.name ? params.findIndex((p) => p.name === a.name) : Math.min(i, params.length - 1)));
    if (at.includes(-1)) return null;
    const taken = new Set(at);
    if (!params.every((p, i) => taken.has(i) || p.isOptional || p.isOpen)) return null;
    let isOpen = open && args.length < params.length;
    const known = bindings(on);
    const raw = at.map((k, i) => {
      const type = params[k].type();
      if (!params[k].isOpen || type?.x !== '[]') return type;
      const { type: own } = args[i];
      if (
        args.length === params.length &&
        (args[i].isList || own?.x === 'null' || (own && conversion(own, put(type, known), this) !== 0))
      )
        return type;
      isOpen = true;
      return type.args[0];
    });
    if (given) generic.forEach((g, i) => known.set(g, given[i]));
    else if (generic.length && !this.inferred(m, args, raw, known)) return null;
    const types = raw.map((t) => put(t, known));
    const scores = args.map((a, i) => this.suited(a, types[i], raw[i], generic, known));
    return scores.includes(0) ? null : { scores, types, raw, isOpen: Boolean(isOpen) };
  }
  suited(a, type, raw, generic, known) {
    if (a.isFunction) return raw?.p && generic.includes(raw.p) ? 0 : this.takesFunction(type || null, a.node);
    if (a.group) return parametersOf(type) || !type ? null : /^(string|int|bool|\[\])$/.test(type.x || '') || (type.d && !type.d.call) ? 0 : null; // prettier-ignore
    if (a.isList)
      return raw?.p && generic.includes(raw.p)
        ? 0
        : !type
          ? null
          : elementOf(type, this.program) && type.x !== 'string'
            ? 2
            : type.d
              ? null
              : 0;
    if (raw?.p && generic.includes(raw.p) && !known.get(raw.p)) return a.type ? 2 : null;
    if (!a.type) return null;
    // Task<T> is made for any Task<...>, also where it is not known of what.
    const isMadeFor = raw?.args?.length && same(raw, a.type, false) && raw.args.every((t, i) => t?.p && generic.includes(t.p) && raw.args.findIndex((o) => o?.p === t.p) === i); // prettier-ignore
    return isMadeFor && raw.args.length === a.type.args?.length ? 3 : conversion(a.type, type, this);
  }
  /** Find the type parameters of a method from its arguments. False if they do not go together. */
  inferred(m, args, raw, known) {
    const { generic, params, limits } = m;
    for (const g of generic) {
      if (!params.some((p) => mentions(p.type(), g))) return false;
      const all = [];
      args.forEach((a, i) => a.type && learn(raw[i], a.type, (p, t) => p === g && all.push(t), this.program));
      if (!all.length) {
        if (args.some((a, i) => mayTell(a, raw[i], g))) continue;
        return false;
      }
      // The one that all others can be given for.
      const best = all.find((t) => all.every((o) => o === t || same(o, t) || conversion(o, t, this)));
      if (!best && !all.some((t) => all.some((o) => conversion(o, t, this) === null))) return false;
      known.set(g, best || null);
    }
    return generic.every((g) => {
      const type = known.get(g);
      const suits = (l) => conversion(type, l, this) !== 0 && !(type.maybe && isInterface(l));
      return (
        !type || (canBeGiven(type, limits?.structs?.has(g)) && (limits?.get(g)?.() || []).every((l) => suits(put(l, known))))
      );
    });
  }
  takesFunction(type, node) {
    if (!type) return null;
    const params = parametersOf(type);
    if (!params) return type.d || /^(string|int|long|bool|object|char|double|\[\]|List|IEnumerable|CancellationToken|TimeSpan|Type|\w+(Writer|Reader|Stream|Provider|Builder|Options|Info|Exception))$|^I[A-Z][a-z]/.test(type.x || '') ? 0 : null; // prettier-ignore
    const list = field(node, 'parameters');
    if (!list) return 2;
    const count = list.t === 'implicit_parameter' ? 1 : list.k.length;
    if (count !== params.length) return 0;
    const body = field(node, 'body');
    // An async function that is done without a value gives a Task.
    const result = this.isAsync(node) ? withoutTask(resultOf(type)) || resultOf(type) : resultOf(type);
    const isAction = result?.x === 'void';
    if (body?.t === 'block') return returnsValue(body) === isAction ? 0 : 2;
    return isAction && !/^(invocation|assignment|object_creation|await|postfix_unary|prefix_unary|conditional_access|throw)_expression$/.test(body?.t) ? 0 : 2; // prettier-ignore
  }
}

/** Does a block return something, not counting the functions inside it? */
function returnsValue(n) {
  return n.k.some((k) =>
    k.t === 'return_statement' ? k.k.length > 0 : !/lambda|local_function|anonymous_method/.test(k.t) && returnsValue(k),
  );
}
/** Is a type parameter in a type? */
const mentions = (type, p) => Boolean(type) && (type.p === p || (type.args || []).some((a) => mentions(a, p)));
const isWhole = (type) => Boolean(type) && (type.args || []).every(isWhole);
/** May an argument whose type is not known in full tell what a type parameter is? A function tells it by what it returns. */
function mayTell(arg, type, p) {
  if (arg.isFunction || arg.group)
    return parametersOf(type) ? mentions(resultOf(type), p) || hasTypes(arg.node) : mentions(type, p);
  return !isWhole(arg.type) && mentions(type, p);
}
/** (int a) => a */
const hasTypes = (n) => n?.t === 'lambda_expression' && (field(n, 'parameters')?.k || []).some((k) => field(k, 'type'));
/** 1 if the first of two types says more than the second, as List<int> does than List<T>; -1 if less. */
function narrower(a, b) {
  if (!a || !b || (a.p && b.p)) return 0;
  if (a.p || b.p) return b.p ? 1 : -1;
  const all = (a.args || []).map((x, i) => narrower(x, b.args?.[i]));
  return all.some((c) => c < 0) ? (all.some((c) => c > 0) ? 0 : -1) : all.some((c) => c > 0) ? 1 : 0;
}
/** f<T>(T it) */
const isOwn = (x, i) => Boolean(x.raw[i]?.p) && x.m.generic.includes(x.raw[i].p);
/** Learn type parameters from what was given for them. */
function infer(wanted, given, known, generic, program) {
  learn(wanted, given, (p, type) => generic.includes(p) && !known.get(p) && known.set(p, type), program);
}
function learn(wanted, given, tell, program, isInside = false) {
  if (!wanted || !given || given.x === 'null') return;
  if (wanted.p)
    return void (wanted.maybe && isInside && !given.maybe ? null : tell(wanted.p, wanted.maybe ? surely(given) : given));
  if (!wanted.args?.length) return;
  let like = given;
  if (wanted.d) like = program.above(given).find((x) => x.d === wanted.d);
  else if (given.x !== wanted.x) {
    like = program.above(given).find((x) => x.x === wanted.x);
    if (!like && wanted.args.length === 1 && ELEMENTS.lists.has(wanted.x)) like = { args: [elementOf(given, program)] };
  }
  like?.args?.forEach((a, i) => learn(wanted.args[i], a, tell, program, true));
}
