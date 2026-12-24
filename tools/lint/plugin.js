// Project lint rules. Each one exists because the mistake it catches was made here once, or would
// be a security hole. When a bug is fixed, ask whether a rule here (or a test) can keep it fixed.
import fs from 'node:fs';
import path from 'node:path';

const WORDY = /\p{L}{2}/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const literalText = (node) => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked).join(' ');
  return null;
};
const nameOf = (node) => node?.name ?? node?.property?.name;

/** Words typed straight into the code cannot be translated, and one language then leaks into the other. */
const uiTextInStrings = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { text: 'Interface text belongs in viewer/strings.js, in every language: {{text}}' },
  },
  create(context) {
    const report = (node, text) => context.report({ node, messageId: 'text', data: { text: JSON.stringify(text) } });
    const check = (node) => {
      const text = literalText(node);
      if (text && WORDY.test(text)) report(node, text);
    };
    const TEXT_PROPS = new Set(['textContent', 'innerText', 'title', 'placeholder', 'alt']);
    const TEXT_ATTRS = new Set(['aria-label', 'title', 'placeholder', 'alt']);
    return {
      'Literal, TemplateElement'(node) {
        const text = node.type === 'Literal' ? node.value : node.value.cooked;
        if (typeof text === 'string' && CJK.test(text)) report(node, text);
      },
      AssignmentExpression(node) {
        if (TEXT_PROPS.has(node.left.property?.name)) check(node.right);
      },
      CallExpression(node) {
        const fn = nameOf(node.callee);
        if (fn === 'setAttribute' && TEXT_ATTRS.has(literalText(node.arguments[0]))) check(node.arguments[1]);
        if (node.callee.name === 'h') node.arguments.slice(2).forEach(check);
        if (fn === 'fillText' || fn === 'strokeText') check(node.arguments[0]);
      },
    };
  },
};

/** The code font has ligatures: without optimizeSpeed the canvas draws := and != as one glyph. */
const codeFontKeepsCharacters = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { ligature: "Set textRendering = 'optimizeSpeed' where CODE_FONT is used, or := turns into a ligature" },
  },
  create(context) {
    const stack = [];
    const leave = () => {
      const { fonts, plain } = stack.pop();
      if (!plain) for (const node of fonts) context.report({ node, messageId: 'ligature' });
    };
    return {
      ':function'() {
        stack.push({ fonts: [], plain: false });
      },
      ':function:exit': leave,
      AssignmentExpression(node) {
        const top = stack.at(-1);
        if (!top) return;
        const prop = node.left.property?.name;
        if (prop === 'font' && /\bCODE_FONT\b/.test(context.sourceCode.getText(node.right))) top.fonts.push(node);
        if (prop === 'textRendering' && literalText(node.right) === 'optimizeSpeed') top.plain = true;
      },
    };
  },
};

/** 1,234 on one machine and 1.234 on the next, and screenshots that differ for no reason. */
const explicitLocale = {
  meta: { type: 'problem', schema: [], messages: { locale: "Pass a locale: toLocaleString('en-US')" } },
  create(context) {
    return {
      CallExpression(node) {
        if (/^toLocale(String|DateString|TimeString)$/.test(nameOf(node.callee) || '') && !node.arguments.length) {
          context.report({ node, messageId: 'locale' });
        }
      },
    };
  },
};

/** The map shows other people's source code. It must never be parsed as markup. */
const noMarkupFromText = {
  meta: { type: 'problem', schema: [], messages: { markup: '{{name}} parses text as markup. Use h() or textContent' } },
  create(context) {
    const report = (node, name) => context.report({ node, messageId: 'markup', data: { name } });
    return {
      AssignmentExpression(node) {
        const name = node.left.property?.name;
        if (['innerHTML', 'outerHTML', 'srcdoc'].includes(name)) report(node, name);
      },
      CallExpression(node) {
        const name = nameOf(node.callee);
        if (['insertAdjacentHTML', 'createContextualFragment', 'parseFromString', 'setHTMLUnsafe'].includes(name))
          report(node, name);
        if (name === 'write' && node.callee.object?.name === 'document') report(node, 'document.write');
      },
    };
  },
};

/** A pattern that does not match gives null, and `const [, a] = null` stops everything. */
const matchMayFail = {
  meta: { type: 'problem', schema: [], messages: { match: 'No match gives null. Test the result, or add `|| []`' } },
  create(context) {
    const fails = (node) =>
      node?.type === 'CallExpression' &&
      (nameOf(node.callee) === 'exec' || (nameOf(node.callee) === 'match' && node.arguments.length === 1));
    const report = (node) => context.report({ node, messageId: 'match' });
    return {
      VariableDeclarator(node) {
        if (/Pattern$/.test(node.id.type) && fails(node.init)) report(node);
      },
    };
  },
};

/** `GET //` once stopped the server: new URL() throws on text that any web page may ask for. */
const urlMayThrow = {
  meta: { type: 'problem', schema: [], messages: { url: 'new URL() throws on what a request may hold. Use it inside try' } },
  create(context) {
    return {
      "NewExpression[callee.name='URL']"(node) {
        for (let n = node; n; n = n.parent) if (n.parent?.type === 'TryStatement' && n.parent.block === n) return;
        context.report({ node, messageId: 'url' });
      },
    };
  },
};

/** `null >= 0` is true, so a name that was not found passed for symbol number null, and the program stopped. */
const nullIsNotAnId = {
  meta: { type: 'problem', schema: [], messages: { id: 'null >= 0 is true. Use found(id)' } },
  create(context) {
    return {
      ':matches(BinaryExpression[operator=">="][right.value=0], BinaryExpression[operator="<="][left.value=0])'(node) {
        const id = node.operator === '>=' ? node.left : node.right;
        if (!/^(Identifier|MemberExpression|CallExpression)$/.test(id.type)) return;
        // Counting down is fine, and so is the helper itself.
        if (node.parent.type === 'ForStatement' || node.parent.left?.callee?.property?.name === 'isInteger') return;
        context.report({ node, messageId: 'id' });
      },
    };
  },
};

/** `this.late(args, hit)` was written, and late took only args: what it was given for nothing was missing arrows. */
const noExtraArguments = {
  meta: { type: 'problem', schema: [], messages: { extra: '{{name}} takes {{most}} at most; the rest is ignored' } },
  create(context) {
    const parse = (text) => context.languageOptions.parser.parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
    const known = methodsIn(path.dirname(context.filename), parse, context.sourceCode.ast);
    return {
      'CallExpression[callee.object.type="ThisExpression"][callee.computed=false]'(node) {
        const { name } = node.callee.property;
        const most = known.get(name) ?? Infinity;
        if (node.arguments.length > most) context.report({ node, messageId: 'extra', data: { name, most: String(most) } });
      },
    };
  },
};
const ROOT = path.resolve(import.meta.dirname, '../..');
const folders = new Map();
/** name -> how many arguments a method of that name takes at most, in the files of a folder: classes there build on each other. */
function methodsIn(dir, parse, ast) {
  const read = (trees) => {
    const out = new Map();
    const visit = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return void n.forEach(visit);
      if (n.type === 'MethodDefinition' || (n.type === 'PropertyDefinition' && n.value?.params)) {
        const { params, body } = n.value;
        const isOpen =
          params.at(-1)?.type === 'RestElement' ||
          /"name":"arguments"/.test(JSON.stringify(body, (key, v) => (key === 'parent' ? null : v)));
        out.set(n.key.name, Math.max(out.get(n.key.name) ?? 0, isOpen ? Infinity : params.length));
      } else if (n.type === 'PropertyDefinition') out.set(n.key.name, Infinity);
      // A function that is kept in a property: this.onpick = (id) => ...
      if (n.type === 'AssignmentExpression' && n.left.object?.type === 'ThisExpression') out.set(n.left.property.name, Infinity);
      for (const [key, value] of Object.entries(n)) if (key !== 'parent') visit(value);
    };
    trees.forEach(visit);
    return out;
  };
  if (!dir.startsWith(`${ROOT}${path.sep}`)) return read([ast]);
  if (!folders.has(dir)) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
    folders.set(dir, read(files.map((f) => parse(fs.readFileSync(path.join(dir, f), 'utf8')))));
  }
  return folders.get(dir);
}

/** A variable may be called toString or constructor, and every plain object has something of that name. */
const namesAreNotKeys = {
  meta: { type: 'problem', schema: [], messages: { map: '{{name}} is asked for names from outside. Make it a Map' } },
  create(context) {
    const tables = new Set();
    const isObject = (n) =>
      n?.type === 'ObjectExpression' ||
      (n?.type === 'CallExpression' && n.callee.object?.name === 'Object' && n.callee.property?.name === 'fromEntries');
    return {
      'Program > VariableDeclaration > VariableDeclarator, Program > ExportNamedDeclaration > VariableDeclaration > VariableDeclarator'(
        n,
      ) {
        const isBare = n.init?.properties?.some((p) => p.key?.name === '__proto__');
        if (isObject(n.init) && !isBare) tables.add(n.id.name);
      },
      'MemberExpression[computed=true][property.type!="Literal"]'(node) {
        if (tables.has(node.object.name)) context.report({ node, messageId: 'map', data: { name: node.object.name } });
      },
    };
  },
};

/** `sharedIn(root, files.keys())` went through the names twice, and the second time there were none left. */
const iteratorsAreReadOnce = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { once: 'What {{name}}() gives can be read only once. Make it a list: [...x.{{name}}()]' },
  },
  create(context) {
    const READERS = new Set(['Set', 'Map', 'WeakSet', 'WeakMap', 'from', 'fromEntries']); // they read it themselves, once
    const once = (node) => {
      const name = node?.type === 'CallExpression' && node.callee.object?.name !== 'Object' && nameOf(node.callee);
      return name === 'matchAll' || (/^(keys|values|entries)$/.test(name) && !node.arguments.length) ? name : null;
    };
    const report = (node) => context.report({ node, messageId: 'once', data: { name: once(node) } });
    return {
      'CallExpression, NewExpression'(node) {
        if (!READERS.has(nameOf(node.callee))) node.arguments.filter(once).forEach(report);
      },
      VariableDeclarator(node) {
        if (!once(node.init)) return;
        const [variable] = context.sourceCode.getDeclaredVariables(node);
        if (variable?.references.filter((r) => r.isRead()).length > 1) report(node.init);
      },
    };
  },
};

/** src/emit.js joins the modules of the viewer as text: what two of them declare at the top is one name there. */
const oneNameInBundle = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { clash: '"{{name}}" is declared in {{file}} too, and both end up in one script' },
  },
  create(context) {
    const options = { ecmaVersion: 'latest', sourceType: 'module', tokens: true, comment: true }; // the last two are for tests
    const known = topNamesIn(path.dirname(context.filename), (text) => context.languageOptions.parser.parse(text, options));
    return {
      Program(program) {
        for (const id of topNames(program)) {
          const file = known.get(id.name)?.find((f) => f !== path.basename(context.filename));
          if (file) context.report({ node: id, messageId: 'clash', data: { name: id.name, file } });
        }
      },
    };
  },
};
const tops = new Map();
/** name -> the files of a folder that declare it at the top. */
function topNamesIn(dir, parse) {
  if (!tops.has(dir)) {
    const out = new Map();
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js')))
      for (const { name } of topNames(parse(fs.readFileSync(path.join(dir, f), 'utf8'))))
        out.set(name, [...(out.get(name) || []), f]);
    tops.set(dir, out);
  }
  return tops.get(dir);
}
function topNames(program) {
  const inPattern = (p) => {
    if (p?.type === 'Identifier') return [p];
    if (p?.type === 'ArrayPattern') return p.elements.flatMap(inPattern);
    if (p?.type === 'ObjectPattern') return p.properties.flatMap((x) => inPattern(x.value ?? x));
    return p ? inPattern(p.left ?? p.argument) : [];
  };
  return program.body.flatMap((node) => {
    const made = node.declaration ?? node;
    if (made.type === 'VariableDeclaration') return made.declarations.flatMap((d) => inPattern(d.id));
    return /^(Function|Class)Declaration$/.test(made.type) ? [made.id] : [];
  });
}

export default {
  meta: { name: 'cbvisual' },
  rules: {
    'ui-text-in-strings': uiTextInStrings,
    'code-font-keeps-characters': codeFontKeepsCharacters,
    'explicit-locale': explicitLocale,
    'no-markup-from-text': noMarkupFromText,
    'match-may-fail': matchMayFail,
    'url-may-throw': urlMayThrow,
    'null-is-not-an-id': nullIsNotAnId,
    'no-extra-arguments': noExtraArguments,
    'names-are-not-keys': namesAreNotKeys,
    'iterators-are-read-once': iteratorsAreReadOnce,
    'one-name-in-bundle': oneNameInBundle,
  },
};
