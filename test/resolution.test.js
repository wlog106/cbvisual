// What each arrow should point at, language by language. Every case here once went wrong, or is the
// kind of thing that a resolver working by name alone gets wrong. Lines count from 1; an arrow is
// written as 'file:line name', and null means that there must be none.
import test from 'node:test';
import { check, text } from './helpers.js';

test('ts: export * as ns is a name, not a wildcard', () =>
  check(
    {
      're.ts': 'export const str = /x/;\n',
      'schema.ts': 'export function str() {}\n',
      'all.ts': text`
export * as re from './re';
export * from './schema';
`,
      'main.ts': text`
import * as z from './all';
z.str();
z.re.str;
`,
    },
    { 'main.ts:2 str': 'schema.ts:1' },
  ));

test('ts: a member of an interface is an owner too', () =>
  check(
    {
      'v4.ts': text`
export interface Schema { nullable(): Schema }
export declare function make(): Schema;
`,
      'v3.ts': 'export class Old { nullable() {} }\n',
      'main.ts': text`
import { make } from './v4';
make().nullable();
`,
    },
    { 'main.ts:2 nullable': null },
  ));

test('js: methods that built-in types have belong to nobody', () =>
  check(
    {
      'rules.js': 'class Rules { forEach(fn) {} }\n',
      'main.js': text`
function run(list) {
  list.forEach(String);
}
`,
    },
    { 'main.js:2 forEach': null },
  ));

test('ts: type parameters', () =>
  check(
    {
      'h.ts': 'export type Id<T> = T;\n',
      'm.ts': text`
import type { Id } from './h';
export interface Store<T, Id> {
  get(key: Id): T;
}
export type U = Id<string>;
interface Opts { a: 1 }
export function f<T extends Opts>(x: T) {}
`,
    },
    { 'm.ts:3 Id': null, 'm.ts:5 Id': 'h.ts:1', 'm.ts:7 Opts': 'm.ts:6' },
  ));

test('ts: names in signatures, mapped types and infer', () =>
  check(
    {
      'm.ts': text`
export type State = { a: number };
export function options() {}
export function Box<State>(s: State): State { return s; }
export type Fn = (options: string) => void;
type M = { [options in keyof State]: 1 };
type C<T> = T extends infer State ? State : never;
`,
    },
    { 'm.ts:3 State': null, 'm.ts:4 options': null, 'm.ts:5 options': null, 'm.ts:5 State': 'm.ts:1', 'm.ts:6 State': null },
  ));

test('js: a local declared further down', () =>
  check(
    {
      'm.js': text`
function spring() {}
function go() {
  const tick = () => spring.x;
  const spring = { x: 1 };
  return tick;
}
function size() {}
function up(c) {
  if (c) { var size = 2; }
  return size;
}
const f = function spring() { return spring; };
`,
    },
    { 'm.js:3 spring': null, 'm.js:10 size': null, 'm.js:12 spring': null },
  ));

test('ts: a local type alias', () =>
  check(
    {
      'm.ts': text`
const args = 1;
function t() {
  type args = string;
  let a: args;
}
`,
    },
    { 'm.ts:4 args': null },
  ));

test('js: imported and re-exported names are uses', () =>
  check(
    {
      'x.js': text`
export function a() {}
export default function b() {}
`,
      'index.js': "export { a } from './x.js';\n",
      'm.js': "import b from './x.js';\n",
      'y.cjs': text`
function c() {}
module.exports = { c };
`,
      'n.cjs': "const { c } = require('./y.cjs');\n",
    },
    { 'index.js:1 a': 'x.js:1', 'm.js:1 b': 'x.js:2', 'n.cjs:1 c': 'y.cjs:1' },
  ));

test('js: imports of package.json, a word as an alias', () =>
  check(
    {
      'package.json': '{ "name": "p", "imports": { "#b": "./src/b.js", "#lib/*": "./lib/*.js" } }',
      'src/b.js': text`
export function id() {}
const yes = 1;
export { yes as true };
`,
      'lib/z.js': 'export function z() {}\n',
      'src/m.js': text`
import * as b from '#b';
import { z } from '#lib/z';
b.id();
b.true;
z();
`,
    },
    { 'src/m.js:3 id': 'src/b.js:1', 'src/m.js:4 true': 'src/b.js:2', 'src/m.js:5 z': 'lib/z.js:1' },
  ));

test('js: an object as the default export', () =>
  check(
    {
      'u.js': text`
const isDate = (v) => v;
export default { isDate };
`,
      'm.js': text`
import utils from './u.js';
utils.isDate(1);
`,
    },
    { 'm.js:2 isDate': 'u.js:1' },
  ));

test('js: super, private methods, an import for its effects', () =>
  check(
    {
      'm.js': text`
import './side.js';
class Base { close() {} }
class A extends Base {
  stop() { super.close(); this.#go(); }
  #go() { helper(); }
}
class B { #go() {} }
`,
      'side.js': 'export function helper() {}\n',
    },
    { 'm.js:4 close': 'm.js:2', 'm.js:4 #go': 'm.js:5', 'm.js:5 helper': null },
  ));

test('js: functions assigned to something', () =>
  check(
    {
      'a.js': text`
function Queue() {}
Queue.prototype.push = function () { this.grow(); };
Queue.prototype.grow = function () {};
exports.go = function () {};
const app = {};
app.listen = function listen() {};
module.exports.stop = () => 1;
`,
      'b.js': text`
const a = require('./a.js');
a.go();
a.stop();
`,
      'c.js': 'module.exports = { alpha() {}, beta: function () {} };\n',
      'd.mjs': 'export default function () {}\n',
      'e.mjs': text`
import d from './d.mjs';
d();
`,
    },
    { 'a.js:2 grow': 'a.js:3', 'b.js:2 go': 'a.js:4', 'b.js:3 stop': 'a.js:7', 'e.mjs:2 d': 'd.mjs:1' },
  ));

test('ts: types through fields, calls and factories', () =>
  check(
    {
      'a.ts': text`
export class Base {
  parse() {}
  opt(): Opt<this> { return null as any; }
  self() { return this; }
}
export class Opt<T> extends Base {}
export class Str extends Base {
  static create = (): Str => new Str();
}
const stringType = Str.create;
export { stringType as string };
export class Sub {
  constructor(private src: Base | undefined) {}
  async load(): Promise<Str> { return new Str(); }
  run() { this.src?.parse(); }
}
`,
      'm.ts': text`
import * as z from './a';
z.string().opt().parse();
const s = z.string();
s.self().parse();
async function go(x: z.Sub) {
  (await x.load()).parse();
}
`,
    },
    {
      'm.ts:2 opt': 'a.ts:3',
      'm.ts:2 parse': 'a.ts:2',
      'm.ts:4 parse': 'a.ts:2',
      'm.ts:6 parse': 'a.ts:2',
      'a.ts:15 parse': 'a.ts:2',
    },
  ));

test('ts: names of a namespace do not replace those of the file', () =>
  check(
    {
      'm.ts': text`
export type Entry = 1;
export namespace Linter {
  export type Entry = 2;
}
type A = Entry;
type B = Linter.Entry;
`,
    },
    { 'm.ts:5 Entry': 'm.ts:1', 'm.ts:6 Entry': 'm.ts:3' },
  ));

test('js: types in comments', () =>
  check(
    {
      'p.js': text`
export class Parser {
  eat() {}
}
`,
      'm.js': text`
/** @import { Parser } from './p.js' */
/**
 * @param {Parser} parser
 * @param {import('./p.js').Parser} other
 */
export function read(parser, other) {
  parser.eat();
  other.eat();
}
`,
    },
    { 'm.js:7 eat': 'p.js:2', 'm.js:8 eat': 'p.js:2' },
  ));

test('ts: methods of interfaces, and fields that hide them', () =>
  check(
    {
      't.ts': text`
export interface Clock {
  now(): number;
  tick(n: number): void;
  tick(n: string): void;
  inner: Clock;
}
export type Shape = { area(): number };
`,
      'm.ts': text`
import type { Clock, Shape } from './t';
export function go(c: Clock, s: Shape) {
  c.now();
  c.inner.tick(1);
  s.area();
}
class Fake implements Clock {
  now: () => number = () => 1;
  tick() { this.now(); }
  inner = this;
}
`,
    },
    { 'm.ts:3 now': 't.ts:2', 'm.ts:4 tick': 't.ts:3', 'm.ts:5 area': 't.ts:7', 'm.ts:9 now': 'm.ts:8' },
  ));

test("py: a field is not another class's method", () =>
  check(
    {
      'parser.py': text`
class Parser:
    def __init__(self):
        self.stream = []
    def go(self):
        return self.stream
`,
      'env.py': text`
class Template:
    def stream(self):
        pass
`,
    },
    { 'parser.py:3 stream': null, 'parser.py:5 stream': null },
  ));

test('py: a receiver of unknown type, and two that could own the name', () =>
  check(
    {
      'm.py': text`
class Request:
    def __init__(self):
        self.headers = {}
class Client:
    @property
    def headers(self):
        return {}
def show(r):
    return r.headers
`,
    },
    { 'm.py:9 headers': null },
  ));

test('py: imports inside functions', () =>
  check(
    {
      'a.py': text`
def run():
    pass
`,
      'b.py': text`
def run():
    pass
`,
      'm.py': text`
def one():
    from a import run
    run()
def two():
    from b import run
    run()
`,
    },
    { 'm.py:3 run': 'a.py:1', 'm.py:6 run': 'b.py:1', 'm.py:2 run': 'a.py:1' },
  ));

test('py: a package with a json.py still imports the library', () =>
  check(
    {
      'app/__init__.py': '',
      'app/json.py': text`
def loads(s):
    return s
`,
      'app/main.py': text`
import json
json.loads("x")
`,
      'tool/helper.py': text`
def f():
    pass
`,
      'tool/run.py': text`
import helper
helper.f()
`,
    },
    { 'app/main.py:2 loads': null, 'tool/run.py:2 f': 'tool/helper.py:1' },
  ));

test('py: names of the class body, properties, match', () =>
  check(
    {
      'm.py': text`
def value():
    return 1
name = "m"
class A:
    name = "a"
    label = name + "x"
    @property
    def value(self):
        return 1
    @value.setter
    def value(self, v):
        pass
def m(x):
    match x:
        case [value, *name]:
            print(value, name)
        case A():
            pass
`,
    },
    {
      'm.py:6 name': null,
      'm.py:10 value': 'm.py:8',
      'm.py:15 value': null,
      'm.py:16 value': null,
      'm.py:16 name': null,
      'm.py:17 A': 'm.py:4',
    },
  ));

test('py: types through annotations, calls and properties', () =>
  check(
    {
      'm.py': text`
class Url:
    @property
    def host(self) -> str:
        return ""
class Request:
    def __init__(self, url: "Url | None" = None):
        self.url = url or Url()
    def send(self):
        return self
    @classmethod
    def make(cls):
        return cls()
def build() -> Request:
    return Request()
async def later() -> Request:
    return Request()
async def go():
    build().url.host
    build().send().send()
    (await later()).send()
    r = Request.make()
    r.send()
`,
    },
    { 'm.py:18 host': 'm.py:3', 'm.py:19 send': 'm.py:8', 'm.py:20 send': 'm.py:8', 'm.py:22 send': 'm.py:8' },
  ));

test('c: the #if branch that Linux builds', () =>
  check(
    {
      'm.c': text`
#ifdef __STDC__
typedef unsigned char BYTE;
#else
typedef char BYTE;
#endif
BYTE get(void);
#ifdef _WIN32
int sock(void) { return 1; }
#else
int sock(void) { return 2; }
#endif
int main(void) { return sock(); }
`,
    },
    { 'm.c:6 BYTE': 'm.c:2', 'm.c:12 sock': 'm.c:10' },
  ));

test('c: words that are only there for the compiler', () =>
  check(
    {
      'm.h': text`
#define BEGIN_DECL
#define API extern
#define EXPORT
BEGIN_DECL

typedef struct point { int x; } point;
API int far_away(point *p);
int EXPORT near_by (point *p);
`,
      'm.c': text`
#include "m.h"
typedef int lua_Integer;
API lua_Integer luaL_optinteger (lua_Integer *L, int arg) {
  return 1;
}
int EXPORT near_by (point *p) { return p->x; }
int main(void) { return luaL_optinteger(0, near_by(0)); }
`,
    },
    { 'm.c:6 point': 'm.h:6', 'm.c:7 luaL_optinteger': 'm.c:3', 'm.c:7 near_by': 'm.c:6' },
  ));

test('c: enums without a name, macros without a value, macros in functions', () =>
  check(
    {
      'm.c': text`
enum { RED, BLUE };
#define USE_SSL
#ifdef USE_SSL
int f(void) {
#define ONE 1
  return RED + ONE;
}
#endif
`,
    },
    { 'm.c:6 RED': 'm.c:1', 'm.c:3 USE_SSL': 'm.c:2', 'm.c:6 ONE': 'm.c:5' },
  ));

test('c: names that nothing included declares', () =>
  check(
    {
      'src/m.c': text`
#include <string.h>
#include "m.h"
int f(const char *s) { return strlen(s) + twice(LIMIT) + DEBUG_LEVEL; }
`,
      'src/m.h': text`
static const int LIMIT = 3;
static inline int twice(int a) { return 2 * a; }
`,
      'script/model.c': text`
#define DEBUG_LEVEL 2
int strlen(const char *s) { return 0; }
`,
    },
    { 'src/m.c:3 strlen': null, 'src/m.c:3 DEBUG_LEVEL': null, 'src/m.c:3 twice': 'src/m.h:2', 'src/m.c:3 LIMIT': 'src/m.h:1' },
  ));

test('c: a struct and a function of one name', () =>
  check(
    {
      'ring.c': text`
struct ring { int n; };
void ring(struct ring *r) {}
int use(struct ring *r) { ring(r); return 0; }
`,
    },
    { 'ring.c:2 ring': 'ring.c:1', 'ring.c:3 ring': ['ring.c:1', 'ring.c:2'] },
  ));

test('c: of several definitions, the last one above the use', () =>
  check(
    {
      'm.c': text`
#define SIZE 1
int a = SIZE;
#undef SIZE
#define SIZE 2
int b = SIZE;
`,
    },
    { 'm.c:2 SIZE': 'm.c:1', 'm.c:5 SIZE': 'm.c:4' },
  ));

test('c: what a header defines depends on what was defined before', () =>
  check(
    {
      'conf.h': text`
#ifndef CONF_H
#define CONF_H
#define WIDE 1
#if defined(__STDC__) && !defined(MODERN)
#  define MODERN
#endif
#ifdef MODERN
typedef unsigned long word;
#else
typedef unsigned word;
#endif
#if BITS == 8 || LONG_MAX < 0x7fffffff
#define STEP 1
#elif defined(MODERN) && (WIDE + 1) >> 1
#define STEP 2
#else
#define STEP 3
#endif
#ifndef FAR
#  define FAR
#endif
#endif
`,
      'm.c': text`
#include "conf.h"
word FAR f(void) {
  return STEP;
}
`,
    },
    { 'm.c:2 word': 'conf.h:8', 'm.c:2 FAR': 'conf.h:20', 'm.c:3 STEP': 'conf.h:15' },
  ));

test('c: names in brackets or made by a macro', () =>
  check(
    {
      'q.h': text`
#define PRIV(n) _x_##n
#define ATTR __attribute__((visibility("default")))
#define EXT(type) ATTR type
#define N 3
#define CALLBACK(n) (*n)
typedef int U32;
EXT(int) get(U32 a);
extern int (gettop) (U32 L);
int (one) (U32 *L);
typedef int CALLBACK(done_cb)(const char *a);
struct s { int CALLBACK(write)(U32 st); };
`,
      'q.c': text`
#include "q.h"
int f(U32 rep[N], int (*cb)(U32 x)) { return get(1) + gettop(2) + one(0); }
const int PRIV(table)[] = { N };
int PRIV(go)(int a) { return PRIV(table)[0]; }
int get(U32 a) { return a; }
int gettop(U32 a) { return a; }
int one(U32 *a) { return 1; }
done_cb last;
`,
    },
    {
      'q.c:2 U32': 'q.h:6',
      'q.c:2 N': 'q.h:4',
      'q.c:2 get': 'q.c:5',
      'q.c:2 gettop': 'q.c:6',
      'q.c:2 one': 'q.c:7',
      'q.c:4 table': 'q.c:3',
      'q.c:4 PRIV': 'q.h:1',
      'q.c:8 done_cb': 'q.h:10',
    },
  ));

test('c: a type in several headers, and a macro over a function', () =>
  check(
    {
      'a/oid.h': text`
typedef struct oid {
  int id;
} oid;
`,
      'a/array.h': 'typedef struct oid oid;\n',
      'inner.h': text`
#define is_error is_error_inline
static inline int is_error_inline(int c) { return c; }
`,
      'err.c': 'int is_error(int c) { return c; }\n',
      'a/m.c': text`
#include "array.h"
#include "oid.h"
#include "../inner.h"
int f(oid *o) { return is_error(o->id); }
`,
    },
    { 'a/m.c:4 oid': 'a/oid.h:1', 'a/m.c:4 is_error': 'inner.h:1' },
  ));

test('cpp: classes, namespaces, overloads and typed receivers', () =>
  check(
    {
      'l.h': text`
#pragma once
#include <vector>
namespace n1 { struct Point { void a(); }; }
namespace n2 { struct Point { void b(); }; }
class Foo { public: void run(); void go(int a, int b = 2); void go(); };
class List { struct Node { void link(); };  Node *head; void close(); void stop() { close(); head->link(); } Foo make() const; int size; };
class Tree { struct Node { void split(); }; Node *root; void f() { root->split(); } };
`,
      'l.cpp': text`
#include "l.h"
void Foo::run() { go(); go(1); this->go(1, 2); }
void Foo::go(int a, int b) {}
void Foo::go() {}
void List::close() { int n = size; }
Foo List::make() const { return Foo(); }
`,
      'net.cpp': text`
int close(int fd) { return 0; }
int size() { return 1; }
int over(int a) { return a; }
int over(double a) { return 1; }
`,
      'm.cpp': text`
#include "l.h"
int g(List &l, std::unique_ptr<Foo> p) { auto x = l.make(); x.run(); p->run(); n1::Point q; q.a(); n2::Point r; r.b(); auto f = [&](int over) { return over; }; std::vector<int> v; v.size(); return 0; }
`,
      'ring.c': text`
struct ring { int n; };
void ring(struct ring *r) {}
int use(struct ring *r) { ring(r); return 0; }
`,
    },
    {
      'l.h:6 link': 'l.h:6',
      'l.h:6 close': 'l.cpp:5',
      'l.h:7 split': 'l.h:7',
      'l.cpp:2 go': ['l.cpp:4', 'l.cpp:3', 'l.cpp:3'],
      'l.cpp:4 go': null,
      'l.cpp:5 size': null,
      'm.cpp:2 make': 'l.cpp:6',
      'm.cpp:2 run': ['l.cpp:2', 'l.cpp:2'],
      'm.cpp:2 a': 'l.h:3',
      'm.cpp:2 b': 'l.h:4',
      'm.cpp:2 over': null,
      'm.cpp:2 size': null,
      'net.cpp:4 over': null,
    },
  ));

test('java: packages, nested classes, overloads, return types', () =>
  check(
    {
      'a/Bag.java': text`
package a;
class Bag { boolean isEmpty() { return true; } }
`,
      'a/M.java': text`
package a;
import java.util.*;
import q.*;
class M {
  void run(List<String> xs) { xs.isEmpty(); }
  void go(int a) {}
  void go(String s, int b) {}
  void run() { go("x", 1); new B().hi(); Beta.Builder b; for (Map.Entry<String,String> e : m()) {} make().hi(); }
  B make() { return new B(); }
  static final int LIMIT = 3;
  int x() { return LIMIT; }
}
`,
      'a/Alpha.java': text`
package a;
class Alpha { static class Builder {} static class Entry {} }
`,
      'a/Beta.java': text`
package a;
class Beta { static class Builder {} }
`,
      'q/B.java': text`
package q;
public class B { public void hi() {} }
`,
    },
    {
      'a/M.java:5 isEmpty': null,
      'a/M.java:8 go': 'a/M.java:7',
      'a/M.java:8 hi': ['q/B.java:2', 'q/B.java:2'],
      'a/M.java:8 Builder': 'a/Beta.java:2',
      'a/M.java:8 Entry': null,
      'a/M.java:11 LIMIT': 'a/M.java:10',
    },
  ));

test('rs: modules, std, impls and return types', () =>
  check(
    {
      'Cargo.toml': text`
[package]
name = "demo"
`,
      'src/lib.rs': text`
pub mod net;
use crate::net::{Conn, Pool};
pub struct Error;
pub fn spawn() {}
fn u() -> std::io::Error { std::thread::spawn(f) }
pub fn parse(s: &str) -> u32 { 1 }
fn a() { parse("x"); vec.is_empty(); }
fn b(p: &Pool) -> Result<(), Error> { let c = p.get()?; c.send(); p.get().unwrap().send(); Pool::new().get()?.send(); self::parse(""); tokio::spawn(f); Ok(()) }
#[cfg(test)]
mod tests { use super::*; fn parse(s: &str) -> u32 { super::parse(s) }
 fn t() { parse(""); a(); }
}
struct Bag<T> { pool: Pool, t: T }
impl<T> Bag<T> { fn is_empty(&self) -> bool { self.pool.get().unwrap().send(); true } }
`,
      'src/net.rs': text`
pub struct Conn;
impl Conn { pub fn send(&self) {} }
pub struct Pool { c: Conn }
impl Pool {
  pub fn new() -> Self { Pool { c: Conn } }
  pub fn get(&self) -> Result<Conn, ()> { Ok(self.c.clone()) }
}
pub trait Tr { fn go(&self); }
impl Tr for Conn { fn go(&self) { self.send() } }
`,
    },
    {
      'src/lib.rs:5 Error': null,
      'src/lib.rs:5 spawn': null,
      'src/lib.rs:7 parse': 'src/lib.rs:6',
      'src/lib.rs:7 is_empty': null,
      'src/lib.rs:8 spawn': null,
      'src/lib.rs:8 send': ['src/net.rs:2', 'src/net.rs:2', 'src/net.rs:2'],
      'src/lib.rs:10 parse': 'src/lib.rs:6',
      'src/lib.rs:11 parse': 'src/lib.rs:10',
      'src/lib.rs:14 send': 'src/net.rs:2',
      'src/net.rs:9 send': 'src/net.rs:2',
    },
  ));

test('sh: only what is sourced can be called', () =>
  check(
    {
      'build.sh': text`
install() {
  echo
}
`,
      'deploy.sh': 'install -m 755 app /usr/local/bin/app\n',
      'lib.sh': '. ./build.sh\n',
      'all.sh': text`
source ./lib.sh
install x
`,
    },
    { 'deploy.sh:1 install': null, 'all.sh:2 install': 'build.sh:1' },
  ));
