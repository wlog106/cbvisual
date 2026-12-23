// What the TypeScript checker says about every name in TypeScript and JavaScript files.
//   node oracle-ts.js <folder> <files.json> <truth.json> ['{"customConditions":["x"],"paths":{…}}']
// The format of the truth file is described in compare.js.
import fs from 'node:fs';
/* eslint-disable no-bitwise -- the compiler keeps its flags in bits */
import path from 'node:path';
import ts from 'typescript';

const [rootArg, listFile, outFile, extra] = process.argv.slice(2);
const root = path.resolve(rootArg);
const more = extra ? JSON.parse(extra) : {};
if (more.paths)
  more.paths = Object.fromEntries(Object.entries(more.paths).map(([k, v]) => [k, v.map((x) => path.join(root, x))]));
const names = JSON.parse(fs.readFileSync(listFile, 'utf8'))
  .filter((f) => /^(javascript|typescript|tsx)$/.test(f.lang))
  .map((f) => path.join(root, f.path));

const options = {
  allowJs: true,
  checkJs: false,
  noEmit: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.esnext.full.d.ts'],
  jsx: ts.JsxEmit.Preserve,
  strict: true,
  skipLibCheck: true,
  allowImportingTsExtensions: true,
  resolveJsonModule: false,
  esModuleInterop: true,
  maxNodeModuleJsDepth: 0,
  types: [],
  ...more,
};
const program = ts.createProgram(names, options);
const checker = program.getTypeChecker();
const rel = (sf) => {
  const p = path.resolve(sf.fileName);
  return p.startsWith(`${root}/`) && !p.includes('/node_modules/') ? p.slice(root.length + 1) : null;
};
const SK = ts.SyntaxKind;

/** Is the declaration at the top of its file (or of a namespace at the top)? */
function atTop(n) {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isSourceFile(p)) return true;
    if (ts.isFunctionLike(p) || ts.isClassLike(p) || ts.isClassStaticBlockDeclaration(p)) return false;
    // a block that is not a function body: `if (x) { const y }` is local to that block
    if (ts.isBlock(p) && !ts.isModuleBlock(p)) return false;
    if (ts.isCaseBlock(p) || ts.isForStatement(p) || ts.isForInStatement(p) || ts.isForOfStatement(p) || ts.isCatchClause(p))
      return false;
  }
  return true;
}
const isFn = (v) => v && (ts.isArrowFunction(v) || ts.isFunctionExpression(v));

/** [kind, inScope] */
function kindOf(d) {
  const classTop = () => {
    const c = d.parent;
    if (ts.isClassDeclaration(c)) return atTop(c);
    // const X = class { ... }
    return ts.isClassExpression(c) && ts.isVariableDeclaration(c.parent) && atTop(c.parent);
  };
  switch (d.kind) {
    case SK.FunctionDeclaration:
      return atTop(d) ? ['func', true] : ['local', false];
    case SK.ClassDeclaration:
      return atTop(d) ? ['class', true] : ['local', false];
    case SK.InterfaceDeclaration:
      return atTop(d) ? ['interface', true] : ['local', false];
    case SK.TypeAliasDeclaration:
      return atTop(d) ? ['type', true] : ['local', false];
    case SK.EnumDeclaration:
      return atTop(d) ? ['enum', true] : ['local', false];
    case SK.VariableDeclaration:
      return atTop(d) ? [isFn(d.initializer) ? 'func' : 'var', true] : ['local', false];
    case SK.BindingElement: {
      let p = d;
      while (p && !ts.isVariableDeclaration(p) && !ts.isParameter(p)) p = p.parent;
      if (!p || ts.isParameter(p)) return ['param', false];
      return atTop(p) ? ['var', true] : ['local', false];
    }
    case SK.MethodDeclaration:
    case SK.GetAccessor:
    case SK.SetAccessor:
      if (ts.isObjectLiteralExpression(d.parent)) return ['object member', false];
      if (!ts.isClassLike(d.parent)) return ['interface method', false];
      return classTop() ? ['method', true] : ['local class member', false];
    case SK.PropertyDeclaration:
      if (isFn(d.initializer)) return classTop() ? ['method', true] : ['local class member', false];
      return ['field', false];
    case SK.MethodSignature:
      return ['interface method', false];
    case SK.PropertySignature:
      return ['field', false];
    case SK.PropertyAssignment:
    case SK.ShorthandPropertyAssignment:
      return ['object member', false];
    case SK.EnumMember:
      return ['enum member', false];
    case SK.Parameter:
      return ts.isParameterPropertyDeclaration(d, d.parent) ? ['field', false] : ['param', false];
    case SK.TypeParameter:
      return ['type parameter', false];
    case SK.ModuleDeclaration:
    case SK.SourceFile:
    case SK.NamespaceImport:
    case SK.NamespaceExport:
      return ['module', false];
    case SK.FunctionExpression:
    case SK.ClassExpression:
      return ['local', false];
    case SK.JsxAttribute:
      return ['field', false];
    case SK.BinaryExpression:
    case SK.PropertyAccessExpression:
    case SK.ElementAccessExpression:
    case SK.CallExpression:
    case SK.ExportAssignment:
      return ['assigned member', false]; // exports.x = ..., A.prototype.m = ..., this.x = ...
    default:
      return [SK[d.kind], false];
  }
}

/** `{ a }`, `{ a: b }` and `exports.a = b` only pass a definition on: say which one. */
function passesOn(d) {
  let v = null;
  if (ts.isShorthandPropertyAssignment(d)) return resolveAlias(checker.getShorthandAssignmentValueSymbol(d));
  if (ts.isPropertyAssignment(d)) v = d.initializer;
  else if (ts.isBinaryExpression(d)) v = d.right;
  else if (ts.isPropertyAccessExpression(d) && ts.isBinaryExpression(d.parent) && d.parent.left === d) v = d.parent.right;
  return v && ts.isIdentifier(v) ? resolveAlias(checker.getSymbolAtLocation(v)) : null;
}
function resolveAlias(s) {
  for (let i = 0; s && s.flags & ts.SymbolFlags.Alias && i < 10; i++) {
    const t = checker.getAliasedSymbol(s);
    if (t === s) break;
    s = t;
  }
  return s;
}
/** All declarations of a symbol, following passesOn. */
function declsOf(s, depth = 0) {
  const own = [...new Set(checker.getRootSymbols(s).flatMap((r) => r.declarations || []))];
  if (depth > 4) return own;
  return [
    ...new Set(
      own.flatMap((d) => {
        const t = passesOn(d);
        return t && t !== s && !checker.isUnknownSymbol(t) ? [d, ...declsOf(t, depth + 1)] : [d];
      }),
    ),
  ];
}
const ownerOf = (d) => {
  const c = d.parent;
  return c && (ts.isClassLike(c) || ts.isInterfaceDeclaration(c)) ? (c.name?.text ?? null) : null;
};

function nameNode(d) {
  if (ts.isSourceFile(d)) return null;
  const n = ts.getNameOfDeclaration(d);
  return n && (ts.isIdentifier(n) || ts.isPrivateIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)) ? n : null;
}

/** Names that introduce something are definitions, not uses. */
function introduces(id) {
  const p = id.parent;
  if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) return !!p.propertyName && p.name === id;
  if (ts.isImportClause(p)) return false; // import Foo from './foo' names foo's default export
  if (ts.isNamespaceImport(p) || ts.isNamespaceExport(p)) return true;
  if (ts.isBindingElement(p)) {
    if (p.name !== id) return false;
    return p.propertyName || !requireOf(p); // const { go } = require('./a') is CommonJS's `import { go }`
  }
  if (ts.isShorthandPropertyAssignment(p)) return false;
  if (ts.isPropertyAssignment(p) || ts.isJsxAttribute(p)) return p.name === id;
  if (ts.isNamedTupleMember(p) || ts.isMetaProperty(p)) return p.name === id;
  return !!(ts.isDeclaration?.(p) ?? p.name) && p.name === id && !ts.isPropertyAccessExpression(p);
}
function requireOf(be) {
  const pat = be.parent,
    v = pat.parent;
  return ts.isObjectBindingPattern(pat) && ts.isVariableDeclaration(v) && v.initializer && ts.isRequireCall(v.initializer, true);
}

function lookup(id) {
  const p = id.parent;
  let s;
  if (ts.isShorthandPropertyAssignment(p)) s = checker.getShorthandAssignmentValueSymbol(p);
  else if (ts.isExportSpecifier(p) && !p.parent.parent.moduleSpecifier) s = checker.getExportSpecifierLocalTargetSymbol(p);
  else if (ts.isBindingElement(p) && p.name === id) s = checker.getSymbolAtLocation(id);
  else s = checker.getSymbolAtLocation(id);
  return resolveAlias(s);
}

/** `const x = require('y').z`: the checker looks through it, but x is also a constant of this file. */
function viaRequire(id) {
  const s = checker.getSymbolAtLocation(id);
  return (s?.declarations || []).filter(
    (d) =>
      ts.isVariableDeclaration(d) &&
      s.flags & ts.SymbolFlags.Alias &&
      ts.isIdentifier(d.name) &&
      !ts.isRequireCall(d.initializer, true),
  );
}

const uses = [];
const seen = [];
for (const file of names) {
  const sf = program.getSourceFile(file);
  if (!sf) continue;
  const f = rel(sf);
  seen.push(f);
  const visit = (n) => {
    if ((ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) && n.end > n.pos && n.getStart(sf) < n.end) {
      const o = n.getStart(sf);
      const u = { f, o, n: n.text };
      if (introduces(n)) uses.push({ ...u, c: 'def' });
      else {
        const s = lookup(n);
        if (n.text === 'undefined' && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n))
          uses.push({ ...u, c: 'out', k: 'external' });
        else if (!s || checker.isUnknownSymbol(s) || (!s.declarations?.length && !(s.flags & ts.SymbolFlags.Transient)))
          uses.push({ ...u, c: s && !checker.isUnknownSymbol(s) ? 'out' : 'unknown', k: 'no declaration' });
        else {
          const decls = [...viaRequire(n), ...declsOf(s)];
          const d = [];
          let ext = 0;
          for (const x of decls) {
            const xs = x.getSourceFile(),
              xf = rel(xs);
            if (xf === null) {
              ext++;
              continue;
            }
            const [kind, top] = kindOf(x);
            const nn = nameNode(x);
            d.push([xf, (nn || x).getStart(xs), kind, top ? 1 : 0, ownerOf(x)]);
          }
          const hit = d.find((x) => x[3]);
          if (hit) uses.push({ ...u, c: 'in', k: hit[2], d });
          else
            uses.push({
              ...u,
              c: decls.length ? 'out' : 'unknown',
              k: d[0]?.[2] || (ext ? 'external' : 'no declaration'),
              d: d.length ? d : undefined,
            });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
fs.writeFileSync(outFile, JSON.stringify({ lang: 'ts', seen, uses }));
