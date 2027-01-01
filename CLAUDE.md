# cbvisual

Turns a repository into one zoomable map: folders, then files, then functions, then the source text, all on a single
canvas. `node bin/cbvisual.js <folder>` writes one self-contained HTML file.

## How work is done here

This is a pure vibe coding project. The owner looks at the result, not at the code, so:

1. **Every bug that was hit becomes a check in CI.** Fix it, then add a lint rule (`tools/lint/plugin.js`), a unit test
   or a browser test that would have caught it, in the same commit. Prefer a lint rule when the mistake is visible in
   the source, a browser test when it is visible on the screen.
2. **After each stage, have subagents review it**: the code, the interface in light and dark, and the accuracy of the
   arrows. Do not rely on your own review alone.
3. **Do not stop to ask.** Choose, say what was chosen, and carry on.
4. **The interface is in English by default**, Chinese is a switch, and both light and dark have to look right.
5. **This repository is public.** Never commit a generated map or anything read from a private repository. Test on
   public code (`tools/check-tracked.js` guards this).

6. **Work on a branch; every stage goes to `main` by a pull request, and merging is up to the owner.**

## Layout of the code

- `src/scan.js` finds files and sorts them into code, tests, generated, docs. `src/secrets.js` says what may never be on a
  map, `src/patterns.js` reads patterns as in `.gitignore`. `src/docs.js` finds their one-line summary,
  `src/entries.js` the files that start a program.
- `src/lang/go.js` is a small type inferer for Go. The other languages share `generic.js` (scopes, what each file defines
  and imports), `locate.js` (which file an import means, with `tsconfig.js`) and `resolve.js` (what a name means, once all files are read;
  `resolve-c.js` for C and C++, `resolve-java.js` for overloads in Java). `c.js`, `python.js`, `javascript.js`,
  `java.js`, `rust.js` and `bash.js` walk the syntax trees; `preprocessor.js` decides which `#if` branch counts, `component.js` (with `markup.js`) turns
  the markup of Vue and Svelte into code that `javascript.js` can read, and `options.js` reads `methods: {}` and the like. When a
  name cannot be settled, no arrow is drawn: a missing arrow is better than a wrong one.
- C# goes by namespace and not by file, so it has two passes of its own: `csharp-declare.js` reads what there is,
  `csharp.js` what the code says, with `csharp-calls.js` for overloads, `csharp-types.js` for what can be given for what,
  `csharp-names.js` for what a name means, `csharp-library.js` for .NET's own types (`csharp-library.txt`, made by
  `tools/csharp-library/make.js`), `csharp-if.js` for project files, `csharp-lex.js` for what is code and what text, `csharp-mend.js` for what the
  grammar misreads.
- PHP too: `php-declare.js` reads what there is, `php.js` what the code says, with `php-names.js` for classes and what
  they inherit, `php-types.js` for types, `php-doc.js` for those in comments, `php-flow.js` for what is known at a place in
  the code (`instanceof`, `=== null`), `php-library.js` for PHP's own (`php-library.txt`, made by `tools/php-library/make.php`).
- `src/git.js` is the only file that runs git, with everything switched off that could run other programs. `src/diff.js`
  finds changed lines, `src/history.js` when and how often files changed, `src/serve.js` serves the live map.
- `src/model.js` writes the compact JSON the viewer reads; `src/emit.js` joins the viewer's modules into one page.
- `viewer/` runs in the browser: `graph.js` (tree and edges), `symbols.js` (kinds, names), `layout.js` (treemap in dependency order), `render.js`
  (canvas: boxes and names), `marks.js` (what lies on them: arrows, frames, tags), `arrows.js` (which way an arrow takes), `heat.js` (colours by history), `camera.js`, `labels.js`, `panel.js`, `relations.js` (what the panel
  lists), `calls.js` (what a function calls, in order), `doubts.js` (folders in a circle, functions nothing names), `picture.js` (saves the view as PNG), `tour.js` (shows newcomers around), `trace.js` (paths), `finder.js` and `search.js`, `input.js`, `keys.js` (keyboard, screen readers),
  `minimap.js`, `main.js`. All words are in `strings.js`, all canvas colours in `theme.js`.

The viewer has no build step and no dependencies. Its modules may only use `import { a } from './b.js'` and
`export <declaration>`, and top-level names must be unique across them, because `emit.js` joins them as text.

## Checks

```bash
npm run lint          # ESLint with the project's own rules, Prettier, no maps in git
npm test              # languages, layout, colours, text, command line
npm run test:browser  # labels, controls, themes, mouse, keyboard, touch, speed, live map (needs Chromium)
npm run test:engines  # once through everything in CBV_ENGINES=firefox,webkit; CI does it
```

No function has more than 300 lines, and few more than 60 ways through: those are listed in `eslint.config.js`, and
those numbers may only go down. Split without changing an arrow: compare the maps of real projects before and after.

A wrong or missing arrow becomes a case in `test/resolution.test.js`; `check()` there also reads the files in reverse,
for their order must not matter. For C# and PHP it becomes a small program in `test/csharp/cases.txt` or
`test/php/cases.txt`: where its arrows go is written into `arrows.txt` by the compiler, or PHPStan (`tools/accuracy/cases.js`). How right the arrows are is measured against the
compilers: `tools/compare-go.js` for Go, `tools/accuracy/run.js` for the others. The commands are at the
top of each. CI fails below their limits; raise the limits when the numbers go up.

To see the interface, `tools/pictures.js` photographs a map in light and dark, on a desk and on a phone. CI keeps the same
pictures of every run, and for browser tests that fail a Playwright trace.

`test/browser/look.test.js` compares a small project with pictures of it: after a change that is meant to be seen, write them
anew with `CBV_LOOK=write` and look at them.

In browser tests, wait for a frame (`page.settle()`) before asking what is under the pointer, and take numbers from the
map itself rather than writing them down: these tests run on this repository, so its layout changes with every commit.
