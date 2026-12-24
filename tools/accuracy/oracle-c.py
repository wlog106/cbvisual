"""What libclang says about every name in C or C++ files. It reads them; nothing is built or run.
  python3 -I oracle-c.py <folder> <files.json> <truth.json> [clang options; @ stands for the folder]
The format of the truth file is described in compare.js. In `d`, definitions come first."""
import collections, glob, json, re, multiprocessing as mp, os, sys
from ctypes import POINTER, byref, cast, c_uint, c_void_p, c_int, Structure, py_object
import clang.cindex as ci

root = os.path.realpath(sys.argv[1])
listed = json.load(open(sys.argv[2]))

def headers():
    """The package has no headers of its own, such as stddef.h: take those of a compiler."""
    found = sorted(glob.glob('/usr/lib/llvm-*/lib/clang/*/include/stddef.h') + glob.glob('/usr/lib/gcc/*/*/include/stddef.h'))
    if not found:
        sys.exit('no stddef.h: install clang or gcc')
    return ['-isystem', os.path.dirname(found[-1])]

SOURCE = re.compile(r'\.(c|cc|cpp|cxx)$')
todo = [f['path'] for f in listed if f['lang'] in ('c', 'cpp') and SOURCE.search(f['path'])]
if not todo:   # a library that is all headers: those that no other one includes bring the rest along
    heads = [f['path'] for f in listed if f['lang'] in ('c', 'cpp')]
    said = {(p, name) for p in heads for name in re.findall(r'#\s*include\s*["<](?:[^">]*/)?([^">/]+)', open(os.path.join(root, p), errors='replace').read())}
    todo = [p for p in heads if not any(name == os.path.basename(p) and q != p for q, name in said)]
is_cpp = any(not p.endswith('.c') for p in todo)

args = [a.replace('@', root) for a in sys.argv[4:]] + ['-w', '-ferror-limit=0', *headers(), *(['-x', 'c++', '-std=c++17'] if is_cpp else ['-std=gnu11'])]
lib = ci.conf.lib
lib.clang_getFileLocation.argtypes = [ci.SourceLocation, POINTER(c_void_p), POINTER(c_uint), POINTER(c_uint), POINTER(c_uint)]
lib.clang_getFileLocation.restype = None
class RangeList(Structure):
    _fields_ = [('count', c_uint), ('ranges', POINTER(ci.SourceRange))]
lib.clang_getAllSkippedRanges.argtypes = [ci.TranslationUnit]
lib.clang_getAllSkippedRanges.restype = POINTER(RangeList)
K = ci.CursorKind
DECL = {K.FUNCTION_DECL.value: 'func', K.VAR_DECL.value: 'var', K.TYPEDEF_DECL.value: 'type', K.STRUCT_DECL.value: 'type',
        K.UNION_DECL.value: 'type', K.ENUM_DECL.value: 'type', K.ENUM_CONSTANT_DECL.value: 'const'}
TYPES = {K.STRUCT_DECL.value, K.UNION_DECL.value, K.ENUM_DECL.value}
FUNCS = {K.FUNCTION_DECL.value}
OVERLOADED = K.OVERLOADED_DECL_REF.value
if is_cpp:
    TYPES |= {K.CLASS_DECL.value, K.CLASS_TEMPLATE.value, K.CLASS_TEMPLATE_PARTIAL_SPECIALIZATION.value}
    ALIASES = {K.TYPE_ALIAS_DECL.value, K.TYPE_ALIAS_TEMPLATE_DECL.value}
    FUNCS |= {K.CXX_METHOD.value, K.CONSTRUCTOR.value, K.DESTRUCTOR.value, K.CONVERSION_FUNCTION.value, K.FUNCTION_TEMPLATE.value}
    DECL.update({k: 'type' for k in TYPES | ALIASES} | {k: 'func' for k in FUNCS})
REF = {K.DECL_REF_EXPR.value, K.MEMBER_REF_EXPR.value, K.TYPE_REF.value, K.MEMBER_REF.value, K.TEMPLATE_REF.value, OVERLOADED}
DEFINES = {K.TYPEDEF_DECL.value, K.ENUM_CONSTANT_DECL.value, K.TYPE_ALIAS_DECL.value, K.TYPE_ALIAS_TEMPLATE_DECL.value}
MACRO_DEF, MACRO_USE = K.MACRO_DEFINITION.value, K.MACRO_INSTANTIATION.value
TU, FN = K.TRANSLATION_UNIT.value, K.FUNCTION_DECL.value
text = {}
def content(f):
    if f not in text:
        try: text[f] = open(os.path.join(root, f), 'rb').read()
        except OSError: text[f] = b''
    return text[f]

def one(path):
    """-> uses {(file, byte offset): (name, class, kind, usr or macro place)}, decls {usr: {(file, off): (kind, is definition)}}"""
    uses, decls, files, skipped = {}, collections.defaultdict(dict), {}, []
    seen = set()
    index = ci.Index.create()
    try:
        tu = index.parse(os.path.join(root, path), args=args, options=1 | 0x200)   # detailed preprocessing record, keep going
    except ci.TranslationUnitLoadError:
        return path, None
    fid, off, a, b = c_void_p(), c_uint(), c_uint(), c_uint()
    def at(loc):
        lib.clang_getFileLocation(loc, byref(fid), byref(a), byref(b), byref(off))
        if not fid.value: return None
        if fid.value not in files:
            n = str(lib.clang_getFileName(ci.File(cast(fid, ci.c_object_p))) or '')
            n = os.path.realpath(n)
            files[fid.value] = n[len(root) + 1:] if n.startswith(root + '/') else None
        f = files[fid.value]
        return (f, off.value)
    lib_offset = lambda d: d.location.offset
    local = {}
    def is_local(c):
        p = c.semantic_parent
        while p is not None and p._kind_id != TU:
            if p._kind_id in FUNCS: return True
            p = p.semantic_parent
        return False
    def note(d, usr):
        """remember where an entity is declared"""
        pl = at(lib.clang_getCursorLocation(d))
        if pl is None or pl[0] is None: return False
        if d._kind_id == FN and not d.is_definition() and d.extent.start.offset == lib_offset(d): return False   # implicit declaration: the call itself
        kind = DECL[d._kind_id]
        isdef = bool(d.is_definition()) or d._kind_id in DEFINES
        decls[usr].setdefault(pl, (kind, isdef))
        if d._kind_id == K.TYPEDEF_DECL.value:       # typedef struct tag { ... } name;  one definition with two names
            for ch in d.get_children():
                if ch._kind_id in (K.STRUCT_DECL.value, K.UNION_DECL.value, K.ENUM_DECL.value) and ch.is_definition():
                    q = at(lib.clang_getCursorLocation(ch))
                    if q and q[0]: decls[usr].setdefault(q, ('same typedef', True))
            u = d.underlying_typedef_type.get_declaration()
            if u._kind_id in (K.STRUCT_DECL.value, K.UNION_DECL.value, K.ENUM_DECL.value) and u.spelling == d.spelling: decls[usr].setdefault(('=', u.get_usr()), ('=', True))
            if u._kind_id in (K.STRUCT_DECL.value, K.UNION_DECL.value, K.ENUM_DECL.value) and u.is_definition():
                e, ue = d.extent, u.extent
                if e.start.offset <= ue.start.offset and ue.end.offset <= e.end.offset and str(e.start.file) == str(ue.start.file):
                    q = at(lib.clang_getCursorLocation(u))
                    if q and q[0]: decls[usr].setdefault(q, ('same typedef', True))
        return True
    def general(r):
        """the template, not one of its instances"""
        for _ in range(3 if is_cpp and r is not None else 0):
            t = lib.clang_getSpecializedCursorTemplate(r)
            if t is None or t._kind_id < 1 or 70 <= t._kind_id < 72: break
            r = t
        return r
    def visit(c, parent, _):
        k = c._kind_id
        c._tu = parent._tu = tu
        if parent._kind_id == TU:
            pl = at(lib.clang_getCursorLocation(c))
            if pl is None or pl[0] is None: return 1
        if k == MACRO_USE:
            r = lib.clang_getCursorReferenced(c)
            pl = at(lib.clang_getCursorLocation(c))
            n = c.spelling
            if content(pl[0])[pl[1]:pl[1] + len(n)] == n.encode():
                dl = at(lib.clang_getCursorLocation(r)) if r is not None else None
                uses[pl] = (n, 'macro', dl if dl and dl[0] else 'external' if dl else 'command line')
            return 1
        if k == MACRO_DEF: return 1
        if k in REF:
            r = general(lib.clang_getCursorReferenced(c))
            pl = at(lib.clang_getCursorLocation(c))
            if r is not None and pl and pl[0] and OVERLOADED in (k, r._kind_id):
                if uses.get(pl, (0, ''))[1] != 'macro': uses.setdefault(pl, (c.spelling, 'unknown', 'overloaded'))
            elif r is not None and pl and pl[0] and uses.get(pl, (0, ''))[1] != 'macro':
                n = r.spelling.split('<')[0]
                if n and content(pl[0])[pl[1]:pl[1] + len(n)] == n.encode():
                    rk = r._kind_id
                    if rk not in DECL: uses[pl] = (n, 'out', 'field' if rk == K.FIELD_DECL.value else 'param' if rk == K.PARM_DECL.value else 'other')
                    else:
                        usr = r.get_usr()
                        if usr not in local: local[usr] = is_local(r)
                        if local[usr]: uses[pl] = (n, 'out', 'local')
                        else:
                            note(r, usr)
                            uses[pl] = (n, 'in' if usr in decls else 'out', usr if usr in decls else 'external')
        elif k in DECL and not is_local(c):
            note(c, c.get_usr())
        return 2
    lib.clang_visitChildren(tu.cursor, ci.callbacks['cursor_visit'](visit), [])
    rl = lib.clang_getAllSkippedRanges(tu)
    if rl:
        for i in range(rl.contents.count):
            r = rl.contents.ranges[i]
            s = at(lib.clang_getRangeStart(r)); e = at(lib.clang_getRangeEnd(r))
            if s and e and s[0]: skipped.append((s[0], s[1], e[1]))
    inside = {f for f in files.values() if f}
    fatal = [str(d) for d in tu.diagnostics if d.severity >= 4][:1]
    return path, (uses, dict(decls), inside, skipped, fatal, sum(d.severity >= 3 for d in tu.diagnostics))

if __name__ == '__main__':
    uses, decls, seen, skip, bad = collections.defaultdict(list), collections.defaultdict(dict), set(), collections.defaultdict(list), []
    errs = 0
    with mp.Pool(4) as pool:
        for path, r in pool.imap_unordered(one, todo, chunksize=2):
            if r is None: bad.append(path); continue
            u, d, inside, sk, fatal, e = r
            errs += e
            if fatal: bad.append(fatal[0].replace(root + '/', ''))
            seen |= inside | {path}
            for k, v in u.items():
                if v not in uses[k]: uses[k].append(v)
            for usr, m in d.items():
                for pl, x in m.items():
                    if pl not in decls[usr] or x[1]: decls[usr][pl] = x
            for f, s, t in sk: skip[f].append((s, t))
    def u16(f, o):
        b = content(f)[:o]
        return o if b.isascii() else len(b.decode('utf8', 'replace').encode('utf-16-le')) // 2
    for m in decls.values():
        for pl in [p for p in m if p[0] == '=']:
            del m[pl]
            for q, (kd, isd) in decls.get(pl[1], {}).items():
                if isd and q[0] != '=': m.setdefault(q, ('same typedef', True))
    out = []
    count = collections.Counter()
    for (f, o), vs in uses.items():
        d, k, c = [], None, 'out'
        for n, cls, x in vs:
            if cls == 'macro':
                if x == 'command line': c, k = 'unknown', x
                elif x != 'external': c, k = 'in', 'macro'; d.append([x[0], u16(*x), 'macro', 1, None])
                elif c != 'in': k = 'external'
            elif cls == 'in':
                m = decls[x]
                defs = [(p, kd) for p, (kd, isd) in m.items() if isd]
                c = 'in'; k = next((kd for _, kd in defs if kd != 'same typedef'), next(iter(m.values()))[0])
                d += [[p[0], u16(*p), kd, 1, None] for p, kd in defs]
                d += [[p[0], u16(*p), 'declaration', 1, None] for p, (kd, isd) in m.items() if not isd]
            elif cls == 'unknown': c = 'unknown' if c != 'in' else c
            elif c != 'in': k = x
        count[c] += 1
        out.append({'f': f, 'o': u16(f, o), 'n': vs[0][0], 'c': c, 'k': k, **({'d': d} if d else {})})
    json.dump({'lang': 'c', 'seen': sorted(seen), 'uses': out, 'skipped': {f: [[u16(f, a), u16(f, b)] for a, b in sorted(set(v))] for f, v in skip.items()}}, open(sys.argv[3], 'w'))
