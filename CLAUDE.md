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

## Layout of the code

- `src/scan.js` finds files and sorts them into code, tests, generated, docs. `src/docs.js` finds their one-line summary.
- `src/lang/go.js` is a small type inferer for Go. `src/lang/generic.js` handles C, C++, Python, JS, TS, Rust, Java and
  Bash with scopes and import tables. When a name cannot be settled, no arrow is drawn: a missing arrow is better than
  a wrong one.
- `src/model.js` writes the compact JSON the viewer reads; `src/emit.js` joins the viewer's modules into one page.
- `viewer/` runs in the browser: `graph.js` (tree and edges), `layout.js` (treemap in dependency order), `render.js`
  (canvas), `camera.js`, `labels.js`, `panel.js`, `finder.js`, `input.js`, `main.js`. All words are in `strings.js`,
  all canvas colours in `theme.js`.

The viewer has no build step and no dependencies. Its modules may only use `import { a } from './b.js'` and
`export <declaration>`, and top-level names must be unique across them, because `emit.js` joins them as text.

## Checks

```bash
npm run lint          # ESLint with the project's own rules, Prettier, no maps in git
npm test              # languages, layout, colours, text
npm run test:browser  # labels, controls, themes, mouse, keyboard, touch, speed (needs Chromium)
```

Accuracy for Go is measured against the Go type checker; the commands are at the top of `tools/compare-go.js`.
