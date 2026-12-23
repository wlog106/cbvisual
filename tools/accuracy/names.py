"""stdin: file names; argv[1]: project dir.  stdout: per file its NAME tokens and its definitions.
names: [line, col16, off16, text, where]   where: 'import' for names in import statements, 'kw' for keyword arguments
defs:  "line:col16" -> [off16, kind, in scope, owner]"""
import ast, io, json, keyword, sys, tokenize, pathlib

root = pathlib.Path(sys.argv[1])
out = {}
for f in sys.stdin.read().split('\n'):
    if not f:
        continue
    src = (root / f).read_text('utf8', errors='replace')
    lines = src.split('\n')
    bol, o = [], 0
    u16 = lambda s: len(s) if s.isascii() else len(s.encode('utf-16-le')) // 2
    for l in lines:
        bol.append(o)
        o += u16(l) + 1
    try:
        tree = ast.parse(src)
        toks = list(tokenize.generate_tokens(io.StringIO(src).readline))
    except (SyntaxError, tokenize.TokenError, ValueError) as e:
        print('skip', f, e, file=sys.stderr)
        continue
    col16 = lambda line, col: col if lines[line].isascii() else u16(lines[line][:col])          # col in characters
    b16 = lambda line, col: col if lines[line].isascii() else u16(lines[line].encode()[:col].decode('utf8', 'replace'))  # col in bytes
    names = []
    name_after = {}
    prev = None
    for t in toks:
        if t.type == tokenize.NAME and not keyword.iskeyword(t.string):
            l, c = t.start[0] - 1, t.start[1]
            c16 = col16(l, c)
            names.append([l, c16, bol[l] + c16, t.string, None])
            if prev and prev.string in ('def', 'class'):
                name_after[(prev.start[0] - 1, col16(prev.start[0] - 1, prev.start[1]))] = (l, c16)
        if t.type not in (tokenize.NL, tokenize.COMMENT):
            prev = t
    where = {(n[0], n[1]): n for n in names}
    defs = {}

    def put(l, c, kind, top, owner=None):
        defs.setdefault(f'{l}:{c}', [bol[l] + c, kind, 1 if top else 0, owner])

    def mark(line, col, what):
        n = where.get((line, col))
        if n:
            n[4] = what

    def def_pos(node):
        l = node.lineno - 1
        c = b16(l, node.col_offset)
        if (l, c) in name_after:
            return name_after[(l, c)]
        for k in range(c, c + 40):           # async def
            if (l, k) in name_after:
                return name_after[(l, k)]
        return None

    def targets(t, kind, top, owner=None):
        if isinstance(t, ast.Name):
            put(t.lineno - 1, b16(t.lineno - 1, t.col_offset), kind, top, owner)
        elif isinstance(t, (ast.Tuple, ast.List)):
            for e in t.elts:
                targets(e, kind, top, owner)
        elif isinstance(t, ast.Starred):
            targets(t.value, kind, top, owner)
        elif isinstance(t, ast.Attribute):
            l = t.end_lineno - 1
            c = b16(l, t.end_col_offset) - u16(t.attr)
            put(l, c, 'field', False)

    def walk(node, ctx, owner):
        """ctx: top | class | nested class | func"""
        for ch in ast.iter_child_nodes(node):
            if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef)):
                p = def_pos(ch)
                kind, top = {'top': ('func', True), 'class': ('method', True), 'nested class': ('nested class member', False)}.get(ctx, ('local', False))
                if p:
                    put(*p, kind, top, owner)
                a = ch.args
                for x in a.posonlyargs + a.args + a.kwonlyargs + [y for y in (a.vararg, a.kwarg) if y]:
                    put(x.lineno - 1, b16(x.lineno - 1, x.col_offset), 'param', False)
                    mark(x.lineno - 1, b16(x.lineno - 1, x.col_offset), 'def')
                walk(ch, 'func', None)
            elif isinstance(ch, ast.ClassDef):
                p = def_pos(ch)
                kind, top = {'top': ('class', True), 'class': ('nested class', False), 'nested class': ('nested class', False)}.get(ctx, ('local', False))
                if p:
                    put(*p, kind, top, owner)
                walk(ch, 'class' if ctx == 'top' else 'nested class' if ctx in ('class', 'nested class') else 'local class', ch.name)
            elif isinstance(ch, ast.Lambda):
                a = ch.args
                for x in a.posonlyargs + a.args + a.kwonlyargs + [y for y in (a.vararg, a.kwarg) if y]:
                    put(x.lineno - 1, b16(x.lineno - 1, x.col_offset), 'param', False)
                    mark(x.lineno - 1, b16(x.lineno - 1, x.col_offset), 'def')
                walk(ch, 'func', None)
            else:
                kind, top = {'top': ('var', True), 'class': ('class attribute', False), 'nested class': ('class attribute', False), 'local class': ('class attribute', False)}.get(ctx, ('local', False))
                if isinstance(ch, ast.Assign):
                    for t in ch.targets:
                        targets(t, kind, top, owner)
                elif isinstance(ch, (ast.AnnAssign, ast.AugAssign)):
                    targets(ch.target, kind, top, owner)
                elif isinstance(ch, (ast.For, ast.AsyncFor)):
                    targets(ch.target, kind, top, owner)
                elif isinstance(ch, ast.comprehension):
                    targets(ch.target, 'local', False)
                elif isinstance(ch, ast.NamedExpr):
                    targets(ch.target, kind, top, owner)
                elif isinstance(ch, (ast.With, ast.AsyncWith)):
                    for i in ch.items:
                        if i.optional_vars:
                            targets(i.optional_vars, kind, top, owner)
                elif isinstance(ch, ast.ExceptHandler) and ch.name:
                    pass
                elif hasattr(ast, 'TypeAlias') and isinstance(ch, ast.TypeAlias):
                    targets(ch.name, 'type' if ctx == 'top' else 'local', top)
                elif isinstance(ch, ast.keyword) and ch.arg:
                    mark(ch.lineno - 1, b16(ch.lineno - 1, ch.col_offset), 'kw')
                elif isinstance(ch, (ast.Import, ast.ImportFrom)):
                    for a in ch.names:
                        l, c = a.lineno - 1, b16(a.lineno - 1, a.col_offset)
                        put(l, c, 'import', False)
                        mark(l, c, 'import')
                        if a.asname:
                            el = a.end_lineno - 1
                            ec = b16(el, a.end_col_offset) - u16(a.asname)
                            put(el, ec, 'import', False)
                            mark(el, ec, 'def')
                walk(ch, ctx, owner)

    walk(tree, 'top', None)
    out[f] = {'names': names, 'defs': defs, 'bol': bol}
json.dump(out, sys.stdout)
