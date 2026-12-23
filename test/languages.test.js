// Each case is a tiny project. A use is marked by the token and its line; the expectation is
// the line of its definition, or null where no arrow may be drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyse } from '../src/analyse.js';

async function check(files, expect) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbv-'));
  try {
    for (const [p, src] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), src);
    }
    const { table } = await analyse(dir);
    const got = {};
    for (const f of table.files)
      for (const [o, l, t] of f.refs) {
        const s = t < 0 ? null : table.syms[t];
        got[`${f.path}:${f.ix.pos(o)[0] + 1} ${f.src.slice(o, o + l)}`] = s
          ? `${s.file.path}:${s.line + 1}`
          : table.files[~t].path;
      }
    for (const [use, def] of Object.entries(expect))
      assert.equal(got[use] ?? null, def, `${use}\n${JSON.stringify(got, null, 1)}`);
    return table;
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

test('go: methods through fields, returns, embedding, interfaces and ranges', () =>
  check(
    {
      'go.mod': 'module ex.com/app\n',
      'main.go': `package main
import (
	"fmt"
	db "ex.com/app/store"
)
type App struct { store *db.Store; items []db.Item }
func (a *App) Run() error {
	conn, err := a.store.Open("x")
	conn.Close()
	for _, it := range a.items { it.Name() }
	var r db.Reader = a.store
	r.Read()
	fmt.Println(err)
	a.store.Lock()
	return nil
}
func main() { app := &App{store: db.New()}; app.Run() }
`,
      'store/store.go': `package store
type base struct{}
func (b *base) Lock() {}
type Store struct { base }
type Conn struct{}
func New() *Store { return &Store{} }
func (s *Store) Open(n string) (*Conn, error) { return nil, nil }
func (c *Conn) Close() {}
type Item struct{}
func (i Item) Name() string { return "" }
type Reader interface {
	Read()
}
func (s *Store) Read() {}
`,
    },
    {
      'main.go:8 Open': 'store/store.go:7',
      'main.go:9 Close': 'store/store.go:8',
      'main.go:10 Name': 'store/store.go:10',
      'main.go:12 Read': 'store/store.go:12',
      'main.go:14 Lock': 'store/store.go:3',
      'main.go:17 New': 'store/store.go:6',
      'main.go:17 Run': 'main.go:7',
      'main.go:13 Println': null,
      'main.go:17 store': null,
    },
  ));

test('go: a local variable hides a package-level name', () =>
  check(
    {
      'go.mod': 'module m\n',
      'a.go':
        'package m\nfunc size() int { return 1 }\nfunc f() int {\n\tsize := 2\n\treturn size\n}\nfunc g() int { return size() }\n',
    },
    { 'a.go:5 size': null, 'a.go:7 size': 'a.go:2' },
  ));

test('go: newer syntax: new(value), iterators, range over functions', () =>
  check(
    {
      'go.mod': 'module m\n',
      'item/item.go':
        'package item\n\ntype Item struct{ Next *Item }\n\nfunc (i Item) Name() string { return "" }\nfunc (i Item) ID() int { return 1 }\nfunc Value() int { return 2 }\n',
      'a.go': `package m

import (
	"iter"

	"m/item"
)

func seq() iter.Seq[item.Item]                         { return nil }
func pairs() iter.Seq2[int, *item.Item]                { return nil }
func each(yield func(string, item.Item) bool)          {}
func name(item *item.Item, counts map[string]int) *int {
	for it := range seq() {
		it.Name()
	}
	for _, it := range pairs() {
		it.ID()
	}
	for _, it := range each {
		it.Name()
	}
	p := new(item.Next.ID())
	_ = counts[*item.Value]
	_ = new("text about item.Item here")
	return p
}
func local() {
	type pair struct{ left item.Item }
	for _, p := range []pair{{}} {
		p.left.Name()
	}
}
`,
    },
    {
      'a.go:14 Name': 'item/item.go:5',
      'a.go:17 ID': 'item/item.go:6',
      'a.go:20 Name': 'item/item.go:5',
      'a.go:22 ID': 'item/item.go:6',
      'a.go:23 Value': null,
      'a.go:24 Item': null,

      'a.go:30 Name': 'item/item.go:5',
    },
  ));

test('go: of platform variants, the one Linux builds is shown', () =>
  check(
    {
      'go.mod': 'module m\n',
      'a_windows.go': 'package m\n\nfunc open() {}\n',
      'b.go': '//go:build !windows && (amd64 || arm64)\n\npackage m\n\nfunc open() {}\n',
      'c.go': '//go:build !linux\n\npackage m\n\nfunc shut() {}\n',
      'd.go': 'package m\n\nfunc use() { open(); shut() }\n',
      'e_linux.go': 'package m\n\nfunc shut() {}\n',
    },
    { 'd.go:3 open': 'b.go:5', 'd.go:3 shut': 'e_linux.go:3' },
  ));

test('go: tools marked ignore and future versions do not take over a package', () =>
  check(
    {
      'go.mod': 'module m\n\ngo 1.26\n',
      'p/gen.go': '//go:build ignore\n\npackage main\n\nfunc table() {}\nfunc main() { table() }\n',
      'p/new.go': '//go:build go1.28\n\npackage p\n\nfunc Read() {}\n',
      'p/old.go': '//go:build !go1.28\n\npackage p\n\nfunc Read() {}\n',
      'p/p.go':
        '// Code generated by gen.go. DO NOT EDIT.\n\npackage p\n\nvar table = 1\n\nfunc Get() int { Read(); return table }\n',
      'main.go': 'package main\n\nimport "m/p"\n\nfunc main() { p.Get(); p.Read() }\n',
    },
    {
      'p/p.go:7 table': 'p/p.go:5',
      'p/p.go:7 Read': 'p/old.go:5',
      'p/gen.go:6 table': 'p/gen.go:5',
      'main.go:5 Get': 'p/p.go:7',
      'main.go:5 Read': 'p/old.go:5',
    },
  ));

test('c: headers resolve to definitions, statics stay private', () =>
  check(
    {
      'src/ring.h': 'typedef struct ring { int n; } ring_t;\nint ring_push(ring_t *r, int v);\n#define CAP 16\n',
      'src/ring.c':
        '#include "ring.h"\nstatic int check(ring_t *r) { return r->n < CAP; }\nint ring_push(ring_t *r, int v) {\n  return check(r);\n}\n',
      'src/main.c':
        '#include <stdio.h>\n#include "ring.h"\nstatic int check(void) { return 0; }\nint main(void) {\n  ring_t r;\n  ring_push(&r, CAP);\n  check();\n  printf("x");\n}\n',
    },
    {
      'src/ring.c:4 check': 'src/ring.c:2',
      'src/main.c:6 ring_push': 'src/ring.c:3',
      'src/main.c:7 check': 'src/main.c:3',
      'src/main.c:5 ring_t': 'src/ring.h:1',
      'src/main.c:6 CAP': 'src/ring.h:3',
      'src/main.c:8 printf': null,
      'src/main.c:2 "ring.h"': 'src/ring.h',
    },
  ));

test('c++: out-of-class methods and typed receivers', () =>
  check(
    {
      'q.hpp':
        'namespace a {\nclass Queue {\n public:\n  void push(int v);\n  int size() { return n_; }\n private:\n  int n_;\n};\n}\n',
      'q.cpp':
        '#include "q.hpp"\nnamespace a {\nvoid Queue::push(int v) {\n  n_ += size();\n}\n}\nint main() {\n  a::Queue q;\n  q.push(1);\n}\n',
    },
    { 'q.cpp:9 push': 'q.hpp:4', 'q.cpp:8 Queue': 'q.hpp:2' },
  ));

test('python: imports, self, constructors and attributes', () =>
  check(
    {
      'app/__init__.py': '',
      'app/db.py':
        'class Base:\n    def close(self):\n        pass\n\nclass Store(Base):\n    def fetch(self, k):\n        return self.close()\n\ndef connect(url):\n    return Store()\n\nLIMIT = 3\n',
      'app/main.py':
        'from .db import connect, Store as S\nfrom app import db\nimport os\n\nclass App:\n    def __init__(self):\n        self.s = S()\n    def run(self):\n        self.s.fetch(1)\n        self.stop()\n        connect("x")\n        db.connect("y")\n        os.getcwd()\n        return db.LIMIT\n    def stop(self):\n        run = 1\n        return run\n\ndef main():\n    a = App()\n    a.run()\n',
    },
    {
      'app/main.py:7 S': 'app/db.py:5',
      'app/main.py:9 fetch': 'app/db.py:6',
      'app/main.py:10 stop': 'app/main.py:15',
      'app/main.py:11 connect': 'app/db.py:9',
      'app/main.py:12 connect': 'app/db.py:9',
      'app/main.py:14 LIMIT': 'app/db.py:12',
      'app/main.py:21 run': 'app/main.py:8',
      'app/main.py:17 run': null,
      'app/db.py:7 close': 'app/db.py:2',
      'app/main.py:13 getcwd': null,
    },
  ));

test('a field is not mistaken for a method of the same name in another class', async () => {
  const js =
    'class A {\n  constructor() { this.changes = 1; this.other = 2; }\n  go() { return this.changes + this.other.changes(); }\n}\nclass B {\n  changes() {}\n}\n';
  await check({ 'a.js': js }, { 'a.js:2 changes': null, 'a.js:3 changes': 'a.js:6' });
  const py =
    'class A:\n    def __init__(self):\n        self.changes = 1\n    def go(self):\n        return self.changes\n\nclass B:\n    def changes(self):\n        pass\n';
  await check({ 'a.py': py }, { 'a.py:3 changes': null, 'a.py:5 changes': null });
});

test('typescript: named, default, namespace and re-exported imports', () =>
  check(
    {
      'src/util/index.ts': "export * from './fmt';\nexport { default as Cache } from './cache';\n",
      'src/util/fmt.ts': 'export const pad = (s: string) => s;\nexport interface Opts { a: number }\n',
      'src/util/cache.ts':
        'export default class LRU {\n  get(k: string) { return this.touch(k); }\n  touch(k: string) { return k; }\n}\n',
      'src/main.ts':
        "import { pad, Cache, type Opts } from './util';\nimport * as fmt from './util/fmt.js';\nimport React from 'react';\nconst c = new Cache();\nexport function run(o: Opts) {\n  const pad2 = pad('x');\n  c.touch('a');\n  return fmt.pad(pad2);\n}\nfunction shadow(pad: number) {\n  return pad;\n}\n",
    },
    {
      'src/main.ts:6 pad': 'src/util/fmt.ts:1',
      'src/main.ts:4 Cache': 'src/util/cache.ts:1',
      'src/main.ts:5 Opts': 'src/util/fmt.ts:2',
      'src/main.ts:7 touch': 'src/util/cache.ts:3',
      'src/main.ts:8 pad': 'src/util/fmt.ts:1',
      'src/main.ts:11 pad': null,
      'src/util/cache.ts:2 touch': 'src/util/cache.ts:3',
    },
  ));

test('javascript: require and CommonJS', () =>
  check(
    {
      'lib/a.js': 'function go() {}\nmodule.exports = { go };\n',
      'index.js': "const { go } = require('./lib/a');\nconst a = require('./lib/a');\ngo();\na.go();\n",
    },
    { 'index.js:3 go': 'lib/a.js:1', 'index.js:4 go': 'lib/a.js:1' },
  ));

test('rust: modules, impls, traits and macros', () =>
  check(
    {
      'Cargo.toml': '[package]\nname = "x"\n',
      'src/main.rs':
        'mod ring;\nuse crate::ring::{Ring, make};\nfn main() {\n    let r = Ring::new();\n    r.push(1);\n    make();\n    ring::make();\n}\n',
      'src/ring.rs':
        'pub struct Ring { n: u32 }\nimpl Ring {\n    pub fn new() -> Self { Ring { n: 0 } }\n    pub fn push(&self, v: u32) { self.grow(); }\n    fn grow(&self) {}\n}\npub fn make() -> Ring { Ring::new() }\n',
    },
    {
      'src/main.rs:4 new': 'src/ring.rs:3',
      'src/main.rs:5 push': 'src/ring.rs:4',
      'src/main.rs:6 make': 'src/ring.rs:7',
      'src/main.rs:7 make': 'src/ring.rs:7',
      'src/ring.rs:4 grow': 'src/ring.rs:5',
      'src/main.rs:4 Ring': 'src/ring.rs:1',
      'src/main.rs:1 ring': 'src/ring.rs',
    },
  ));

test('java: typed fields, locals and static calls', () =>
  check(
    {
      'src/com/x/App.java':
        'package com.x;\nimport com.x.db.Store;\npublic class App {\n  private Store store = new Store();\n  void run() {\n    store.open();\n    Helper h = Helper.make();\n    h.go();\n    run2();\n  }\n  void run2() {}\n}\n',
      'src/com/x/Helper.java': 'package com.x;\nclass Helper {\n  static Helper make() { return null; }\n  void go() {}\n}\n',
      'src/com/x/db/Store.java': 'package com.x.db;\npublic class Store {\n  public void open() {}\n}\n',
    },
    {
      'src/com/x/App.java:6 open': 'src/com/x/db/Store.java:3',
      'src/com/x/App.java:7 make': 'src/com/x/Helper.java:3',
      'src/com/x/App.java:8 go': 'src/com/x/Helper.java:4',
      'src/com/x/App.java:9 run2': 'src/com/x/App.java:11',
    },
  ));

test('bash: functions in sourced files', () =>
  check(
    {
      'lib.sh': 'log_info() { echo "$1"; }\n',
      'run.sh': '. ./lib.sh\nlog_info hi\nls\n',
    },
    { 'run.sh:2 log_info': 'lib.sh:1', 'run.sh:3 ls': null },
  ));

/** Pairs of "sub > base" by name, for types only. */
const kinOf = (table) =>
  table.kin
    .map(([a, b]) => [table.syms[a], table.syms[b]])
    .filter(([, b]) => /^(class|interface|type)$/.test(b.kind))
    .map(([a, b]) => `${a.name} > ${b.name}`)
    .sort();

test('go: a type implements an interface only when every method fits', async () => {
  const table = await check(
    {
      'go.mod': 'module m\n',
      'api/api.go': `package api

import "io"

type Item = string
type Source interface {
	io.Closer
	Get(name string) (Item, error)
}
type Sealed interface {
	Name() string
	private()
}
type Base struct{}

func (Base) private() {}

type Number interface{ ~int | ~float64 }
type Nothing interface{}
`,
      'a.go': `package m

import (
	"m/api"
	"os"
)

type Good struct{ *os.File }

func (g *Good) Close() error                      { return nil }
func (g *Good) Get(name string) (string, error)   { return "", nil }

type WrongArgs struct{}

func (WrongArgs) Close() error                    { return nil }
func (WrongArgs) Get(names ...string) (string, error) { return "", nil }

type ByEmbedding struct {
	Good
	api.Base
}

func (ByEmbedding) Name() string { return "" }

type Unsealed struct{}

func (Unsealed) Name() string { return "" }
func (Unsealed) private()     {}

type Twice struct {
	Good
	Copy
}
type Copy struct{ Good }

type Clash struct {
	Good
	WrongArgs
}
`,
    },
    {},
  );
  assert.deepEqual(kinOf(table), [
    'ByEmbedding > Sealed',
    'ByEmbedding > Source',
    'Copy > Source',
    'Good > Source',
    'Twice > Source',
  ]);
});

test('classes know what they extend, in every language that has them', async () => {
  const cases = [
    {
      'a.py': 'class A: pass\nclass B(A): pass\n',
      'b.py': 'import a\nfrom a import B as C\nclass A(a.A): pass\nclass D(C, dict): pass\n',
    },
    {
      'a.ts': 'export interface I extends J {}\nexport interface J {}\n',
      'b.ts':
        "import { I } from './a';\nimport * as a from './a';\nclass A<T> {}\nclass B extends A<string> implements I, a.J {}\n",
    },
    { 'a.js': 'class A {}\nclass B extends A {}\n' },
    { 'A.java': 'package p;\ninterface I {}\nclass A {}\nclass B extends A implements I {}\ninterface K extends I {}\n' },
    { 'a.cpp': 'namespace n { struct A {}; }\nstruct T {};\nclass B : public n::A, private T {};\n' },
    { 'src/lib.rs': 'trait T {}\nstruct S;\nimpl T for S {}\nimpl Clone for S {}\n' },
  ];
  const got = [];
  for (const files of cases) got.push(kinOf(await check(files, {})));
  assert.deepEqual(got, [
    ['A > A', 'B > A', 'D > B'],
    ['B > A', 'B > I', 'B > J', 'I > J'],
    ['B > A'],
    ['B > A', 'B > I', 'K > I'],
    ['B > A', 'B > T'],
    ['S > T'],
  ]);
});
