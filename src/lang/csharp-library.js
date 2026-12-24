// What the types of .NET have themselves: their members, what they build on and what can be given for them. It stands in
// csharp-library.txt, which tools/csharp-library writes; a line there is taken apart when its type is asked for.
import fs from 'node:fs';
import path from 'node:path';
import { maybe, simple } from './csharp-types.js';

const FULL = {
  __proto__: null,
  string: 'String', int: 'Int32', long: 'Int64', short: 'Int16', byte: 'Byte', sbyte: 'SByte', uint: 'UInt32', ulong: 'UInt64',
  ushort: 'UInt16', bool: 'Boolean', double: 'Double', float: 'Single', decimal: 'Decimal', char: 'Char', object: 'Object', void: 'Void',
  nint: 'IntPtr', nuint: 'UIntPtr', '(,)': 'ValueTuple',
}; // prettier-ignore

let types; // Name`arity -> what several namespaces have by that name: { space, line } or the type
let spaces; // namespace -> Map(name of an extension -> how it is written)
let names; // of everything that any type has
let lines;
let added; // the names of all extensions
function load() {
  types = new Map();
  spaces = new Map();
  let space = '';
  lines = fs.readFileSync(path.join(import.meta.dirname, 'csharp-library.txt'), 'utf8').split('\n');
  for (const line of lines) {
    if (line.startsWith('namespace ')) space = line.slice(10);
    else if (line.startsWith('extensions|')) spaces.set(space, line);
    else if (line) {
      const [, name, params] = /^\w+ (\w+)(?:<([^>]*)>)?:/.exec(line) || [];
      const key = `${name}\`${params ? params.split(',').length : 0}`;
      if (!types.has(key)) types.set(key, []);
      types.get(key).push({ space, line });
    }
  }
  // An array is written by the language and has no line of its own.
  const line = 'class []<T>:IList<T> IReadOnlyList<T> Array|[](int)T';
  types.set('[]`1', [{ space: 'System', line }]);
  types.set('[,]`0', [{ space: 'System', line: 'class [,]:Array' }]);
}

/** What .NET has under a name: { name, kind, params, members, bases, ... } as for a type of the repository, or null. */
export function libraryOf(type) {
  if (!type?.x || type.isStrange) return null;
  if (type.def !== undefined) return type.def; // looked up once for each mention of a type
  if (!types) load();
  const arity = type.x === '(,)' ? 0 : type.args?.length || 0;
  const all = types.get(`${FULL[type.x] || type.x}\`${arity}`);
  const hit = all && (all.find((t) => t.space === type.space) || all[0]);
  type.def = hit ? (hit.type ||= read(hit)) : null;
  return type.def;
}
/** The namespaces that have a type of that name. */
export function spacesWith(name, arity) {
  if (!types) load();
  return (types.get(`${name}\`${arity}`) || []).map((t) => t.space);
}
/** Is there any extension of that name, in whichever namespace? */
export function isKnownExtension(name) {
  if (!types) load();
  added ||= new Set(
    lines.filter((l) => l.startsWith('extensions|')).flatMap((l) => [...l.matchAll(/\|(\w+)/g)].map((m) => m[1])),
  );
  return added.has(name);
}
/** Is there anything of that name, whatever has it? */
export function isKnownMember(name) {
  if (!types) load();
  names ||= new Set(lines.flatMap((l) => [...l.matchAll(/\|[*-]*(\w+)/g)].map((m) => m[1])));
  return names.has(name);
}
/** The extension methods that a namespace has under a name. */
export function extensionsOf(space, name) {
  if (!types) load();
  let all = spaces.get(space);
  if (!all) return [];
  if (typeof all === 'string') {
    const text = all;
    all = new Map(
      text
        .split('|')
        .slice(1)
        .map((m) => [/^\w+/.exec(m)?.[0], m]),
    );
    spaces.set(space, all);
  }
  const hit = all.get(name);
  if (!hit) return [];
  if (typeof hit === 'string') {
    const on = { name: `${space} extensions`, kind: 'class', params: [], members: new Map(), nested: new Map(), bases: [] };
    all.set(name, methods(on, hit, name, { isStatic: true, isExtension: true }));
  }
  return all.get(name);
}

const FILE = { path: '', project: '' }; // where all of it stands
const place = { sym: -1, file: FILE, at: 0, access: 'public' };

function read({ line, space }) {
  const [head, ...parts] = line.split('|');
  const [, kind, name, written = '', above] = /^(\w+) ([\w[\],]+?)(?:<([^>]*)>)?:(.*)$/.exec(head) || [];
  const params = written ? written.split(',').map((p) => p.replace(/^[+-]|!$/g, '')) : [];
  const t = { name, kind, params, arity: params.length, space, isOutside: true, sym: -1, file: FILE, project: '', nested: new Map(), limits: new Map() }; // prettier-ignore
  t.variance = written ? written.split(',').map((p) => (p[0] === '+' ? 'out' : p[0] === '-' ? 'in' : '')) : [];
  t.bases = above
    ? split(above, ' ')
        .map((b) => typeIn(b, params))
        .filter(Boolean)
    : [];
  // In .NET all of these are classes above; it matters where such a class is what a method takes.
  if (kind === 'enum') t.bases = [simple('Enum')];
  if (kind === 'delegate') t.bases = [simple('Delegate')];
  let members;
  Object.defineProperty(t, 'members', { get: () => (members ||= membersIn(t, parts)) });
  if (kind === 'delegate') [t.call] = methods(t, parts[0], 'Invoke', {});
  for (const part of parts) {
    if (!part.startsWith('=>')) continue;
    const { params: takes, type } = methods(t, part, '=>', {})[0];
    (t.implicit ||= []).push({ takes: takes[0].type, gives: type });
  }
  return t;
}
function membersIn(t, parts) {
  const out = new Map();
  const add = (name, all) => out.set(name, [...(out.get(name) || []), ...all]);
  for (const part of parts) {
    const [, marks, name] = /^([*-]*)(op[^\w(]|\w+|\[\]|=>)/.exec(part) || [];
    const how = { isStatic: marks.includes('*'), access: marks.includes('-') ? 'protected' : 'public' };
    const rest = part.slice(marks.length + name.length);
    if (name === '=>') continue;
    if (/^[<(]/.test(rest)) {
      const all = methods(t, part.slice(marks.length), name, how);
      add(name === 'new' ? '.ctor' : name.replace(/^op(?=\W)/, 'op '), all);
    } else {
      let type;
      add(name, [{ ...place, ...how, name, kind: 'property', of: t, params: [], generic: [], type: () => (type === undefined ? (type = typeIn(rest.trim(), t.params)) : type) }]); // prettier-ignore
    }
  }
  return out;
}
/** Find(Predicate<T>)T;<U>(Func<T,U>)U */
function methods(of, written, name, how) {
  return split(written.slice(name.length), ';').map((one) => {
    if (one === '?') return { ...place, ...how, name, kind: 'method', of, generic: [], limits: new Map(), params: [{ name: '', type: () => null, isOpen: true }], type: () => null }; // prettier-ignore
    const [, list = '', rest] = /^(?:<([^>]*)>)?(.*)$/.exec(one) || [];
    const generic = list ? list.split(',').map((g) => g.replace('!', '')) : [];
    const known = [...of.params, ...generic];
    const end = closing(rest);
    const limits = new Map();
    if (list.includes('!'))
      limits.structs = new Set(
        list
          .split(',')
          .filter((g) => g.endsWith('!'))
          .map((g) => g.slice(0, -1)),
      );
    let type;
    const result = rest.slice(end + 1);
    return {
      ...place,
      ...how,
      name,
      kind: 'method',
      of,
      generic,
      limits,
      params: split(rest.slice(1, end), ',').map((p) => {
        const mark = /^[&~=]/.exec(p)?.[0];
        let takes;
        const text = mark ? p.slice(1) : p;
        return {
          name: '',
          isRef: mark === '&',
          isOpen: mark === '~',
          isOptional: mark === '=',
          type: () => (takes === undefined ? (takes = typeIn(text, known)) : takes),
        };
      }),
      type: () => (type === undefined ? (type = result ? typeIn(result, known) : simple('void')) : type),
    };
  });
}
/** The place of the bracket that closes the first one. */
function closing(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return s.length;
}
/** Split where no bracket is open. */
function split(s, by) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    if ('<([{'.includes(s[i])) depth++;
    else if ('>)]}'.includes(s[i])) depth--;
    else if (s[i] === by && !depth) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  if (from < s.length) out.push(s.slice(from));
  return out;
}
/** IDictionary<string,T[]> as a type; ? is one that cannot be said. */
function typeIn(s, params) {
  if (!s || s === '?') return null;
  if (s.endsWith('[]')) return simple('[]', [typeIn(s.slice(0, -2), params)]);
  if (s.endsWith('?')) return maybe(typeIn(s.slice(0, -1), params), true);
  if (s[0] === '(') {
    const parts = split(s.slice(1, -1), ',').map((a) => split(a, ' ')); // (int,string Name)
    return { ...simple('(,)', parts.map(([type]) => typeIn(type, params))), names: parts.map(([, name]) => name || null) }; // prettier-ignore
  }
  const at = s.indexOf('<');
  if (at < 0) return params.includes(s) ? { p: s } : simple(s);
  return simple(s.slice(0, at), split(s.slice(at + 1, -1), ',').map((a) => typeIn(a, params))); // prettier-ignore
}
