import js from '@eslint/js';
import globals from 'globals';
import cbvisual from './tools/lint/plugin.js';

/** How large a function and a file may be: lines without comments, and ways through a function. */
const atMost = ({ lines = 300, paths = 60, file = 1200 }) => ({
  'max-lines-per-function': ['error', { max: lines, skipComments: true, skipBlankLines: true }],
  'max-lines': ['error', { max: file, skipComments: true, skipBlankLines: true }],
  complexity: ['error', paths],
});

export default [
  { ignores: ['node_modules/', 'out/', '**/*.map.html'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // `a | b` was once written for `a || b`, and it worked often enough to go unnoticed.
      'no-bitwise': ['error', { allow: ['~', '>>', '>>>', '<<'] }],
      'no-mixed-operators': 'off',
      // The bundle runs top to bottom, so a const used above its line is a blank page.
      'no-use-before-define': ['error', { functions: false, classes: false, variables: false }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-shadow': ['error', { builtinGlobals: false, hoist: 'functions' }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'all' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'array-callback-return': 'error',
      'no-self-compare': 'error',
      'no-unmodified-loop-condition': 'error',
      'no-template-curly-in-string': 'error',
      'default-case-last': 'error',
    },
  },
  {
    // A repository can make git run programs. src/git.js knows how to prevent that; nothing else does.
    files: ['src/**', 'bin/**'],
    ignores: ['src/git.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: ['child_process', 'node:child_process'].map((name) => ({ name, message: 'Run git through src/git.js' })) },
      ],
    },
  },
  {
    files: ['src/**', 'bin/**', 'test/**', 'tools/**', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
  {
    // Holds pieces of code as strings.
    files: ['test/lint.test.js'],
    rules: { 'no-template-curly-in-string': 'off' },
  },
  {
    // These hand functions to the page, where the app is a global.
    files: ['test/browser/**', 'tools/pictures.js'],
    languageOptions: { globals: { ...globals.browser, cbv: 'readonly', axe: 'readonly' } },
  },
  {
    files: ['**/*.js'],
    plugins: { cbvisual },
    rules: { 'cbvisual/iterators-are-read-once': 'error' },
  },
  {
    files: ['src/**', 'bin/**', 'viewer/**'],
    plugins: { cbvisual },
    rules: { 'cbvisual/match-may-fail': 'error', 'cbvisual/url-may-throw': 'error', 'cbvisual/no-extra-arguments': 'error' },
  },
  {
    files: ['src/**', 'bin/**', 'viewer/**', 'tools/**'],
    rules: atMost({}),
  },
  // These grew before there was a limit. Their numbers may only go down: split one, and lower them.
  ...Object.entries({
    'c.js': { lines: 705, paths: 92 },
    'csharp-calls.js': { paths: 112 },
    'csharp-types.js': { paths: 84 },
    'csharp.js': { file: 1225 },
    'go.js': { lines: 767, paths: 75 },
    'java.js': { lines: 363, paths: 71 },
    'javascript.js': { lines: 649, paths: 69 },
    'php.js': { file: 1395, paths: 62 },
    'python.js': { lines: 382 },
    'rust.js': { lines: 449 },
  }).map(([name, limits]) => ({ files: [`src/lang/${name}`], rules: atMost(limits) })),
  {
    files: ['src/lang/**'],
    plugins: { cbvisual },
    rules: { 'cbvisual/null-is-not-an-id': 'error', 'cbvisual/names-are-not-keys': 'error' },
  },
  {
    files: ['viewer/**/*.js'],
    plugins: { cbvisual },
    languageOptions: { globals: globals.browser },
    rules: {
      'cbvisual/ui-text-in-strings': 'error',
      'cbvisual/code-font-keeps-characters': 'error',
      'cbvisual/explicit-locale': 'error',
      'cbvisual/no-markup-from-text': 'error',
      'cbvisual/one-name-in-bundle': 'error',
      'no-console': ['error', { allow: ['error'] }],
      'no-restricted-properties': [
        'error',
        // English is the default for everyone; Chinese is a choice in the panel.
        { object: 'navigator', property: 'language', message: 'The interface starts in English whatever the browser speaks.' },
        { object: 'navigator', property: 'languages', message: 'The interface starts in English whatever the browser speaks.' },
        // The page may live in a sandboxed frame, where these are refused.
        ...['toBlob', 'convertToBlob'].map((property) => ({
          property,
          message: 'It waits for an idle moment that may never come; use toDataURL.',
        })),
        { object: 'window', property: 'open', message: 'Blocked in sandboxed frames; use a link.' },
      ],
      'no-restricted-globals': ['error', 'alert', 'confirm', 'prompt', 'open', 'name', 'event'],
    },
  },
  {
    // The one place where Chinese text and long word lists live.
    files: ['viewer/strings.js'],
    rules: { 'cbvisual/ui-text-in-strings': 'off' },
  },
];
