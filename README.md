# cbvisual

A map of a codebase that you can zoom, from the architecture down to the source text.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/map-dark.webp">
  <img src="docs/map-light.webp" alt="A map of CrowdSec: packages as coloured areas, with arrows from users to what they use">
</picture>

Everything lies on one canvas. From far away you see packages and which ones lean on which. Closer in, a package opens
into files, files into functions, and at the end you are reading the code itself. Nothing is a separate page, so you
always know where you are.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/code-dark.webp">
  <img src="docs/code-light.webp" alt="The same map, zoomed in until one function can be read">
</picture>

<sup>Both pictures show [CrowdSec](https://github.com/crowdsecurity/crowdsec) 1.8.3.</sup>

```bash
npm install
node bin/cbvisual.js path/to/repo
```

This writes `<repo>.map.html`: one file with the map, the source and the viewer in it. It opens offline, in Chrome, Firefox and Safari.
It also contains all of the repository's source, so share it only where you would share the repository.

```bash
node bin/cbvisual.js path/to/repo --serve         # follows the code while you work on it
node bin/cbvisual.js path/to/repo --since main    # marks what a branch has changed
```

## Reading the map

- **Arrows** point from the code that uses something to the code it uses. Users are placed above and to the left of what
  they use, so foundations collect at the bottom right. Where two parts use each other, the arrow for
  the lesser of the two ways is dashed.
  Only the strongest are drawn, and the slider in the panel sets how many. Inside a folder, they are those between the
  things in it. Around a selected box, a small tag names what is too small for a name, or lies out of view: click it to
  go there.
- **Size** follows the amount of code, but less than proportionally, so small packages stay visible.
- **Colour** only tells neighbours apart, as on a political map. Grey means tests, docs, or code that is generated or
  other people's. Tests, docs and third-party code are off at first: the switches are in the panel.
- In a git checkout, **Colour** at the bottom (or the key `c`) can also show the history: when each file last changed, or
  in how many commits of the last year. The panel then lists the files that change most often.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/history-dark.webp">
  <img src="docs/history-light.webp" alt="The same map coloured by the last change: a few dark violet files among many pale ones">
</picture>

New to a codebase? **Show me around** (or the key `t`) leads through it in a few stops: where the program starts, a path from there
to its core, what much of it stands on, and the type that it all turns on.

| Do this | To |
| --- | --- |
| Scroll, pinch, or `+` and `-` | Zoom |
| Drag, or the arrow keys | Move |
| Click a box | See what it uses (orange) and what uses it (blue) |
| Click an arrow | See the references that it stands for |
| Double-click, or `Enter` | Go in |
| `Tab` and `Shift Tab` | Select the box after or before this one |
| `Backspace` | Go out |
| Click a name in the source | Go to its definition |
| `/` or `Ctrl K` | Search names and text: `parse`, `Config.Load`, `scan.js:40`, `"only this text"` |
| `Alt ←` and `Alt →`, or the browser's Back | Go back and forward |
| `0` | See the whole map |
| `?` | List all keys |

The panel of the whole map says what the parts are for, names folders that **use each other** and files that **change often while many use them**, and finds functions that
nothing names. That of a function lists what it uses, by number or **in order**, where each call unfolds into what is
called there, and says how many more depend on it through others. Where a function goes on in the next column of its
file, a tag at the foot leads there, and so does Page Down.

Whatever is selected has two buttons in the panel. **Find a path…** shows the shortest way in which one thing reaches
another, through calls, implementations and types. **Show only neighbours** leaves out everything that has nothing to
do with it. The address of the page follows both the selection and a path, so a link shows somebody else the same.
Written by hand it may also end in a line, as in `#src/scan.js:40`. `p`, or the last button beside the map, **saves a
picture** of what you see, with a line that says what the colours mean.

Deep inside, a small map in the corner shows where you are; click or drag on it to go elsewhere.

The switches for light and dark, and for English and Chinese, are at the foot of the panel.

## How far the arrows can be trusted

Go, C, C++, C#, Python, JavaScript, TypeScript, Rust, Java, PHP, Bash and zsh get symbols and arrows, and so do Vue and Svelte components: their scripts, and what
the markup uses. Other text files are
shown without them. The rule is that a missing arrow is better than a wrong one: when a name cannot be settled, none is drawn.

Where a language has a tool that knows for certain, the arrows are compared with it, name by name. CI repeats that on
some of these packages for every change:

| Language | Compared with | On | Arrows that are right | Uses that have one |
| --- | --- | --- | --- | --- |
| Go | the Go type checker | CrowdSec, Hugo, Prometheus, x/tools | 100.0% | 99.7 to 99.97% |
| Markup of Vue and Svelte | their own compilers | Immich, koel, Uptime Kuma, Carbon, Bits UI, Flowbite and 3 more | 100.0% | 99.9% |
| TypeScript, JavaScript | the TypeScript checker | zod, RxJS, Svelte, ESLint and 5 more | 99.4% | 95.5% |
| Python | pyright | httpx, Jinja, Rich, Scrapy, Flask, Requests | 99.8% | 96.0% |
| Rust | rustdoc | regex, jiff, winnow, bytes, hashbrown and 6 more | 99.9% | 92.2% |
| Java | javac | Guava, Jackson, Gson, Commons Collections and 2 more | 99.9% | 93.4% |
| C# | Roslyn | Newtonsoft.Json, ImageSharp, NUnit, Npgsql, Polly and 24 more | 100.0% | 99.9% |
| PHP | PHPStan | Laravel, Composer, PHPUnit, Doctrine ORM, Twig, Symfony Console and 6 more | 99.9% | 99.7% |
| C | libclang | libgit2, zstd, Lua, zlib, nanoMODBUS | 96.7% | 95.0% |
| C++ | libclang | LevelDB, double-conversion, spdlog, nlohmann/json | 98.9% | 92.3% |

In C and C++, most of the wrong ones point into another `#if` branch than the build that they were compared with.
LevelDB and double-conversion, which have few of them, reach 99.9%. Mistakes found in these packages were mended, so
others may do a little worse. Bash is checked only on small cases.

## Options

```
cbvisual <folder>
  -o, --out <file>   output file (default: <name>.map.html in the current folder)
      --site <dir>   write index.html and data.json into a folder instead
      --serve        show the map in the browser and redraw it when the code changes
      --port <n>     port for --serve (default: 4170)
      --since <rev>  mark what changed since a git revision, e.g. main or HEAD~5
      --name <name>  title of the map (default: the folder's name)
      --include <p>  only these files, e.g. src/ or '*.go'; may be given more than once
      --exclude <p>  not these files; a file .cbvisualignore can list them too
      --untracked    also files that git does not track yet (--serve always shows them)
      --force        replace files that are not maps
  -v, --verbose      list the files that were left out, and lines that seem to hold a key
      --version      show the version
  -h, --help         show this text
```

### What ends up in a map

A map carries the text of the files on it, so think of it as a copy of the code before you pass it on.

- In a git checkout it holds the files that git tracks. New ones count with `--untracked`, and in the live map of
  `--serve`, which only this machine can open. In a plain folder it holds everything a `.gitignore` there does not name.
- Of the history it holds dates and numbers of commits, and no names or messages. A clone made with `--depth 1` has none.
  Commits listed in `.git-blame-ignore-revs` do not count, nor do files that were only moved. A merge counts for
  what it changes itself.
- Files that look like passwords or keys (`.env`, `*.pem`, `secrets.yaml`, …) are always left out, and so is any text
  file with a private key in it, also in base64. A program with a key in it stays on the map; where
  the key looks like one of Amazon, GitHub, GitLab, Google, Slack, Stripe or npm, the command says so when it writes a map, and `-v` says where.
- `--include`, `--exclude` and a file called `.cbvisualignore` take patterns as in `.gitignore`. `-v` lists what was left
  out, and why.

Fonts: Barlow Semi Condensed and JetBrains Mono, both under the SIL Open Font License (see `viewer/fonts`).

`docs/model.md` describes the data in a map, for other programs. `CHANGELOG.md` says what is new.
