// Project lint rules. Each one exists because the mistake it catches was made here once, or would
// be a security hole. When a bug is fixed, ask whether a rule here (or a test) can keep it fixed.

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
  },
};
