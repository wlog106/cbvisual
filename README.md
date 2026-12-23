# cbvisual

A map of a codebase that you can zoom, from the architecture down to the source text.

Everything lies on one canvas. From far away you see packages and which ones lean on which. Closer in, a package opens
into files, files into functions, and at the end you are reading the code itself. Nothing is a separate page, so you
always know where you are.

```bash
npm install
node bin/cbvisual.js path/to/repo
```

This writes `<repo>.map.html`: one file with the map, the source and the viewer in it. It opens offline in any browser.
It also contains all of the repository's source, so share it only where you would share the repository.

## Reading the map

- **Arrows** point from the code that uses something to the code it uses. Users are placed above and to the left of what
  they use, so foundations collect at the bottom right. Dashed arrows go against that order, which means there is a cycle.
- **Size** follows the amount of code, but less than proportionally, so small packages stay visible.
- **Colour** only tells neighbours apart, as on a political map. Grey means tests, generated code or docs.

| Do this | To |
| --- | --- |
| Scroll, pinch, or `+` and `-` | Zoom |
| Drag, or the arrow keys | Move |
| Click a box | See what it uses (orange) and what uses it (blue) |
| Double-click | Go in |
| Click a name in the source | Go to its definition |
| `/` or `Ctrl K` | Find a file or symbol |
| `Alt ←` and `Alt →` | Go back and forward |
| `0` | See the whole map |

The switches for light and dark, and for English and Chinese, are at the foot of the panel.

## Languages

Go, C, C++, Python, JavaScript, TypeScript, Rust, Java and Bash get symbols and arrows. Other text files are shown
without them.

For Go, every reference is compared with the Go type checker in CI. On CrowdSec (about 200,000 lines of Go) 99.9% of
the references are found and 99.97% of those reported are right. The other languages are resolved by scope and imports,
without types; when a name is ambiguous the arrow is left out.

## Options

```
cbvisual <folder>
  -o, --out <file>   output file (default: <name>.map.html)
      --site <dir>   write index.html and data.json instead of one file
      --name <name>  title of the map (default: the folder's name)
  -v, --verbose      list the files that were left out
```

Fonts: Barlow Semi Condensed and JetBrains Mono, both under the SIL Open Font License (see `viewer/fonts`).
