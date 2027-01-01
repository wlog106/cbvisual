// What the markup of Vue and Svelte components names, by their own compilers, and how much of that has an arrow.
// The scripts in them are measured with TypeScript like any other.
import { parse as parseSvelte } from 'svelte/compiler';
import { parse as parseVue } from '@vue/compiler-dom';

const isNode = (v) => v && typeof v === 'object' && typeof v.type === 'string';
const FUNCTION = /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/;

/** The names that a pattern gives: { a, b: [c = 1], ...rest } */
function given(p, out = []) {
  if (!p) return out;
  if (p.type === 'Identifier') out.push(p.name);
  else if (p.type === 'ObjectPattern') for (const x of p.properties) given(x.type === 'RestElement' ? x.argument : x.value, out);
  else if (p.type === 'ArrayPattern') for (const x of p.elements) given(x, out);
  else if (p.type === 'AssignmentPattern') given(p.left, out);
  else if (p.type === 'RestElement') given(p.argument, out);
  return out;
}

/** Calls `see(name, at)` for each name in an expression that is a use, and not one of `known`. */
function uses(n, known, see, at = 0) {
  if (Array.isArray(n)) {
    // What a block declares is known in all of it.
    const own = n
      .filter(isNode)
      .flatMap((s) => (s.type === 'VariableDeclaration' ? s.declarations.flatMap((d) => given(d.id)) : []));
    const inside = own.length ? new Set([...known, ...own]) : known;
    for (const x of n) uses(x, inside, see, at);
    return;
  }
  if (!isNode(n) || /^TS\w*(Annotation|Instantiation|Reference|Keyword)$/.test(n.type)) return;
  if (n.type === 'Identifier') {
    if (!known.has(n.name)) see(n.name, n.start + at);
    return;
  }
  let inside = known;
  if (FUNCTION.test(n.type)) inside = new Set([...known, ...n.params.flatMap((p) => given(p))]);
  for (const [key, v] of Object.entries(n)) {
    if (
      !v ||
      typeof v !== 'object' ||
      /^(loc|parent|metadata|typeAnnotation|typeParameters|returnType|extra|errors|comments)$/.test(key)
    )
      continue;
    if ((key === 'property' || key === 'key') && !n.computed && !(n.shorthand && key === 'value')) continue;
    if (key === 'id' || key === 'label') continue;
    uses(v, inside, see, at);
  }
}

function inSvelte(src, see) {
  const markup = (n, known) => {
    if (Array.isArray(n)) {
      const own = n.flatMap((x) =>
        x?.type === 'ConstTag'
          ? x.declaration.declarations.flatMap((d) => given(d.id))
          : x?.type === 'SnippetBlock'
            ? [x.expression.name]
            : [],
      );
      const inside = own.length ? new Set([...known, ...own]) : known;
      for (const x of n) markup(x, inside);
      return;
    }
    if (!isNode(n)) return;
    const expr = (e, names = known) => uses(e, names, see);
    const among = (...patterns) => new Set([...known, ...patterns.flatMap((p) => given(p))]);
    switch (n.type) {
      case 'Fragment':
        return markup(n.nodes, known);
      case 'EachBlock': {
        expr(n.expression);
        const inside = new Set([...among(n.context), ...(n.index ? [n.index] : [])]);
        if (n.key) expr(n.key, inside);
        markup(n.body, inside);
        return markup(n.fallback, known);
      }
      case 'AwaitBlock':
        expr(n.expression);
        markup(n.pending, known);
        markup(n.then, among(n.value));
        return markup(n.catch, among(n.error));
      case 'SnippetBlock':
        return markup(n.body, among(...n.parameters));
      case 'ConstTag':
        return expr(n.declaration.declarations.map((d) => d.init));
      case 'IfBlock':
        expr(n.test);
        markup(n.consequent, known);
        return markup(n.alternate, known);
      case 'KeyBlock':
        expr(n.expression);
        return markup(n.fragment, known);
      case 'ExpressionTag':
      case 'HtmlTag':
      case 'RenderTag':
      case 'AttachTag':
        return expr(n.expression);
      case 'DebugTag':
        return expr(n.identifiers);
    }
    if (!n.fragment && !n.attributes) return;
    // <Card let:item>, and <svelte:fragment let:item>
    const lets = (n.attributes || [])
      .filter((a) => a.type === 'LetDirective')
      .flatMap((a) => (a.expression ? given(asPattern(a.expression)) : [a.name]));
    const inside = lets.length ? new Set([...known, ...lets]) : known;
    if (n.type === 'Component' && !known.has(n.name.split('.')[0])) see(n.name.split('.')[0], n.start + 1);
    for (const e of [n.expression, n.tag]) if (isNode(e)) expr(e); // <svelte:element this={tag}>
    for (const a of n.attributes || []) {
      if (a.type === 'LetDirective') continue;
      if (/^(Use|Transition|Animate)Directive$/.test(a.type)) {
        const name = a.name.split('.')[0];
        if (!known.has(name)) see(name, src.indexOf(':', a.start) + 1);
      }
      if (a.expression && !/^(Bind|Class|Style)Directive$/.test(a.type)) expr(a.expression, inside);
      else if (a.expression && a.expression.start >= a.start + a.type.length - 9 && src.slice(a.start, a.end).includes('='))
        expr(a.expression, inside);
      for (const v of [a.value].flat()) if (v?.type === 'ExpressionTag') expr(v.expression, inside);
    }
    markup(n.fragment, inside);
  };
  markup(parseSvelte(src, { modern: true }).fragment, new Set());
}
/** let:item={{ id }} is written as an expression. */
function asPattern(e) {
  if (e.type === 'ObjectExpression')
    return {
      type: 'ObjectPattern',
      properties: e.properties.map((p) => (p.type === 'SpreadElement' ? { type: 'RestElement', argument: p.argument } : p)),
    };
  return e.type === 'ArrayExpression' ? { type: 'ArrayPattern', elements: e.elements } : e;
}

function inVue(src, see) {
  let hasSetup = false;
  const expr = (e, known) => {
    if (!e || e.isStatic || !e.loc) return;
    const from = e.loc.start.offset;
    // Without setup, names are those of the component, and not the script's.
    const tell = hasSetup ? see : (name, at) => see(name, at, true);
    if (e.ast === null || e.ast === undefined) {
      if (/^[\w$]+$/.test(e.content) && !/^\d/.test(e.content) && !known.has(e.content)) tell(e.content, from);
    } else if (e.ast) uses(e.ast.type === 'File' ? e.ast.program.body : e.ast, known, tell, from - 1);
  };
  const patternOf = (e) =>
    e?.ast ? given(e.ast.params?.[0] || e.ast.expression?.params?.[0]) : /^[\w$]+$/.test(e?.content || '') ? [e.content] : [];
  const visit = (n, known) => {
    if (n.type === 5) return expr(n.content, known);
    if (n.type !== 1) return n.type === 0 && n.children.forEach((c) => visit(c, known));
    let inside = known;
    const each = n.props.find((p) => p.type === 7 && p.name === 'for')?.forParseResult;
    if (each) {
      expr(each.source, known);
      inside = new Set([...known, ...[each.value, each.key, each.index].flatMap(patternOf)]);
    }
    const slot = n.props.find((p) => p.type === 7 && p.name === 'slot' && p.exp);
    const below = slot ? new Set([...inside, ...patternOf(slot.exp)]) : inside;
    if (/^[A-Z]/.test(n.tag)) see(n.tag.split('.')[0], n.loc.start.offset + 1);
    else if (n.tagType === 1)
      // <my-card>, or <card>: the compiler knows which tags are those of a page
      see(
        n.tag.replace(/(^|-)(\w)/g, (_, _dash, c) => c.toUpperCase()),
        n.loc.start.offset + 1,
      );
    for (const p of n.props) {
      if (p.type !== 7 || p === slot || p.name === 'for') continue;
      if (p.exp && p.exp.loc.source) expr(p.exp, inside);
      expr(p.arg, inside);
    }
    n.children.forEach((c) => visit(c, below));
  };
  const root = parseVue(src, { prefixIdentifiers: true, expressionPlugins: ['typescript'], parseMode: 'sfc', onError: () => {} });
  hasSetup = root.children.some((b) => b.tag === 'script' && b.props.some((p) => p.name === 'setup'));
  for (const block of root.children)
    if (block.tag === 'template') {
      const inner = parseVue(
        `${' '.repeat(block.innerLoc?.start.offset ?? 0)}${src.slice(block.innerLoc.start.offset, block.innerLoc.end.offset)}`,
        { prefixIdentifiers: true, expressionPlugins: ['typescript'], onError: () => {} },
      );
      visit(inner, new Set());
    }
}

/** Arrows from the markup, against what the compiler says stands there. Names of libraries have none on either side. */
export function compareComponents(table) {
  const [wrong, missing, unread] = [[], [], []];
  let right = 0;
  let all = 0;
  for (const f of table.files) {
    if (f.lang !== 'vue' && f.lang !== 'svelte') continue;
    const truth = new Map(); // place -> name
    const byThis = new Set(); // places of names that stand for this.name
    try {
      (f.lang === 'vue' ? inVue : inSvelte)(f.src, (name, at, isOwn) => {
        truth.set(at, name);
        if (isOwn) byThis.add(at);
      });
    } catch (e) {
      unread.push(`${f.path}: ${e.message.split('\n')[0]}`);
      continue;
    }
    const scripts = [...f.src.matchAll(/<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\s\S]*?<\/script\s*>/gi)].map((m) => [
      m.index,
      m.index + m[0].length,
    ]);
    const isScript = (at) => scripts.some(([a, b]) => at >= a && at < b);
    const where = (at) =>
      `${f.path}:${f.ix.pos(at)[0] + 1} ${/^[\w$-]*/.exec(f.src.slice(at))[0]} | ${f.src.split('\n')[f.ix.pos(at)[0]].trim().slice(0, 100)}`;
    // What the script says each name is: where it is declared, or where its import leads.
    const meant = new Map();
    for (const s of f.syms) if (s.up === undefined || s.up < 0 || s.parent === -1) meant.set(s.name, s.id);
    const ours = new Map(f.refs.map(([at, len, to]) => [at, [len, to]]));
    for (const [at, [len, to]] of ours)
      if (isScript(at) && /import[^;'"]*$/.test(f.src.slice(Math.max(0, at - 600), at))) {
        const alias = /^\s+as\s+([\w$]+)/.exec(f.src.slice(at + len));
        meant.set(alias ? alias[1] : f.src.slice(at, at + len), to);
      }
    const own = new Map(f.syms.filter((s) => s.recv === 'default').map((s) => [s.name, s.id]));
    for (const [name, is] of f.parts || []) if (!own.has(name) && meant.has(is)) own.set(name, meant.get(is));
    const plain = (name) => (f.lang === 'svelte' && name[0] === '$' ? name.slice(1) : name);
    const placed = new Map([...truth].map(([at, name]) => [at + (plain(name) === name ? 0 : 1), plain(name)]));
    for (const [at, name] of placed) {
      const to = (byThis.has(at) ? own : meant).get(name);
      if (to === undefined) {
        // What a base or a mixin has is further away than this looks.
        if (ours.has(at) && byThis.has(at) && !f.bases.has('default')) wrong.push(where(at));
        continue;
      }
      all++;
      if (ours.get(at)?.[1] === to) right++;
      else missing.push(where(at));
    }
    for (const at of ours.keys()) {
      if (isScript(at) || placed.has(at) || /(\.|\b(as|keyof|typeof))\s*$/.test(f.src.slice(Math.max(0, at - 20), at))) continue;
      wrong.push(where(at));
    }
  }
  return {
    precision: (100 * right) / (right + wrong.length || 1),
    recall: (100 * right) / (all || 1),
    uses: all,
    wrong,
    missing,
    unread,
  };
}
