# Changelog

What one notices when using it. Every commit says more.

## Not released yet

- **Show me around** (`t`): a short tour from where the program starts to what it all turns on, with a few words at each stop.
- C and C++: no arrow from afar between a file and its own header, so those between different things are seen.
- Rust: crates are known by their names also where `authors` stand before it in `Cargo.toml`, or `[lib]` names another file.
- Entry points: what `npm start` runs counts, and the programs from which most of the code is reached come first.
- **Search finds text**, not names only. `"in quotes"` searches the text alone.
- **Calls in order**: the panel of a function lists what it calls as it is written, and each call unfolds.
- **What is in here**: folders say what their parts are for. Where no path leads from one thing to another, the panel names
  the function that sets both going.
- The panel says **how far a change reaches**: how many depend on a thing through others.
- A function that goes on in the next column says at which line; Page Down reads on there.
- A path has an address of its own, to send to somebody.
- **Third-party code** (`vendor`, `third_party`, `deps` with licences of their own, and the like) is a kind of its own, and off at first. Go's imports lead there.
- Go projects without a `go.mod` get the arrows between their packages, and very large ones are read in two thirds of the time.
- **Worth a look**: folders that use each other, and functions whose name stands nowhere else, and
  files that change often while many others use them.
- **Save a picture** of what is on the map (`p`).
- A small key explains the arrows and frames that are on the map. Colours by last change and by number of commits.
- **Vue and Svelte** components are code like any other: what their markup uses has its arrows, with
  `<script setup>` or without, and `this.$refs.dialog.show()` leads into the dialog. Stores of Pinia have their actions.
- TypeScript projects get the arrows that their `tsconfig.json` has names for (`@/x`, `src/x`).
- TypeScript: what stands in a decorator is used; `abstract` methods are there to be called; `Logger.log` is not the `log` of a
  logger.
- Java: of several methods with one name, the types of what is given decide which one is meant.
- zsh files show all of their functions.
- Folders are called by what they are, `servlet` and not `servlet/src/com/google/inject/servlet`, and what everything
  uses no longer takes all the arrows.
- C# and PHP, beside Go, TypeScript, JavaScript, Python, Rust, Java, C, C++ and shell scripts.
- A map says when it holds what looks like a key, and when git would take it in. Files with secrets are left out.
- `--include`, `--exclude`, `.cbvisualignore`, `--untracked`, `--since`, `--serve`.
