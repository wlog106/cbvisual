# What is in a map

`--site` writes this as `data.json`; a single page has the same in `<script id="cbv-data">`, as gzip in base64.
Another program may read it. `src/model.js` writes it, `viewer/graph.js` reads it. It may change with `v`.

```js
{
  v: 1,
  name, commit,             // 'cbvisual', '10a0b1d' or ''
  langs: ['go', ''],        // '' is a file without a parser
  kinds: ['func', 'type'],
  files: [{
    p: 'src/scan.js',       // path from the folder that was read
    l: 0,                   // index into langs
    c: 0,                   // 0 code, 1 tests, 2 generated, 3 config and docs, 4 other people's code kept here
    s: '...',               // the text, with \n at the ends of lines
    d: '...',               // one line on what it is for, if it says so
    e: 1,                   // a program starts here
    x: { react: 3 },        // packages from elsewhere, and how often they are imported
    h: [12, 40],            // days since its last change (-1: before the history begins), commits in a year
    r: [120, 5, 17, 3, ...] // references, four numbers each, see below
  }],
  dirDocs: { 'src': '...' },
  syms: {                   // columns, one entry for each symbol
    n: names, k: kinds, f: files,
    a: firstLines, b: lastLines,   // all of it
    l: lines, c: columns,          // of its name; all from 0
    p: parents,                    // the symbol that holds it, or -1
    o: owners                      // 'Store' for Store.save, or 0
  },
  kin: [sub, base, ...],    // pairs of symbols: the first extends or implements the second
  parts: [[1, 9]],          // one class that is written in several places
  history: { asOf, days, from },   // seconds, how many days count, how far back is known
  changes: { since, base, lines: { 4: [[10, 12]] }, removed, unseen },   // with --since
  skipped: 16               // files left out
}
```

A reference is `distance, length, target, from`:

- `distance`: how far it begins after the one before it, in UTF-16 units of `s`; the first counts from 0.
- `length`: of the name.
- `target`: a symbol, or `-1 - file` for a whole file.
- `from`: the symbol it stands in, or -1.
