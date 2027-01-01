// What each arrow should point at, language by language. Every case here once went wrong, or is the
// kind of thing that a resolver working by name alone gets wrong. Lines count from 1; an arrow is
// written as 'file:line name', and null means that there must be none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { arrowsOf } from '../src/analyse.js';
import { check, checked, random, text } from './helpers.js';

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

test('ts: tsconfig.json says what a name in an import stands for', () =>
  check(
    {
      'server/tsconfig.json': '{ // where imports start\n "compilerOptions": { "baseUrl": "./", }, }',
      'server/src/main.ts': "import { one } from 'src/one';\none();\n",
      'server/src/one.ts': 'export function one() {}\n',
      'one.ts': 'export function one() {}\n',
      'tsconfig.base.json':
        '{ "compilerOptions": { "paths": { "@shop/*": ["libs/*/index.ts"], "@shop/cart": ["libs/basket.ts"], "~": ["top"] } } }',
      'libs/list/index.ts': 'export function list() {}\n',
      'libs/cart/index.ts': 'export function cart() {}\n',
      'libs/basket.ts': 'export function cart() {}\n',
      'app/tsconfig.json': '{ "extends": "../tsconfig.base", "references": [] }',
      'app/a.ts': text`
import { list } from '@shop/list';
import { cart } from '@shop/cart';
import { one } from 'src/one';
list(); cart(); one();
`,
      'web/src/lib/util/b.ts': 'export function b() {}\n',
      'web/src/routes/page.ts': "import { b } from '$lib/util/b';\nb();\n",
    },
    {
      'server/src/main.ts:2 one': 'server/src/one.ts:1',
      'app/a.ts:4 list': 'libs/list/index.ts:1',
      'app/a.ts:4 cart': 'libs/basket.ts:1',
      'app/a.ts:4 one': null,
      'web/src/routes/page.ts:2 b': 'web/src/lib/util/b.ts:1',
    },
  ));

test('svelte: the markup uses what the script has, and a loop has names of its own', () =>
  check(
    {
      'src/lib/Card.svelte': '<script>\n  export let title;\n</script>\n\n<h2>{title}</h2>\n',
      'src/lib/store.ts': 'export const user = 1;\nexport function total(n: number) { return n; }\nexport const item = 2;\n',
      'src/App.svelte': text`
<script lang="ts">
  import Card from '$lib/Card.svelte';
  import { user, total, item } from '$lib/store';
  const open = () => $user;
</script>
<!-- <Card /> {total(1)} -->
<Card title="it's {$user}" on:click={open} {...$user} />
{#each total(2) as item, i (item.id)}
  <p use:open class:big={i > total(3)}>{item}</p>
{:else}{item}{/each}
{item}
{#await total(4) then { item: user }}{user}{/await}
<style>
  p { color: open }
</style>
`,
    },
    {
      'src/lib/Card.svelte:5 title': 'src/lib/Card.svelte:2',
      'src/App.svelte:4 user': 'src/lib/store.ts:1',
      'src/App.svelte:6 Card': null,
      'src/App.svelte:6 total': null,
      'src/App.svelte:7 Card': 'src/lib/Card.svelte',
      'src/App.svelte:7 user': 'src/lib/store.ts:1',
      'src/App.svelte:7 open': 'src/App.svelte:4',
      'src/App.svelte:8 total': 'src/lib/store.ts:2',
      'src/App.svelte:8 item': null,
      'src/App.svelte:9 open': 'src/App.svelte:4',
      'src/App.svelte:9 total': 'src/lib/store.ts:2',
      'src/App.svelte:9 item': null,
      'src/App.svelte:11 item': 'src/lib/store.ts:3',
      'src/App.svelte:12 total': 'src/lib/store.ts:2',
      'src/App.svelte:12 user': null,
      'src/App.svelte:14 open': null,
    },
  ));

test('vue: the same for a template, which may come first', () =>
  check(
    {
      'src/MyCard.vue': '<template><slot /></template>\n',
      'src/use.ts': 'export function total(n: number) { return n; }\nexport const row = 2;\n',
      'src/App.vue': text`
<template>
  <my-card v-for="row in total(1)" :key="row.id" @click="total(row); total(2)">{{ row }}</my-card>
  <MyCard :class="{ big: total(3) }" title="total(4)">{{ row }} don't</MyCard>
  <MyCard><template #head="{ total }">{{ total }}</template></MyCard>
</template>
<script setup lang="ts">
import MyCard from './MyCard.vue'
import { total, row } from './use'
</script>
`,
    },
    {
      'src/App.vue:2 my-card': 'src/MyCard.vue',
      'src/App.vue:2 total': 'src/use.ts:1',
      'src/App.vue:2 row': null,
      'src/App.vue:3 MyCard': 'src/MyCard.vue',
      'src/App.vue:3 total': 'src/use.ts:1',
      'src/App.vue:3 row': 'src/use.ts:2',
      'src/App.vue:4 total': null,
    },
  ));

test('ts: what stands in a decorator is used', () =>
  check(
    {
      'parts.ts': text`
export const parts = [];
export enum Colour { Red }
export class Cart {}
export function Inject(x: unknown): ParameterDecorator { return () => {}; }
`,
      'a.ts': text`
import { parts, Colour, Cart, Inject } from './parts';
@Module({ imports: [...parts] })
export class App {
  @Column({ enum: Colour }) [Colour.Red]!: string;
  @Get(Colour.Red) show(@Inject(Cart) cart: string) {}
  constructor(@Inject(Cart) private it: string) {}
}
@Module(parts) class Inner {}
@Module(parts) export default class {}
`,
    },
    {
      'a.ts:2 parts': 'parts.ts:1',
      'a.ts:4 Colour': 'parts.ts:2',
      'a.ts:5 Colour': 'parts.ts:2',
      'a.ts:5 Inject': 'parts.ts:4',
      'a.ts:5 Cart': 'parts.ts:3',
      'a.ts:6 Cart': 'parts.ts:3',
      'a.ts:8 parts': 'parts.ts:1',
      'a.ts:9 parts': 'parts.ts:1',
    },
  ));

test('ts: a method that is only promised is there to be called', () =>
  check(
    {
      'a.ts': text`
export abstract class Client {
  protected abstract send(what: string): Answer;
  ask() { return this.send('x').text(); }
  tell(a: string): void;
  tell(a: number): void;
  tell(a: any) {}
}
export class Answer { text() {} }
`,
      'lib.d.ts': 'export declare class Box {\n  open(key: string): void;\n  open(key: number): void;\n}\n',
      'b.ts': text`
import { Client } from './a';
import { Box } from './lib';
export class Mail extends Client {
  protected send(what: string) { return null!; }
}
export function go(c: Mail, b: Box) { c.ask(); c.tell('a'); b.open(1); }
`,
    },
    {
      'a.ts:3 send': 'a.ts:2',
      'a.ts:3 text': 'a.ts:8',
      'b.ts:6 ask': 'a.ts:3',
      'b.ts:6 tell': 'a.ts:6',
      'b.ts:6 open': 'lib.d.ts:2',
    },
  ));

test('js: this.constructor is a class and not the method with that name', () =>
  check(
    { 'a.js': 'export class A {\n  constructor() {}\n  copy() {\n    return new this.constructor();\n  }\n}\n' },
    { 'a.js:4 constructor': null },
  ));

test('ts: what a class has itself and what its objects have under the same name', () =>
  check(
    {
      'log.ts': text`
export class Logger {
  log(a: string) { this.print(a); Logger.print(a); }
  static log(a: string) { this.print(a); new Logger().print(a); }
  static print(a: string) {}
  print(a: string) {}
  only() {}
}
`,
      'a.ts': text`
import { Logger } from './log';
const own = new Logger();
export function go(it: Logger) {
  Logger.log('a');
  it.log('b');
  own.log('c');
  it.only();
}
`,
    },
    {
      'log.ts:2 print': ['log.ts:5', 'log.ts:4'],
      'log.ts:3 print': ['log.ts:4', 'log.ts:5'],
      'a.ts:4 log': 'log.ts:3',
      'a.ts:5 log': 'log.ts:2',
      'a.ts:6 log': 'log.ts:2',
      'a.ts:7 only': 'log.ts:6',
    },
  ));

test('ts: the type that a base declares for a field counts more than what is assigned to it', () =>
  check(
    {
      'base.ts': text`
export interface Writer { write(): void }
export class Json implements Writer { write() {} }
export class Base { protected out: Writer; }
`,
      'a.ts': text`
import { Base, Json, Writer } from './base';
export class Mail extends Base {
  constructor(given?: Writer) { super(); this.out = given || new Json(); this.mine = new Json(); }
  send() { this.out.write(); }
  tell() { this.mine.write(); }
}
`,
    },
    { 'a.ts:4 write': 'base.ts:1', 'a.ts:5 write': 'base.ts:2' },
  ));

test('components: comments, other blocks and v-pre are no code', () =>
  check(
    {
      'use.ts': 'export function one() {}\nexport function two() {}\n',
      'A.svelte': text`
<!-- @component <script>import { two } from './use'; two();</script> -->
<script lang="ts">import { one } from './use';</script>
<svelte:head><script>one()</script></svelte:head>
<p>{one()}</p>
`,
      'B.vue': text`
<!-- The <script> below is short. -->
<docs><A :a="one()">{{ one() }}</A></docs>
<template>
  <p v-pre :a="one()">{{ one() }}</p>
  <p @click="const two = 1; two">{{ two() }}</p>
</template>
<script setup>
import { one, two } from './use'
import A from './A.svelte'
</script>
`,
    },
    {
      'A.svelte:1 two': null,
      'A.svelte:2 one': 'use.ts:1',
      'A.svelte:3 one': null,
      'A.svelte:4 one': 'use.ts:1',
      'B.vue:2 one': null,
      'B.vue:2 A': null,
      'B.vue:4 one': null,
      'B.vue:5 two': 'use.ts:2',
      'B.vue:8 two': 'use.ts:2',
    },
  ));

test('vue: without setup a template does not see what the script imports', () =>
  check(
    {
      'api.ts': 'export function save() {}\n',
      'Card.vue': '<template><p/></template>\n',
      'A.vue': text`
<template><Card @click="save">{{ save }}</Card></template>
<script>
import { save } from './api'
import Card from './Card.vue'
export default { components: { Card }, methods: { save() { save() } } }
</script>
`,
    },
    { 'A.vue:1 save': 'A.vue:5', 'A.vue:1 Card': 'Card.vue', 'A.vue:5 save': 'api.ts:1' },
  ));

test('vue: a component without setup, and what its template sees of it', () =>
  check(
    {
      'util.js': 'export function total() {}\nexport function fmt() {}\n',
      'mix.js': 'export default { methods: { shared() {} } }\n',
      'Base.vue': '<script>\nexport default { methods: { basic() {}, over() {} } }\n</script>\n',
      'store.js': text`
export const useCart = defineStore('cart', {
  getters: { count() { return this.sum(); } },
  actions: { add() { this.sum(); }, sum() {} },
});
`,
      'A.vue': text`
<template>
  <p @click="open(1)" :x="title" @x="basic(); shared(); over()" />
  <p v-for="open in list">{{ open }} {{ fmt(title) }} {{ total }}</p>
  <a @click="cart.add()">{{ both }}</a>
</template>
<script>
import Base from './Base.vue'
import mix from './mix'
import { total, fmt } from './util'
import { useCart } from './store'
export default {
  extends: Base,
  mixins: [mix],
  data() { return { total: 1 } },
  setup(props) {
    const cart = useCart()
    return { cart }
  },
  computed: {
    title() { return this.both },
    both: { get() { return this.title }, set(v) { this.open(v) } },
  },
  watch: {
    both() { this.open() },
    title: 'open',
    deep: { handler: 'over', deep: true },
  },
  methods: {
    fmt,
    open: function () { total() },
    over() { this.basic(); useCart().sum() },
  },
}
</script>
`,
    },
    {
      'store.js:2 sum': 'store.js:3',
      'store.js:3 sum': 'store.js:3',
      'A.vue:2 open': 'A.vue:30',
      'A.vue:2 title': 'A.vue:20',
      'A.vue:2 basic': 'Base.vue:2',
      'A.vue:2 shared': 'mix.js:1',
      'A.vue:2 over': 'A.vue:31',
      'A.vue:3 open': null,
      'A.vue:3 fmt': 'util.js:2',
      'A.vue:3 total': null,
      'A.vue:4 cart': 'A.vue:16',
      'A.vue:4 add': 'store.js:3',
      'A.vue:4 both': 'A.vue:21',
      'A.vue:20 both': 'A.vue:21',
      'A.vue:21 title': 'A.vue:20',
      'A.vue:21 open': 'A.vue:30',
      'A.vue:24 open': 'A.vue:30',
      'A.vue:25 open': 'A.vue:30',
      'A.vue:26 over': 'A.vue:31',
      'A.vue:30 total': 'util.js:1',
      'A.vue:31 basic': 'Base.vue:2',
      'A.vue:31 sum': 'store.js:3',
    },
  ));

test('vue: what is not on `this`, what goes before a mixin, and parts by their ref', () =>
  check(
    {
      'one.js': 'export default { methods: { go() {}, list() {} } }\n',
      'two.js': 'export default { methods: { go() {} }, computed: { value() {} } }\n',
      'look.js': 'export const look = {}\n',
      'Card.vue': '<script>\nexport default { methods: { openUp() {} } }\n</script>\n',
      'db.js': "knex('x').openUp();\nctx.mounted();\n",
      'A.vue': text`
<template>
  <Card ref="card" :x="value" :y="style" @z="go" />
  <i v-if="mounted">{{ date | date }} {{ list }}</i>
</template>
<script>
import one from './one'
import two from './two'
import { look } from './look'
import Card from './Card.vue'
export default {
  components: { Card },
  mixins: [one, two],
  props: { value: String, date: Date },
  style: look,
  data() { return { mounted: false, list: [] } },
  filters: { date() {} },
  mounted() { this.mounted = true; this.$refs.card.openUp() },
}
</script>
`,
    },
    {
      'db.js:1 openUp': null,
      'db.js:2 mounted': null,
      'A.vue:2 value': null,
      'A.vue:2 style': null,
      'A.vue:2 go': 'two.js:1',
      'A.vue:3 mounted': null,
      'A.vue:3 date': 'A.vue:16',
      'A.vue:3 list': null,
      'A.vue:17 mounted': null,
      'A.vue:17 openUp': 'Card.vue:2',
    },
  ));

test('js: a setup() that is none of Vue, or that has names which the file has as well', () =>
  check(
    {
      'api.js': 'export function load() {}\n',
      'b.ts': text`
import { load } from './api'
export default defineComponent({
  setup() {
    const load = ref(1);
    return () => load;
  },
})
export function run() { load() }
`,
      'plugins.js': text`
export const one = { name: 'one', setup(build) {
  const filter = /a/;
  build.onLoad({ filter });
} };
export const two = { name: 'two', setup(build) {
  const filter = /b/;
  build.onLoad({ filter });
} };
`,
      'store.js': 'const store = { init() { this.start() }, start() {} };\nconst given = store;\nexport { given as store };\n',
      'math.js': 'export function add() {}\nexport default { sub() {} };\n',
      'index.js': "export * as math from './math';\n",
      'use.js': "import { math } from './index';\nimport { store } from './store';\nmath.add();\nstore.init();\n",
    },
    {
      'b.ts:1 load': 'api.js:1',
      'b.ts:8 load': 'api.js:1',
      'plugins.js:3 filter': null,
      'plugins.js:7 filter': null,
      'store.js:1 start': 'store.js:1',
      'use.js:3 add': 'math.js:1',
      'use.js:4 init': 'store.js:1',
    },
  ));

test('vue: setup() that returns what the template may use', () =>
  check(
    {
      'B.vue': text`
<template><a @click="go">{{ twice }} {{ hidden }}</a></template>
<script lang="ts">
export default defineComponent({
  setup() {
    function go() {}
    const hidden = 1;
    const two = computed(() => hidden);
    return { go, twice: two }
  },
  methods: { stop(): void { this.go() } },
})
</script>
`,
    },
    {
      'B.vue:1 go': 'B.vue:5',
      'B.vue:1 twice': 'B.vue:7',
      'B.vue:1 hidden': null,
      'B.vue:7 hidden': 'B.vue:6',
      'B.vue:10 go': 'B.vue:5',
    },
  ));

test('js: export default { ... } is the file, and has what stands in it', () =>
  check(
    {
      'api.js': 'function x() {}\nexport default { first() {}, second() { this.first(); }, x };\n',
      'b.js': "import api from './api'\napi.second();\napi.x();\nuse(api);\n",
      'c.ts': 'interface Kind { }\nconst all = { one() {} } as const satisfies Record<string, Kind>;\nall.one();\n',
    },
    {
      'api.js:2 first': 'api.js:2',
      'b.js:1 api': 'api.js',
      'b.js:2 second': 'api.js:2',
      'b.js:3 x': 'api.js:1',
      'b.js:4 api': 'api.js',
      'c.ts:2 Kind': 'c.ts:1',
      'c.ts:3 one': 'c.ts:2',
    },
  ));

test('vue: a script in TSX', () =>
  check(
    {
      'use.ts': 'export function one() {}\n',
      'A.vue': text`
<script lang="tsx">
import { one } from './use'
export const X = () => <div>it's {one()}</div>
</script>
`,
    },
    { 'A.vue:3 one': 'use.ts:1' },
  ));

test('svelte: names that the markup gives, however they are written', () =>
  check(
    {
      'use.ts': 'export const wide = 1;\nexport const row = 2;\nexport function two() {}\n',
      'A.svelte': text`
<script lang="ts">import { wide, row, two } from './use';</script>
{#snippet cell({ w: wide, r: row = two() }: { w: number }, n = row)}{wide}{row}{/snippet}
{#each { length: 8 }, row}{row}{/each}
{#if x}{@const { a = 1, row } = two(wide)}{row}{/if}
{#each two() as Item[] as { id: wide }, i (wide + row)}{wide}{/each}{wide}
<Comp let:item={{ row, x: wide }}>{row}{wide}</Comp>{row}
<p>{/['"}]/.test(a) ? two() : 1}{row}</p>
`,
    },
    {
      'A.svelte:2 two': 'use.ts:3',
      'A.svelte:2 wide': null,
      'A.svelte:3 row': null,
      'A.svelte:4 row': null,
      'A.svelte:4 two': 'use.ts:3',
      'A.svelte:4 wide': 'use.ts:1',
      'A.svelte:5 two': 'use.ts:3',
      'A.svelte:5 row': 'use.ts:2',
      'A.svelte:5 wide': 'use.ts:1',
      'A.svelte:6 row': 'use.ts:2',
      'A.svelte:6 wide': null,
      'A.svelte:7 two': 'use.ts:3',
      'A.svelte:7 row': 'use.ts:2',
    },
  ));

test('js: an import that is passed on under another name', () =>
  check(
    {
      'b.js': 'export function real() {}\n',
      'i.js': "import { real } from './b.js';\nexport { real, real as other };\n",
      'm.js': "import { real, other } from './i.js';\nreal();\nother();\n",
    },
    { 'm.js:2 real': 'b.js:1', 'm.js:3 other': 'b.js:1' },
  ));

test('ts: tsconfig.json as TypeScript reads it', () =>
  check(
    {
      'tsconfig.base.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }',
      'app/tsconfig.json': '{ "extends": "../tsconfig.base.json", "compilerOptions": { "baseUrl": "." } }',
      'app/src/a.ts': 'export function a() {}\n',
      'src/a.ts': 'export function a() {}\n',
      'app/src/m.ts': "import { a } from '@/a';\na();\n",
      // Modules of Node are not replaced.
      'lib/tsconfig.json': '{ "compilerOptions": { "baseUrl": "src" } }',
      'lib/src/events.ts': 'export function once() {}\n',
      'lib/src/own.ts': 'export function own() {}\n',
      'lib/src/m.ts': "import { once } from 'events';\nimport { own } from 'own';\nonce();\nown();\n",
      // Two beside each other, each for its own files.
      'two/tsconfig.json': '{ "files": [], "references": [] }',
      'two/tsconfig.app.json': '{ "compilerOptions": { "paths": { "~/*": ["./web/*"] } }, "include": ["web"] }',
      'two/tsconfig.node.json': '{ "compilerOptions": { "paths": { "~/*": ["./node/*"] } }, "include": ["node"] }',
      'two/web/a.ts': 'export function a() {}\n',
      'two/node/a.ts': 'export function a() {}\n',
      'two/web/m.ts': "import { a } from '~/a';\na();\n",
      'two/node/m.ts': "import { a } from '~/a';\na();\n",
      'two/m.ts': "import { a } from '~/a';\na();\n",
    },
    {
      'app/src/m.ts:2 a': 'app/src/a.ts:1',
      'lib/src/m.ts:3 once': null,
      'lib/src/m.ts:4 own': 'lib/src/own.ts:1',
      'two/web/m.ts:2 a': 'two/web/a.ts:1',
      'two/node/m.ts:2 a': 'two/node/a.ts:1',
      'two/m.ts:2 a': null,
    },
  ));

/* eslint-disable no-template-curly-in-string -- that is how zsh writes it */
test('sh: functions of zsh have their boxes', () =>
  check(
    {
      'a.zsh': [
        'function copy() {',
        '  if (( ${+commands[xclip]} )); then paste ${(f)x} ${${y}%z}; fi',
        '}',
        'paste() { print -r -- ${(j: :)@} }',
        'function short { copy }',
        'strange() {',
        '  for f ( *.zsh(N) ) { copy "$f" }',
        '}',
        'strange; short',
      ].join('\n'),
    },
    { 'a.zsh:2 paste': 'a.zsh:4', 'a.zsh:5 copy': 'a.zsh:1', 'a.zsh:9 strange': 'a.zsh:6', 'a.zsh:9 short': 'a.zsh:5' },
  ));

/* eslint-enable no-template-curly-in-string */
test('sh: the top of the repository, and what is not in it', () =>
  check(
    {
      'env.sh': 'top() { :; }\n',
      'a/env.sh': 'near() { :; }\n',
      '.aliases': '#!/bin/sh\nshort() { :; }\n',
      'a/main.sh': 'source "$(git rev-parse --show-toplevel)/env.sh"\nsource ~/.aliases\ntop\nnear\nshort\n',
      'a/other.sh': 'source "$HOME/env.sh"\n. "$(brew --prefix)/env.sh"\ntop\n',
    },
    { 'a/main.sh:3 top': 'env.sh:1', 'a/main.sh:4 near': null, 'a/main.sh:5 short': '.aliases:2', 'a/other.sh:3 top': null },
  ));

test('java: a class that the class around it inherits, and names with a dollar', () =>
  check(
    {
      'm/Base.java':
        'package m;\npublic class Base {\n  static class Values {\n    int size() { return 1; }\n  }\n  int size() { return 2; }\n}\n',
      'm/Mine.java':
        'package m;\npublic class Mine extends Base {\n  int size() { return 3; }\n  static class Own extends Values {\n    int twice() { return 2 * size(); }\n  }\n}\n',
      'm/$Types.java': 'package m;\npublic class $Types {\n  static void copy() {}\n}\n',
      'n/Use.java': 'package n;\nimport m.$Types;\nclass Use {\n  void go() { $Types.copy(); }\n}\n',
    },
    { 'm/Mine.java:5 size': 'm/Base.java:4', 'n/Use.java:4 $Types': 'm/$Types.java:2', 'n/Use.java:4 copy': 'm/$Types.java:3' },
  ));

test('java: of methods with one name and as many parameters, the one whose types fit', () =>
  check(
    {
      'Out.java': [
        'class Out {',
        '  void put(String s) {}',
        '  void put(int n) {}',
        '  void put(double d) {}',
        '  void put(Item i) {}',
        '  void put(Object o) {}',
        '  void all(Item one) {}',
        '  void all(Item... many) {}',
        '  void some(java.util.List<Item> a) {}',
        '  void some(java.util.Set<Item> a) {}',
        '}',
      ].join('\n'),
      'Item.java': 'class Item {}\nclass Small extends Item {}\n',
      'Base.java': 'class Base {\n  void drop(Object o) {}\n}\nclass Sub extends Base {\n  void drop(int i) {}\n}\n',
      'Use.java': [
        'class Use {',
        '  <T> void go(Out out, String name, int[] list, Small small, Item[] items, Object any, Sub sub, T key, java.util.List<Item> l) {',
        '    out.put(name);',
        '    out.put("a" + 1);',
        '    out.put(list.length);',
        '    out.put(1.5f);',
        '    out.put(small);',
        '    out.put(list);',
        '    out.put(any);',
        '    out.all(small);',
        '    out.all(items);',
        '    out.all(small, small);',
        '    out.some(l);',
        '    sub.drop(1);',
        '    sub.drop(name);',
        '    sub.drop(key);',
        '    out.put(key == null);',
        '  }',
        '}',
      ].join('\n'),
    },
    {
      'Use.java:3 put': 'Out.java:2',
      'Use.java:4 put': 'Out.java:2',
      'Use.java:5 put': 'Out.java:3',
      'Use.java:6 put': 'Out.java:4',
      'Use.java:7 put': 'Out.java:5',
      'Use.java:8 put': 'Out.java:6',
      'Use.java:9 put': 'Out.java:6',
      'Use.java:10 all': 'Out.java:7',
      'Use.java:11 all': 'Out.java:8',
      'Use.java:12 all': 'Out.java:8',
      'Use.java:13 some': 'Out.java:9',
      'Use.java:14 drop': 'Base.java:5',
      'Use.java:15 drop': 'Base.java:2',
      'Use.java:16 drop': null,
      'Use.java:17 put': 'Out.java:6',
    },
  ));

// All of this is what javac says.
test('java: types as Java sees them: constants, arrays, boxes, enums, what a method returns', () =>
  check(
    {
      'Out.java': text`
class Out {
  void put(Object o) {}
  void put(Item i) {}
  void put(int n) {}
  void put(long n) {}
  void put(int[] n) {}
  void put(String s) {}
  void err(String m, Object... a) {}
  void err(Throwable t) {}
  void num(Integer n) {}
  void num(long n) {}
  void box(int n) {}
  void box(Object n) {}
  void many(Object... a) {}
  void many(String... a) {}
  void en(Object o) {}
  void en(Enum<?> e) {}
}
`,
      'Item.java': text`
class Base {
  static final String NULL = "x";
  static final int SIZE = 1;
}
class Item {
  long length() { return 1; }
  Item trim() { return this; }
  int get(String s) { return 1; }
  String get(int i) { return ""; }
  <T> T make(Class<T> c) { return null; }
}
enum Color { RED }
`,
      'Use.java': text`
class Use extends Base {
  int[] own[];
  void go(Out out, Item item, Object any, Integer boxed, Object[] all, Color color, java.io.File file, String s) {
    out.err(NULL);
    out.put(SIZE);
    out.put(item.length());
    out.put(item.trim());
    out.put(item.get("a"));
    out.put(item.get(1));
    out.put(item.make(Item.class));
    out.put(file.length());
    out.put(s.length());
    out.put(any == null ? item : any);
    int list[] = null;
    out.put(list);
    out.num(1);
    out.box(boxed);
    out.many(all);
    out.en(color);
    out.put(new AutoValue_Item());
    out.put(1 /* a < b */ + 1);
  }
}
`,
      'Plan.java': text`
interface Plan { void go(Item i, int n); }
class Basic implements Plan { public void go(Item i, int n) {} }
class Wide { void go(String s) {} private void own(int i) {} }
class Near extends Wide {
  void go(Object o) {}
  void own(Object o) {}
  void all(Basic b, java.util.List<Item> l) {
    b.go(null, 1);
    b.go(l.get(0), 1);
    go("x");
    own(l.get(0));
  }
}
`,
      'Entry.java': text`
import java.util.Map.Entry;
class A extends Inner { }
class Inner { static class Entry { String getKey() { return ""; } } }
class C { void go(Entry<String, String> e) { e.getKey(); } }
`,
    },
    {
      'Use.java:4 err': 'Out.java:8',
      'Use.java:5 put': 'Out.java:4',
      'Use.java:6 put': 'Out.java:5',
      'Use.java:7 put': 'Out.java:3',
      'Use.java:8 put': 'Out.java:4',
      'Use.java:9 put': 'Out.java:7',
      'Use.java:10 put': null,
      'Use.java:11 put': null,
      'Use.java:12 put': 'Out.java:4',
      'Use.java:13 put': null,
      'Use.java:15 put': 'Out.java:6',
      'Use.java:16 num': 'Out.java:11',
      'Use.java:17 box': 'Out.java:13',
      'Use.java:18 many': 'Out.java:14',
      'Use.java:19 en': 'Out.java:17',
      'Use.java:20 put': null,
      'Use.java:21 put': 'Out.java:4',
      'Plan.java:8 go': 'Plan.java:2',
      'Plan.java:9 go': 'Plan.java:2',
      'Plan.java:10 go': 'Plan.java:3',
      'Plan.java:11 own': 'Plan.java:6',
      'Entry.java:4 getKey': null,
    },
  ));

// All of this is what javac says, too.
test('java: overloads of all bases, null beside a number, and classes that a tool makes', () =>
  check(
    {
      'Out.java': text`
class Out {
  void num(Integer n) {}
  void num(long n) {}
  void put(Object o) {}
  void put(Item i) {}
  void of(Object o) {}
  void of(java.lang.annotation.Annotation a) {}
  void name(int n) {}
  void name(String n) {}
}
class Item {}
@interface Mark {}
class Named { int name; }
`,
      'Base.java': text`
interface Able { default void put(String s) {} }
class Base { void put(Object o) {} void take(p.GenA a) {} }
class Sub extends Base implements Able { void take(q.GenB b) {} }
`,
      'Use.java': text`
import java.util.*;
class Use {
  String name;
  void go(Out out, Sub sub, boolean c, Mark mark, Integer i, p.GenA a) {
    out.num(c ? null : 1);
    out.num(c ? i : null);
    out.put(new AutoValue_Item("a"));
    out.of(mark);
    sub.put("a");
    sub.take(a);
    out.name(name);
  }
  class In extends Named { void go(Out out) { out.name(name); } }
}
`,
      'Listen.java': 'interface Listen {\n  interface Call { void stop(); }\n  void on(Call c);\n}\n',
      'Anon.java': 'class Anon {\n  Listen l = new Listen() {\n    public void on(Call c) { c.stop(); }\n  };\n}\n',
    },
    {
      'Use.java:5 num': 'Out.java:2',
      'Use.java:6 num': 'Out.java:2',
      'Use.java:7 put': null,
      'Use.java:8 of': 'Out.java:7',
      'Use.java:9 put': 'Base.java:1',
      'Use.java:10 take': 'Base.java:2',
      'Use.java:11 name': 'Out.java:9',
      'Use.java:13 name': 'Out.java:8',
      'Anon.java:3 stop': 'Listen.java:2',
    },
  ));

test('ts: what else export * gives on, and two scripts in { } beside each other', () =>
  check(
    {
      'a.ts': 'export default function make() {}\nexport const path = require("./z");\n',
      'b.ts': 'export function make() {}\n',
      'z.js': 'export function x() {}\n',
      'types.d.ts': 'export interface One {}\ndeclare class Two {}\n',
      'index.ts': "export * from './a';\nexport * from './b';\nexport * from './types';\n",
      'use.ts': "import { make, path, Two } from './index';\nmake();\npath.x();\nnew Two();\n",
      'c.js': text`
{
  function init() { one(); }
  init();
}
{
  function init() { two(); }
  init();
}
init();
function one() {}
function two() {}
`,
      's.ts': text`
class X { go() {} }
class Y { go() {} }
class A {
  static load(): X { return null!; }
  load(): Y { return null!; }
  static all() { this.load().go(); }
}
`,
    },
    {
      'use.ts:2 make': 'b.ts:1',
      'use.ts:3 x': 'z.js:1',
      'use.ts:4 Two': 'types.d.ts:2',
      'c.js:3 init': null,
      'c.js:7 init': null,
      'c.js:9 init': null,
      'c.js:2 one': 'c.js:10',
      's.ts:6 go': 's.ts:1',
    },
  ));

test('ts: export * gives on what a file exports, and not what it imports or keeps', () =>
  check(
    {
      'external.ts': 'export class Client {}\n',
      'client.ts': "import { Client } from './external';\nexport class Nats {}\nfunction own() {}\nnew Client(); own();\n",
      'marks.ts': 'function Client() {}\nexport { Client };\nexport const own = () => 1, { two } = x;\n',
      'index.ts': "export * from './client';\nexport * from './marks';\n",
      'use.ts': "import { Client, own, two, Nats } from './index';\nClient();\nown();\ntwo();\nNats;\n",
    },
    {
      'use.ts:2 Client': 'marks.ts:1',
      'use.ts:3 own': 'marks.ts:3',
      'use.ts:4 two': 'marks.ts:3',
      'use.ts:5 Nats': 'client.ts:2',
    },
  ));

test('a class that extends one of its own name does not lead round and round', () =>
  check(
    {
      'a.rs':
        'pub struct Reader<B> { buf: B }\nimpl<B> io::Read for Reader<B> { fn read(&mut self) { Reader::read(self); } }\nimpl<B> io::Reader for Reader<B> {}\n',
      'a.ts':
        'class Reader extends io.Reader { read() { Reader.read(); } }\nclass A extends B { go() { A.go(); } }\nclass B extends A {}\n',
      'a.py': 'class Reader(io.Reader):\n    def read(self):\n        Reader.read(self)\n',
      'A.java': 'class Reader extends io.Reader { void read() { Reader.read(); this.read(1); } }\n',
      'a.php': '<?php\nclass Reader extends \\Io\\Reader { function read() { Reader::read(); } }\n',
      'a.cs': 'class Reader : Io.Reader { void Read() { Reader.Read(); } }\n',
      'a.cpp': 'struct Reader : io::Reader { void read() { Reader::read(); } };\n',
    },
    {},
  ));

test('ts: in static places `this` and `super` are the class', () =>
  check(
    {
      'a.ts': text`
class X { go() {} }
class Y { go() {} }
class Base { static create(): X { return null!; } }
class A extends Base {
  static load(): X { return null!; }
  load(): Y { return null!; }
  static shared = this.load();
  static { this.load(); }
  static again = () => this.load();
  once = this.load();
}
class Kid extends A {
  create(): Y { return null!; }
  static load(): X { return super.load(); }
}
A.load().go();
new A().load().go();
Kid.create().go();
`,
    },
    {
      'a.ts:7 load': 'a.ts:5',
      'a.ts:8 load': 'a.ts:5',
      'a.ts:9 load': 'a.ts:5',
      'a.ts:10 load': 'a.ts:6',
      'a.ts:14 load': 'a.ts:5',
      'a.ts:16 go': 'a.ts:1',
      'a.ts:17 go': 'a.ts:2',
      'a.ts:18 create': 'a.ts:3',
    },
  ));

test('js: a whole script in { }', () =>
  check(
    {
      'a.js': text`
{
  const speed = 1;
  class Player { play() { start(); } }
  function start() { return speed; }
  var made = new Player();
  exports.start = start;
}
made.play();
`,
      'b.js': "require('./a').start();\n",
    },
    { 'a.js:3 start': 'a.js:4', 'a.js:5 Player': 'a.js:3', 'a.js:8 made': 'a.js:5', 'b.js:1 start': 'a.js:4' },
  ));

test('sh: an apostrophe in such a text, or in "$(a "b")", does not take the rest with it', () =>
  check(
    {
      'a.sh': [
        'main() {',
        '  cat > out.sh <<\\EOF',
        'deploy() {',
        '  helper',
        '}',
        "it's text",
        'EOF',
        '  echo done',
        '}',
        'helper() { :; }',
        'deploy() { helper; }',
        'main',
        'deploy',
      ].join('\n'),
      'b.zsh': [
        'msg="$(echo "it\'s")"',
        'two() {',
        '  three',
        '}',
        'x=($' + '{(f)"$(foo)"})',
        'three() {',
        "  echo 'a'",
        '}',
        'two',
      ].join('\n'),
    },
    {
      'a.sh:11 helper': 'a.sh:10',
      'a.sh:12 main': 'a.sh:1',
      'a.sh:13 deploy': 'a.sh:11',
      'b.zsh:3 three': 'b.zsh:6',
      'b.zsh:9 two': 'b.zsh:2',
    },
  ));

test('sh: text for others holds no functions, and none is lost behind another', () =>
  check(
    {
      'a.zsh': [
        'deploy() { echo; }',
        'ssh host "',
        'deploy() {',
        '  helper',
        '}',
        '"',
        'cat <<END',
        'deploy() {',
        '}',
        'END',
        'deploy',
        'x=($' + '{(f)"$(foo)"})',
      ].join('\n'),
      'b.sh': "function a {\n  list | awk '{ print $1 }' | sort\n}\nfunction b {\n  x || y\n}\nb\n",
      'lib.zsh': 'helper() { :; }\n',
      'c.plugin.zsh': '0="$' + '{$' + '{(M)0:#/*}:-$PWD/$0}"\nsource "$' + '{0:A:h}/lib.zsh"\nhelper\n',
    },
    { 'a.zsh:11 deploy': 'a.zsh:1', 'b.sh:7 b': 'b.sh:4', 'c.plugin.zsh:3 helper': 'lib.zsh:1' },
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

test('sh: a handler of trap is a call, and load belongs to bats', () =>
  check(
    {
      'main.sh': text`
cleanup() { :; }
note() { :; }
load() { :; }
trap cleanup EXIT
trap 'note bye; exit 1' INT
load data
`,
      'data.sh': 'x() { :; }\n',
    },
    { 'main.sh:4 cleanup': 'main.sh:1', 'main.sh:5 note': 'main.sh:2', 'main.sh:6 load': 'main.sh:3', 'main.sh:6 data': null },
  ));

test('sh: a script is ours only if its whole name fits, and the variable before it may mean this place', () =>
  check(
    {
      'lib/nvm.zsh': 'one() { :; }\n',
      'other/keys.zsh': 'two() { :; }\n',
      'lib/all.sh': 'three() { :; }\n',
      'top.sh': 'four() { :; }\n',
      'bin/part.sh': 'five() { :; }\n',
      'test/helper.bash': 'six() { :; }\n',
      'bin/main.sh': text`
. "$NVM_DIR/nvm.sh"
. "$fzf_shell/keys.zsh"
COMMON="$HOME/app/lib"
. "$COMMON/all.sh"
. "$ROOT/top.sh"
. "$(cd "$(dirname "$0")" && pwd)/part.sh"
one; two; three; four; five
`,
      'bin/up.sh': text`
source "$(dirname "$0")/../lib/all.sh"
three
`,
      'test/a.bats': text`
load helper
six
`,
    },
    {
      'bin/main.sh:7 one': null,
      'bin/main.sh:7 two': null,
      'bin/main.sh:7 three': 'lib/all.sh:1',
      'bin/main.sh:7 four': 'top.sh:1',
      'bin/main.sh:7 five': 'bin/part.sh:1',
      'bin/up.sh:2 three': 'lib/all.sh:1',
      'test/a.bats:2 six': 'test/helper.bash:1',
    },
  ));

test('java: a field and a method of one name are two things', () =>
  check(
    {
      'a/Buf.java': text`
package a;
class Buf {
  static final int[] BASIC = {};
  static int[] BASIC() { return BASIC; }
  private int size;
  int size() { return size; }
  int twice() { return size() + Buf.BASIC().length; }
}
`,
    },
    {
      'a/Buf.java:4 BASIC': 'a/Buf.java:3',
      'a/Buf.java:6 size': null,
      'a/Buf.java:7 size': 'a/Buf.java:6',
      'a/Buf.java:7 BASIC': 'a/Buf.java:4',
    },
  ));

test('java: nested classes of one name, annotations, what a base class has', () =>
  check(
    {
      'a/Mark.java': 'package a;\npublic @interface Mark {}\n',
      'a/Base.java': text`
package a;
class Base {
  enum State { ON, OFF }
  static class In {}
  Base(int a) {}
  void put(String s) {}
}
`,
      'a/U.java': text`
package a;
@Mark class U extends Base {
  @Mark int f;
  U(int a) { super(a); }
  U() { this(1); }
  void put(int a, int b) { put("x"); }
  @Mark void g(@Mark int p, State s) {
    In i = null;
    switch (s) { case OFF: break; }
    Object o = Base.State.ON;
  }
}
`,
      'a/N.java': text`
package a;
class N {
  static class S {
    static class Helper { static final Helper I = new Helper(); }
  }
  static class W {
    static class Helper { static final Helper I = new Helper(); }
    Helper h() { return Helper.I; }
  }
}
`,
      'a/R.java': text`
package a;
class R {
  static R of(int a) { return null; }
  static R of(String a) { return null; }
  Object f() { return java.util.stream.Stream.of("a").map(R::of); }
}
record Pt(int x, int y) { int sum() { return x() + y; } }
class C {
  Pt mk() { return new Pt(1, 2); }
  int go(Object o) { return o instanceof Pt z ? z.sum() : mk().sum(); }
}
`,
      'b/Use.java': text`
package b;
import static a.Base.State.ON;
class Use { Object o = ON; }
`,
    },
    {
      'a/U.java:2 Mark': 'a/Mark.java:2',
      'a/U.java:3 Mark': 'a/Mark.java:2',
      'a/U.java:4 super': 'a/Base.java:5',
      'a/U.java:5 this': 'a/U.java:4',
      'a/U.java:6 put': 'a/Base.java:6',
      'a/U.java:7 Mark': 'a/Mark.java:2',
      'a/U.java:7 State': 'a/Base.java:3',
      'a/U.java:8 In': 'a/Base.java:4',
      'a/U.java:9 OFF': 'a/Base.java:3',
      'a/U.java:10 State': 'a/Base.java:3',
      'a/U.java:10 ON': 'a/Base.java:3',

      'a/N.java:8 Helper': 'a/N.java:7',
      'a/N.java:8 I': 'a/N.java:7',
      'a/R.java:5 of': null,
      'a/R.java:10 sum': 'a/R.java:7',
      'b/Use.java:3 ON': 'a/Base.java:3',
    },
  ));

test('rs: names of the library, paths and types of one name', () =>
  check(
    {
      'Cargo.toml': '[package]\nname = "a"\n',
      'src/lib.rs': text`
mod b; mod c; mod dfa; mod regex; mod syntax;
pub fn f() -> Result<u8, u8> { assert_eq!(1, 1); Ok(1) }
use std::ops::Range;
`,
      'src/b.rs': text`
pub type Result<T> = std::result::Result<T, ()>;
macro_rules! assert_eq { ($a:expr, $b:expr) => {} }
`,
      'src/c.rs': text`
pub struct Range { a: u8 }
pub fn g(r: crate::lib::std::ops::Range<u8>, m: Mutex) {}
`,
      'src/dfa.rs': 'pub struct Cache;\nimpl Cache { pub fn new() -> Cache { Cache } }\n',
      'src/regex.rs': text`
use crate::dfa;
pub struct Cache { a: dfa::Cache }
impl Cache {
  pub fn new() -> Cache {
    Cache { a: dfa::Cache::new() }
  }
}
#[derive(Default)] pub struct Config { a: u8 }
pub fn mk() -> Config { Config::default() }
`,
      'src/syntax.rs': text`
pub struct Config { b: u8 }
impl Default for Config { fn default() -> Config { Config { b: 1 } } }
`,
    },
    {
      'src/lib.rs:2 Result': null,
      'src/lib.rs:2 assert_eq': null,
      'src/c.rs:2 Range': null,
      'src/regex.rs:5 new': 'src/dfa.rs:2',
      'src/regex.rs:9 default': null,
    },
  ));

test('rs: variants, constants in functions, aliases, traits as bounds', () =>
  check(
    {
      'src/lib.rs': text`
pub mod ast;
pub struct Group; pub struct Slice; pub struct Date; pub struct Span(u8);
pub enum Local { Group(u8), Other }
fn a() -> u8 { const LIMIT: u8 = 1; LIMIT }
fn b() -> u8 { const LIMIT: u8 = 2; LIMIT }
pub trait Stream {
  type Slice;
  fn next(&self) -> u8;
}
fn f<I: Clone + Stream>(i: I) -> <I as Stream>::Slice { i.next() }
fn k(k: &ast::Kind) -> u8 {
  use self::ast::Kind::*;
  match *k { Group(ref g) => g.size(), Other => 2 }
}
impl From<u8> for Span { fn from(a: u8) -> Span { Span(a) } }
impl From<Date> for Span { fn from(a: Date) -> Span { Span(0) } }
pub fn s(d: Date) -> Span { Span::from(d) }
type Owned = Slice;
impl Slice { fn len(&self) -> u8 { 1 } }
fn o(x: Owned) -> u8 { x.len() }
pub struct W<T>(T);
impl<T> W<T> where T: Stream { fn w(&self) {} }
fn t(x: &ast::Kind) -> u8 { if let ast::Kind::Group(g) = x { g.size::<u8>() } else { 0 } }
#[cfg(feature = "std")] fn twice() {}
#[cfg(not(feature = "std"))] fn twice() {}
fn u() { twice() }
`,
      'src/ast.rs': text`
pub enum Kind { Group(Inner), Other }
pub struct Inner;
impl Inner { pub fn size(&self) -> u8 { 1 } }
`,
    },
    {
      'src/lib.rs:3 Group': null,
      'src/lib.rs:4 LIMIT': 'src/lib.rs:4',
      'src/lib.rs:5 LIMIT': 'src/lib.rs:5',
      'src/lib.rs:7 Slice': null,
      'src/lib.rs:10 Slice': null,
      'src/lib.rs:10 next': 'src/lib.rs:8',
      'src/lib.rs:13 Group': 'src/ast.rs:1',
      'src/lib.rs:13 Other': 'src/ast.rs:1',
      'src/lib.rs:17 from': null,
      'src/lib.rs:20 len': 'src/lib.rs:19',
      'src/lib.rs:22 Stream': 'src/lib.rs:6',
      'src/lib.rs:23 size': 'src/ast.rs:3',
      'src/lib.rs:26 twice': 'src/lib.rs:24',
    },
  ));

test('cpp: names of std, of parameters and of nested classes', () =>
  check(
    {
      'a.h': text`
enum class kind { string, other };
namespace std { template <> struct hash<int*> {}; }
class Compaction {
 public:
  Compaction(int level) : level_(level) {}
  int level() const { return level_; }
  int level_;
};
`,
      'b.cpp': text`
#include "a.h"
#include "iter.h"
#include "skip.h"
std::string name(const std::locale& l) { return std::string("x"); }
int f(Iterator* it) { return it->key(); }
void g() { class Compaction { }; Compaction c; }
`,
      'skip.h': text`
#include "iter.h"
template <typename Key> class SkipList {
 public:
  class Iterator { public: Key& key() const; };
};
`,
      'iter.h': 'class Iterator { public: virtual int key() const = 0; };\n',
      'include/lib.hpp': 'template <class K> struct Map { int go() { return helper(1); } Key k; };\n',
      'tests/t.cpp': text`
#include "../include/lib.hpp"
struct Key { int a; };
int helper(int a) { return a; }
`,
    },
    {
      'b.cpp:4 string': null,
      'b.cpp:5 Iterator': 'iter.h:1',
      'b.cpp:5 key': 'iter.h:1',
      'b.cpp:6 Compaction': null,
      'a.h:5 level': null,
      'skip.h:4 Key': null,
      'include/lib.hpp:1 Key': null,
      'include/lib.hpp:1 helper': null,
    },
  ));

test('cpp: enums, aliases, templates and their special cases', () =>
  check(
    {
      'a.cpp': text`
enum class level { info, warn };
struct Holder { enum class Mode { Fast }; using mode = Mode; };
level f() { return level::info; }
int g() { return static_cast<int>(Holder::Mode::Fast); }
template <typename T> struct hash;
template <> struct hash<int> { int a; };
template <> struct hash<char> { int b; };
hash<int> h;
class Base { public: void tick(); int n(int a = 1); };
void Base::tick() {}
int Base::n(int a) { return a; }
using Alias = Base;
void z(Alias* a) { a->tick(); a->n(); }
void Repair(int a, int b) {}
void go() { Repair(); }
using std::swap;
#if FOO
void swap(int a);
#endif
struct S { hash<int> get(level l = level::warn); };
`,
    },
    {
      'a.cpp:3 info': 'a.cpp:1',
      'a.cpp:3 level': 'a.cpp:1',
      'a.cpp:4 Fast': 'a.cpp:2',
      'a.cpp:8 hash': 'a.cpp:5',
      'a.cpp:13 tick': 'a.cpp:10',
      'a.cpp:13 n': 'a.cpp:11',
      'a.cpp:15 Repair': null,
      'a.cpp:20 hash': 'a.cpp:5',
    },
  ));

test('cpp: tests of gtest have names of their own and see their fixture', async () => {
  const table = await check(
    {
      't.cpp': text`
class DBTest : public testing::Test { public: void Put(int k) {} };
void Put(int a) {}
TEST_F(DBTest, One) { Put(1); }
TEST(Plain, Two) { Put(1); }
`,
    },
    { 't.cpp:3 Put': 't.cpp:1', 't.cpp:3 DBTest': 't.cpp:1', 't.cpp:4 Put': 't.cpp:2' },
  );
  const names = table.syms.filter((s) => s.kind === 'func').map((s) => s.name);
  assert.deepEqual(names, ['Put', 'DBTest.One', 'Plain.Two']);
});

test('cpp: what the grammar cannot read does not cost the rest of the class', async () => {
  const table = await check(
    {
      'm.h': text`
#define PRIVATE_UNLESS_TESTED private
#define MY_TRY try
#define MY_CATCH(e) catch (e)
#define ENABLE_IF(...) typename enable<(__VA_ARGS__), int>::type = 0
`,
      'a.cpp': text`
#include "m.h"
class A {
 PRIVATE_UNLESS_TESTED:
  int one;
  A(int a) :
#ifdef _WIN32
    one(1),
#endif
    two(2) {}
  void run(B& j) {
      MY_TRY { j.template get<int>(); } MY_CATCH (int& e) { }
    x = typename T::iterator();
  }
  template <typename T, ENABLE_IF(sizeof(T) > 1)> void odd(T t) {}
  template <typename T, typename enable<!is_ptr<T>::value && (sizeof(T) > 2), int>::type = 0> void odder(T t) {}
  int two;
  int last() { return two + one; }
};
int after() { return 1; }
int use() { return after(); }
`,
    },
    { 'a.cpp:17 two': null, 'a.cpp:17 one': null, 'a.cpp:20 after': 'a.cpp:19', 'a.cpp:11 MY_TRY': 'm.h:2' },
  );
  const methods = table.syms.filter((s) => s.recv === 'A').map((s) => s.name);
  assert.deepEqual(methods, ['A', 'run', 'odd', 'odder', 'last'], 'no method was lost');
  assert.deepEqual(
    table.syms.filter((s) => s.kind === 'var'),
    [],
    'no field was taken for a variable of the file',
  );
});

test('rs: a name inside mod tests is not known outside, and two impls may share a method name', () =>
  check(
    {
      'Cargo.toml': '[package]\nname = "a"\n',
      'src/lib.rs': text`
mod core;
use crate::core::*;
fn f(w: &Word) { break_words(w); in_imp() }
mod tests {
  use super::*;
  struct Word;
  fn break_words() {}
  fn g(w: Word) { break_words() }
}
use imp::in_imp;
mod imp { pub fn in_imp() {} }
struct Slim<const N: usize>;
impl Slim<1> { fn find(&self) { self.one() }
  fn one(&self) {} }
impl Slim<2> { fn find(&self) { self.one() }
  fn one(&self) {} }
fn h(s: &Slim<2>) { s.find() }
#[cfg(miri)]
fn map() {}
#[cfg(not(miri))]
fn map() {}
fn k() { map() }
`,
      'src/core.rs': text`
pub struct Word;
pub fn break_words(w: &Word) {}
`,
    },
    {
      'src/lib.rs:3 Word': 'src/core.rs:1',
      'src/lib.rs:3 break_words': 'src/core.rs:2',
      'src/lib.rs:3 in_imp': 'src/lib.rs:11',
      'src/lib.rs:8 Word': 'src/lib.rs:6',
      'src/lib.rs:8 break_words': 'src/lib.rs:7',
      'src/lib.rs:13 one': 'src/lib.rs:14',
      'src/lib.rs:15 one': 'src/lib.rs:16',
      'src/lib.rs:17 find': null,
      'src/lib.rs:22 map': 'src/lib.rs:21',
    },
  ));

test('java: a case label is a number, a text or a constant of an enum; bounds and type arguments are uses', () =>
  check(
    {
      'a/T.java': text`
package a;
class T {
  static final T BOOLEAN = new T();
  static final int ONE = 1;
  static final String TWO = "2";
  void f(Kind k, int i, String s) {
    switch (k.of()) { case BOOLEAN: break; }
    switch (i) { case ONE: break; }
    switch (s) { case TWO: break; }
  }
  static <A, C extends T> C g(C c) { return java.util.Collections.<T>emptyList().get(0); }
}
`,
    },
    {
      'a/T.java:7 BOOLEAN': null,
      'a/T.java:8 ONE': 'a/T.java:4',
      'a/T.java:9 TWO': 'a/T.java:5',
      'a/T.java:11 T': 'a/T.java:2',
    },
  ));

test('c: a directive over several lines is no unfinished statement, and a cut one still uses its macros', () =>
  check(
    {
      'a.c': text`
#define OLD 1
#define API extern
#if !defined(X) && \\
    (OLD + 0 < 2)
#ifndef OLD
#define NEW
#else
API int f(int a);
#endif
#endif
int g(int a) {
  return f(a +
#if OLD
    1
#endif
  );
}
`,
    },
    { 'a.c:4 OLD': 'a.c:1', 'a.c:5 OLD': 'a.c:1', 'a.c:8 API': 'a.c:2', 'a.c:13 OLD': 'a.c:1', 'a.c:12 f': 'a.c:8' },
  ));

test('cpp: constants of a class are on the map', () =>
  check(
    {
      'a.h': text`
template <typename T> class Big {
  static const int kSize = 4;
  static constexpr unsigned kMask = kSize - 1;
  static int* cache;
  int bits() const { return kSize; }
};
struct S { static const int kIn = 4; int get(); };
`,
      'a.cpp': text`
#include "a.h"
int S::get() { return kIn; }
int f() { return S::kIn; }
`,
    },
    { 'a.h:3 kSize': 'a.h:2', 'a.h:5 kSize': 'a.h:2', 'a.cpp:2 kIn': 'a.h:7', 'a.cpp:3 kIn': 'a.h:7' },
  ));

test('cpp: a macro that is given an operator does not cost the class and all that follows', () =>
  check(
    {
      't.h': text`
class Tester {
 public:
  Tester(int line) {}
#define BINARY_OP(name, op) \\
  Tester& name(int x, int y) { return *this; }

  BINARY_OP(IsEq, ==)
  BINARY_OP(IsLt, <)
#undef BINARY_OP
  template <class V>
  Tester& operator<<(const V& value) { return *this; }
};
#define ASSERT_EQ(a, b) \\
  Tester(__LINE__).IsEq((a), (b))
`,
      't.cpp': text`
#include "t.h"
void f() { ASSERT_EQ(1, 2); Tester t(1); }
`,
    },
    { 't.h:7 BINARY_OP': 't.h:4', 't.cpp:2 ASSERT_EQ': 't.h:13', 't.cpp:2 Tester': 't.h:1' },
  ));

test('cpp: a class announced in another, and a TEST that the repository made itself', () =>
  check(
    {
      'log.h': 'class Writer { public: void Add() {} };\n',
      'db.h': text`
class Store {
  struct Writer;
  Writer* last;
  void Go(Writer* w);
};
`,
      'db.cpp': text`
#include "db.h"
#include "log.h"
struct Store::Writer {
  int done;
};
void Store::Go(Writer* w) { Writer own; }
`,
      't.cpp': text`
#define TEST(base, name) class name : public base { void run(); }; void name::run()
class StoreTest { public: void Put() {} };
TEST(StoreTest, One) { Put(); }
`,
    },
    {
      'db.cpp:6 Writer': 'db.cpp:3',
      'db.h:3 Writer': 'db.cpp:3',
      't.cpp:3 Put': 't.cpp:2',
      't.cpp:3 TEST': 't.cpp:1',
      't.cpp:3 StoreTest': 't.cpp:2',
    },
  ));

test('java: of two interfaces, the one that says it again counts', () =>
  check(
    {
      'a/Get.java': 'package a;\ninterface Get { Object it(); }\n',
      'a/Ordered.java': 'package a;\ninterface Ordered extends Get { String it(); }\n',
      'a/Both.java': 'package a;\ninterface Both extends Get, Ordered {}\n',
      'a/U.java': 'package a;\nclass U { Object f(Both b) { return b.it(); } }\n',
    },
    { 'a/U.java:2 it': 'a/Ordered.java:2' },
  ));

test('cpp: classes of one name in two namespaces', () =>
  check(
    {
      'a_reader.h': 'namespace csv { class Reader { public: int next(); }; }\n',
      'a_reader.cpp': '#include "a_reader.h"\nint csv::Reader::next() { return 1; }\n',
      'b_reader.h': 'namespace json { class Reader { public: int next(); }; }\n',
      'b_reader.cpp': '#include "b_reader.h"\nint json::Reader::next() { return 2; }\n',
      'only.cpp': '#include "b_reader.h"\nint go(json::Reader& r) { return r.next(); }\n',
      'both.cpp': text`
#include "a_reader.h"
#include "b_reader.h"
namespace json { int all(Reader& r) { return 0; } }
Reader* unknown;
`,
      'using.cpp': text`
#include "a_reader.h"
#include "b_reader.h"
using csv::Reader;
int all(Reader& r) { return r.next(); }
`,
      'levels.h': text`
namespace app { inline void warn(const char* a) {} }
namespace app { namespace level { enum E { info, warn }; } }
`,
      'levels.cpp': '#include "levels.h"\nint l() { return app::level::warn; }\nvoid m() { app::warn(""); }\n',
    },
    {
      'only.cpp:2 Reader': 'b_reader.h:1',
      'only.cpp:2 next': 'b_reader.cpp:2',
      'both.cpp:3 Reader': 'b_reader.h:1',
      'both.cpp:4 Reader': null,
      'using.cpp:3 Reader': 'a_reader.h:1',
      'using.cpp:4 Reader': 'a_reader.h:1',
      'using.cpp:4 next': 'a_reader.cpp:2',
      'levels.cpp:2 warn': 'levels.h:2',
      'levels.cpp:3 warn': 'levels.h:1',
    },
  ));

test('cpp: names that are known in one place only', () =>
  check(
    {
      'it.h': 'class Iterator { public: void next(); };\nclass Big { public: void hi() {} };\nclass Bad {};\n',
      'a.cpp': text`
#include "it.h"
int value() { return 1; }
void error() {}
int count() { return 1; }
void pairs(M& m) { for (auto& [key, value] : m) use(key, value); }
void caught() { try { } catch (const Bad& error) { report(error); } }
void held() { auto f = [count = 0]() { return count; }; }
template <class Iterator> void walk(Iterator it) { it.next(); }
void alias() { using Small = Big; Small s; s.hi(); typedef Big Other; Other o; o.hi(); }
void inner() { struct Big { void hi() {} }; Big b; b.hi(); }
`,
    },
    {
      'a.cpp:5 value': null,
      'a.cpp:6 error': null,
      'a.cpp:6 Bad': 'it.h:3',
      'a.cpp:7 count': null,
      'a.cpp:8 next': null,
      'a.cpp:9 hi': 'it.h:2',
      'a.cpp:10 Big': null,
      'a.cpp:10 hi': null,
    },
  ));

test('cpp: templates written below their class, aliases in classes, using std::x', () =>
  check(
    {
      'v.h': text`
template <class T> class V {
 public:
  using item = T;
  void push(T t);
  template <class Item> void add(Item i) { Item j; }
};
template <class T> void V<T>::push(T t) {}
class Item {};
struct W { using iterator = Item; iterator begin(); };
void swap(int a);
`,
      'a.cpp': text`
#include "v.h"
using std::swap;
void f(V<int>& v) { v.push(1); }
W::iterator g() { swap(1); }
namespace x { struct S { void m(); }; }
namespace y { struct S { void m(); }; }
void x::S::m() {}
void y::S::m() {}
`,
    },
    {
      'v.h:5 Item': null,
      'a.cpp:3 push': 'v.h:7',
      'a.cpp:4 iterator': 'v.h:9',
      'a.cpp:7 m': null,
      'a.cpp:8 m': null,
    },
  ));

test('c: tables with #ifdef, words in texts and comments, old functions', () =>
  check(
    {
      'v.h': '#define VERBOSE\n#define API extern\n',
      'a.c': text`
#include "v.h"
int one(void) { return 1; }
int two(void) { return 2; }
static struct cmd table[] = {
  { "one", one },
#ifdef CONFIG_TWO
  { "two", two },
#endif
  { 0, 0 }
};
int (*list[])(void) = {
  one,
#ifdef CONFIG_TWO
  two,
#endif
};
void say(void) { puts("VERBOSE mode"); } // VERBOSE
int f(a, level) int a; int level; { return a; }
int level(void) { return 1; }
int g(void) { return level() + f(1, 2); }
`,
    },
    {
      'a.c:7 two': 'a.c:3',
      'a.c:14 two': 'a.c:3',
      'a.c:17 VERBOSE': null,
      'a.c:20 level': 'a.c:19',
      'a.c:20 f': 'a.c:18',
    },
  ));

test('java: classes inside a method keep their names to themselves', () =>
  check(
    {
      'a/A.java': text`
package a;
class A {
  void step() {}
  void hook() {}
  Runnable r() {
    return new Runnable() {
      public void run() { step(); this.step(); hook(); }
      void step() {}
    };
  }
  Base b() { return new Base() { void own() { hook(); } }; }
  void t() {
    class Node { void go() {} void u() { step(); go(); } void step() {} }
    new Node().go();
    Node n = null; n.go();
  }
  class In { void f() { A.this.step(); } }
}
class Base { void hook() {} }
class Node { void go() {} }
record Pair(Base left, Node right) { void f() { left().hook(); right.go(); } }
`,
    },
    {
      'a/A.java:7 step': null,
      'a/A.java:7 hook': 'a/A.java:4',
      'a/A.java:11 hook': 'a/A.java:19',
      'a/A.java:13 step': null,
      'a/A.java:13 go': null,
      'a/A.java:14 go': null,
      'a/A.java:14 Node': null,
      'a/A.java:15 go': null,
      'a/A.java:17 step': 'a/A.java:3',
      'a/A.java:21 hook': 'a/A.java:19',
      'a/A.java:21 go': 'a/A.java:20',
    },
  ));

test('rs: a variable that starts as a constant of its block is no use of it', () =>
  check(
    {
      'src/lib.rs': text`
struct Foo; impl Foo { fn go(&self) {} }
fn f(k: u64) -> u64 { const INIT: u64 = 1;
  let mut h = INIT;
  h = h ^ k; h }
fn g() { static S: Foo = Foo;
  let s = &S;
  s.go() }
`,
    },
    {
      'src/lib.rs:3 INIT': 'src/lib.rs:2',
      'src/lib.rs:4 h': null,
      'src/lib.rs:6 S': 'src/lib.rs:5',
      'src/lib.rs:7 go': 'src/lib.rs:1',
    },
  ));

test('C++: macros that take arguments decide which branch counts, also with a comment inside', () =>
  check(
    {
      'v.h': [
        '#pragma once',
        '#define VERSION(a, b) ((a) * 100 + (b))',
        '#define AT_LEAST(a, b) /* since when */ \\',
        '  (__GNUC__ * 100 >= VERSION(a, b)) // or later',
        '#if AT_LEAST(4, 0)',
        'int open_it();',
        '#else',
        'int open_it(int);',
        '#endif',
        '#if AT_LEAST(90, 0)',
        'int shut_it();',
        '#else',
        'int shut_it(int);',
        '#endif',
      ].join('\n'),
      'a.cpp': '#include "v.h"\nint f() { return open_it(); }\nint g() { return shut_it(1); }\n',
    },
    { 'a.cpp:2 open_it': 'v.h:6', 'a.cpp:3 shut_it': 'v.h:13' },
  ));

test('C++: names along a path of namespaces and classes, templates among them', () =>
  check(
    {
      'n.h': [
        '#pragma once',
        'namespace n { namespace level { enum kind { info }; } }',
        'namespace n { struct Sink { void level(int); void set_level(level::kind k = level::info); }; }',
        'namespace n {',
        'template <class B> struct Base { enum class token { a }; explicit Base(int); };',
        'template <class T> struct Basic {',
        '  using lexer = Base<Basic>;',
        '  struct In { static int go(); };',
        '  template <class U> U get() const;',
        '};',
        'using json = Basic<int>;',
        'struct Own : Base<int> { Own() : Base<int>(1) {} };',
        '}',
      ].join('\n'),
      'a.cpp': [
        '#include "n.h"',
        'auto t = n::json::lexer::token::a;',
        'int g() { return n::json::In::go(); }',
        'auto k = n::level::info;',
        'int h() { return n::Basic<n::Own>::In::go(); }',
      ].join('\n'),
    },
    {
      'n.h:3 info': 'n.h:2',
      'n.h:12 Base': 'n.h:5',
      'a.cpp:2 lexer': 'n.h:7',
      'a.cpp:2 token': 'n.h:5',
      'a.cpp:2 a': 'n.h:5',
      'a.cpp:3 json': 'n.h:11',
      'a.cpp:3 In': 'n.h:8',
      'a.cpp:3 go': 'n.h:8',
      'a.cpp:4 level': null,
      'a.cpp:4 info': 'n.h:2',
      'a.cpp:5 Own': 'n.h:12',
      'a.cpp:5 go': 'n.h:8',
    },
  ));

test('C++: a prototype with default arguments fits fewer, and the live definition of a macro in a namespace counts', () =>
  check(
    {
      'p.h': [
        '#pragma once',
        'namespace n {',
        'int put(int a, int b = 2, int c = 3);',
        'int put(const char* s, int, int, int);',
        '#ifdef _WIN32',
        '#define SLASH 1',
        '#else',
        '#define SLASH 2',
        '#endif',
        '}',
      ].join('\n'),
      'a.cpp': '#include "p.h"\nint f() { return n::put(1); }\nint g() { return n::put("", 1, 2, 3) + SLASH; }\n',
    },
    { 'a.cpp:2 put': 'p.h:3', 'a.cpp:3 put': 'p.h:4', 'a.cpp:3 SLASH': 'p.h:8' },
  ));

test('C++: conditions among the parameters of a template, which are hidden from the parser, and friends', () =>
  check(
    {
      'a.h': [
        '#pragma once',
        '#define ENABLE_IF(...) int = 0',
        'namespace d { template <typename T> struct is_a { static const bool value = true; }; }',
        'template <typename T> struct is_c { static const bool value = true; };',
        'template <typename T, ENABLE_IF(d::is_a<T>::value && !is_c<T>::value)>',
        'void f(T a);',
        'template <typename = is_c<int>, typename U = is_c<int>>',
        'void g(U a);',
        'class big {',
        '  friend int cmp(const big& l, const big& r) { return 1; }',
        '  int go(const big& o) { return cmp(*this, o); }',
        '};',
      ].join('\n'),
    },
    { 'a.h:5 ENABLE_IF': 'a.h:2', 'a.h:5 is_a': 'a.h:3', 'a.h:5 is_c': 'a.h:4', 'a.h:7 is_c': 'a.h:4', 'a.h:11 cmp': 'a.h:10' },
  ));

test('C++: a friend that a class defines is found by what it is given, and by nothing else', () =>
  check(
    {
      'a.h': [
        '#pragma once',
        'class Buffer { friend void swap(Buffer& a, Buffer& b) { } };',
        'struct P { friend int cmp(const P& a, const P& b) { return 1; } };',
        'struct Q { friend int cmp(const Q& a, const Q& b) { return 2; } };',
      ].join('\n'),
      'b.h': '#pragma once\nint cmp(int a, int b) { return 0; }\n',
      'c.cpp': [
        '#include "a.h"',
        '#include "b.h"',
        '#include <utility>',
        'template <class T> void sort2(T& a, T& b) { using std::swap; if (b < a) swap(a, b); }',
        'int f() { return cmp(1, 2); }',
        'int g(P a, P b) { return cmp(a, b); }',
        'int h(Q a, Q b) { return cmp(a, b); }',
      ].join('\n'),
    },
    { 'c.cpp:4 swap': null, 'c.cpp:5 cmp': 'b.h:2', 'c.cpp:6 cmp': 'a.h:3', 'c.cpp:7 cmp': 'a.h:4' },
  ));

test('C++: of namespaces and classes with the same last name, the one whose whole path was written', () =>
  check(
    {
      'src/a.h':
        '#pragma once\nnamespace a { namespace detail { int f(); struct S { static int g(); }; } struct A { struct B {}; }; }\n',
      'lib/b.h':
        '#pragma once\nnamespace b { namespace detail { int f(); struct S { static int g(); }; } struct A { struct B {}; }; }\n',
      'lib/c.h':
        '#pragma once\nnamespace io { struct file { struct mode { static int rw(); }; }; }\nnamespace file { struct mode { static int rw(); }; }\n',
      'src/a.cpp': [
        '#include "a.h"',
        '#include "../lib/b.h"',
        '#include "../lib/c.h"',
        'namespace bd = b::detail;',
        'int p() { return a::detail::f() + a::detail::S::g(); }',
        'int q() { return b::detail::f() + b::detail::S::g(); }',
        'int r() { return io::file::mode::rw(); }',
        'int s() { return bd::f(); }',
        'b::A::B x;',
      ].join('\n'),
      'k.cpp': [
        'struct Reader { enum class Status { ok }; };',
        'struct Writer { enum class Status { ok }; };',
        'auto r = Reader::Status::ok;',
        'auto w = Writer::Status::ok;',
        'namespace n { struct Base { Base(int); }; }',
        'struct Base { Base(int); };',
        'struct D : n::Base { D() : Base(1) {} };',
        'namespace app { struct Widget { Widget(int); }; }',
        'struct E : Ui::Widget { E() : Widget(1) {} };',
        'namespace n { void go() { ::Base b(1); } }',
      ].join('\n'),
    },
    {
      'src/a.cpp:5 f': 'src/a.h:2',
      'src/a.cpp:5 S': 'src/a.h:2',
      'src/a.cpp:6 f': 'lib/b.h:2',
      'src/a.cpp:6 S': 'lib/b.h:2',
      'src/a.cpp:7 mode': 'lib/c.h:2',
      'src/a.cpp:8 f': 'lib/b.h:2',
      'src/a.cpp:9 B': 'lib/b.h:2',
      'k.cpp:3 Status': 'k.cpp:1',
      'k.cpp:3 ok': 'k.cpp:1',
      'k.cpp:4 Status': 'k.cpp:2',
      'k.cpp:4 ok': 'k.cpp:2',
      'k.cpp:7 Base': 'k.cpp:5',
      'k.cpp:9 Widget': null,
    },
  ));

test('C++: names in hidden conditions are those of the place, and only templates', () =>
  check(
    {
      'a.h': [
        '#pragma once',
        '#define ENABLE_IF(...) int = 0',
        'namespace a { template <class T> struct is_x { static const bool value = true; }; }',
        'namespace b { template <class T> struct is_x { static const bool value = true; }; }',
        'namespace a { template <typename T, ENABLE_IF(is_x<T>::value)> void f(T t); }',
        'struct Width {}; template <class T> struct old {};',
        'template <class T> struct Tr {};',
        'template <int Width, ENABLE_IF(Width<8)> void g();',
        'template <typename T, ENABLE_IF(/* old<T> */ sizeof(T) > 1)> void h();',
        'template <template <class> class Tr, ENABLE_IF(Tr<int>::value)> void k();',
      ].join('\n'),
    },
    { 'a.h:5 is_x': 'a.h:3', 'a.h:8 Width': null, 'a.h:9 old': null, 'a.h:10 Tr': null },
  ));

test('C: what __has_attribute and the like are asked for may be called like anything', () =>
  check(
    {
      'a.h': [
        '#if __has_attribute(constructor) >= 1',
        'int yes(void);',
        '#else',
        'int yes(int);',
        '#endif',
        '#if __has_feature(address_sanitizer) || 010 != 8',
        'int no(void);',
        '#else',
        'int no(int);',
        '#endif',
      ].join('\n'),
      'a.c': '#include "a.h"\nint f(void) { return yes() + no(1); }\n',
    },
    { 'a.c:2 yes': 'a.h:2', 'a.c:2 no': 'a.h:9' },
  ));

test('C: of two headers of the same name, equally far away, the same one every time', () =>
  check(
    {
      'include/lib/x.h': '#pragma once\nint go();\n#define LIB 1\n',
      'single/lib/x.h': '#pragma once\nint go();\n#define LIB 1\n',
      'test/a.cpp': '#include <lib/x.h>\n#if LIB\nint f() { return go(); }\n#endif\n',
    },
    { 'test/a.cpp:1 <lib/x.h>': 'include/lib/x.h', 'test/a.cpp:3 go': 'include/lib/x.h:2' },
  ));

test('C++: through another name for a namespace, to the body and not to what declares it', () =>
  check(
    {
      'os.h': 'namespace a { namespace os { void now(); } }\n',
      'os.cpp': '#include "os.h"\nusing namespace a;\nvoid os::now() { }\n',
      'use.cpp': '#include "os.h"\nnamespace fs = a::os;\nvoid f() { fs::now(); }\nvoid g() { a::os::now(); }\n',
    },
    { 'use.cpp:3 now': 'os.cpp:3', 'use.cpp:4 now': 'os.cpp:3' },
  ));

test('Go: a package that is imported for what it does at the start', () =>
  check(
    {
      'go.mod': 'module m\n',
      'main.go': 'package main\n\nimport (\n\t_ "m/plugin"\n\t_ "m/quiet"\n)\n\nfunc main() {}\n',
      'plugin/a_test.go': 'package plugin\n\nfunc init() {}\n',
      'plugin/a_windows.go': 'package plugin\n\nfunc init() {}\n',
      'plugin/p.go': 'package plugin\n\nfunc init() { add() }\nfunc add() {}\n',
      'quiet/q.go': 'package quiet\n\nvar X = 1\n',
    },
    { 'main.go:4 "m/plugin"': 'plugin/p.go:3', 'main.go:5 "m/quiet"': null },
  ));

test('Go: an import leads to the copy that is kept in vendor', () =>
  check(
    {
      'svc/go.mod': 'module m\n',
      'svc/main.go': 'package main\n\nimport "github.com/x/y"\n\nfunc main() { y.Go() }\n',
      'svc/vendor/github.com/x/y/y.go': 'package y\n\nimport "github.com/x/z"\n\nfunc Go() { z.Run() }\n',
      'svc/vendor/github.com/x/z/z.go': 'package z\n\nfunc Run() {}\n',
      'other/go.mod': 'module n\n',
      'other/main.go': 'package main\n\nimport "github.com/x/y"\n\nfunc main() { y.Go() }\n',
    },
    {
      'svc/main.go:5 Go': 'svc/vendor/github.com/x/y/y.go:5',
      'svc/vendor/github.com/x/y/y.go:5 Run': 'svc/vendor/github.com/x/z/z.go:3',
      'other/main.go:5 Go': null,
    },
  ));

test('Go: without a go.mod, the path of the project is what its own imports begin with', () =>
  check(
    {
      'cmd/main.go':
        'package main\n\nimport (\n\t"github.com/x/old/util"\n\t"github.com/x/old/api/types"\n\t"github.com/y/other/util"\n)\n\nfunc main() {\n\tutil.Go()\n}\n\nvar t types.T\n',
      'util/u.go': 'package util\n\nfunc Go() {}\n',
      'api/types/t.go': 'package types\n\ntype T struct{}\n',
    },
    { 'cmd/main.go:13 T': 'api/types/t.go:3' },
  ));

test('Go: the path of a project without a go.mod may be a bare domain, and is not guessed from one folder', async () => {
  const use = (...paths) => `package main\n\nimport (\n${paths.map((p) => `\t"${p}"\n`).join('')})\n\n`;
  await check(
    {
      'cmd/main.go': `${use('perkeep.org/pkg/blob', 'perkeep.org/internal')}var a blob.Ref\nvar b internal.X\n`,
      'pkg/blob/b.go': 'package blob\n\ntype Ref struct{}\n',
      'internal/i.go': 'package internal\n\ntype X struct{}\n',
    },
    { 'cmd/main.go:8 Ref': 'pkg/blob/b.go:3', 'cmd/main.go:9 X': 'internal/i.go:3' },
  );
  await check(
    {
      'main.go': `${use('github.com/pkg/errors')}var a = errors.New("a")\n`,
      'util.go': `${use('github.com/pkg/errors')}var b = errors.New("b")\n`,
      'errors/e.go': 'package errors\n\nfunc New(s string) error { return nil }\n',
    },
    { 'main.go:7 New': null, 'util.go:7 New': null },
  );
});

test('Go: one vendor folder for all in a go.work, and a go.mod inside it is none of ours', () =>
  check(
    {
      'go.work': 'go 1.22\n\nuse ./staging/x\n',
      'go.mod': 'module m\n',
      'staging/x/go.mod': 'module x\n',
      'staging/x/x.go': 'package x\n\nimport "github.com/a/b"\n\nvar X = b.B\n',
      'vendor/github.com/a/b/go.mod': 'module github.com/a/b\n',
      'vendor/github.com/a/b/b.go': 'package b\n\nimport "github.com/c/d"\n\nvar B = d.D\n',
      'vendor/github.com/c/d/d.go': 'package d\n\nvar D = 1\n',
    },
    {
      'staging/x/x.go:5 B': 'vendor/github.com/a/b/b.go:5',
      'vendor/github.com/a/b/b.go:5 D': 'vendor/github.com/c/d/d.go:3',
    },
  ));

test('JavaScript: what a variable of a file is given later says what it is', () =>
  check(
    {
      'use.js':
        "import { Parser } from 'somewhere';\nimport { Shop } from './shop.js';\nlet parser;\nlet shop;\nlet either;\nexport function start(x) {\n  parser = new Parser();\n  shop = new Shop();\n  either = new Shop();\n  if (x) either = new Parser();\n}\nexport function run() {\n  parser.setLanguage(1);\n  shop.openDoors();\n  either.openDoors();\n}\n",
      'app.js': 'export class App {\n  setLanguage(x) {\n    return x;\n  }\n}\n',
      'shop.js': 'export class Shop {\n  openDoors() {}\n}\nexport class Zoo {\n  openDoors() {}\n}\n',
    },
    { 'use.js:13 setLanguage': null, 'use.js:14 openDoors': 'shop.js:2', 'use.js:15 openDoors': null },
  ));

test('Java: methods of one class are never written anew by each other, and those of a base are, whatever they take', () =>
  check(
    {
      'A.java':
        'class A {\n  static <T> T raise(T t) { return t; }\n  static <T extends Throwable> T raise(T t) { return t; }\n  void go(Exception e) { raise(e); }\n}\n',
      'Base.java': 'class Base<K> {\n  void six(Object o, K k) {}\n}\n',
      'Sub.java': 'class Sub<K> extends Base<K> {\n  void six(Object o, K k) {}\n  void go(K k) { six(k, k); }\n}\n',
    },
    { 'A.java:4 raise': null, 'Sub.java:3 six': 'Sub.java:2' },
  ));

test('Java: a private field of a base is no field of what extends it', () =>
  check(
    {
      'Base.java':
        'class Base {\n  private Log log;\n  Log open;\n  static class Log { void info() {} }\n  void own() { log.info(); }\n}\n',
      'Log2.java': 'class Log2 { void info() {} }\n',
      'A.java':
        'class A {\n  Log2 log;\n  Log2 open;\n  class Row extends Base {\n    void x() {\n      log.info();\n      open.info();\n    }\n  }\n  Base b = new Base() {\n    void y() {\n      log.info();\n      open.info();\n    }\n  };\n}\n',
    },
    {
      'Base.java:5 info': 'Base.java:4',
      'A.java:6 info': 'Log2.java:1',
      'A.java:7 info': 'Base.java:4',
      'A.java:12 info': 'Log2.java:1',
      'A.java:13 info': 'Base.java:4',
    },
  ));

test('Java: a class without a name has the classes of its base before those around it, and what it writes anew is not that of the base', () =>
  check(
    {
      'A.java':
        'class A {\n  interface Call { void stop(); }\n  L l = new L() {\n    public void on(Call c) { c.stop(); }\n  };\n  void go(Call c) { c.stop(); }\n  void run() {\n    new L() {\n      public void on(Call c) {}\n    }.on(null);\n  }\n}\n',
      'L.java': 'interface L {\n  interface Call { void stop(); }\n  void on(Call c);\n}\n',
    },
    { 'A.java:4 stop': 'L.java:2', 'A.java:6 stop': 'A.java:2', 'A.java:10 on': null },
  ));

test('Java: of two classes of one name, the outermost is the one that other classes mean', () =>
  check(
    {
      'A.java':
        'class Base {\n  static class K { void a() {} }\n}\nclass K {\n  void b() {}\n}\nclass A {\n  K k;\n  void go() { k.b(); }\n}\n',
    },
    { 'A.java:8 K': 'A.java:4', 'A.java:9 b': 'A.java:5' },
  ));

test('Java: classes without a name, one inside the other, take no longer than they are long', async () => {
  const depth = 60;
  const open = 'new L() { public void on(Call c) { c.stop(); use('.repeat(depth);
  const src = `class A {\n  void use(L l) {}\n  void go() { use(${open}null${'); } }'.repeat(depth)}); }\n}\n`;
  const start = performance.now();
  await check(
    { 'A.java': src, 'L.java': 'interface L {\n  interface Call { void stop(); }\n  void on(Call c);\n}\n' },
    { 'A.java:3 stop': 'L.java:2' },
  );
  assert.ok(performance.now() - start < 10_000);
});

test('JavaScript: an object that only looks like a component keeps its own functions', () =>
  check(
    {
      'base.js': 'export default {\n  load() {},\n};\n',
      'w.js':
        "import base from './base';\nexport const widget = {\n  extends: base,\n  load() {},\n  open() {\n    this.load();\n  },\n};\nexport const grid = {\n  actions: { save() {} },\n  init() {\n    this.fill();\n  },\n  fill() {},\n};\n",
      'u.js': "import { widget, grid } from './w';\nwidget.load();\nwidget.open();\ngrid.init();\ngrid.fill();\n",
    },
    {
      'w.js:6 load': 'w.js:4',
      'w.js:12 fill': 'w.js:14',
      'u.js:2 load': 'w.js:4',
      'u.js:3 open': 'w.js:5',
      'u.js:4 init': 'w.js:11',
      'u.js:5 fill': 'w.js:14',
    },
  ));

test('JavaScript: what is exported under the name of another has its own members', () =>
  check(
    {
      's.js':
        'const store = {\n  go() {},\n};\nconst inner = {\n  go() {},\n  only() {},\n};\nexport { inner as store, store as inner };\n',
      'u.js': "import { store, inner } from './s';\nstore.go();\ninner.go();\nstore.only();\n",
    },
    { 'u.js:2 go': 's.js:5', 'u.js:3 go': 's.js:2', 'u.js:4 only': 's.js:6' },
  ));

test('Vue: a ref on a plain tag is no component, though there is one of that name', () =>
  check(
    {
      'Form.vue': '<script>\nexport default {\n  methods: {\n    reset() {},\n  },\n};\n</script>\n',
      'A.vue':
        '<template>\n  <form ref="plain"></form>\n  <Form ref="real" />\n</template>\n<script>\nimport Form from \'./Form.vue\';\nexport default {\n  components: { Form },\n  methods: {\n    a() {\n      this.$refs.plain.reset();\n      this.$refs.real.reset();\n    },\n  },\n};\n</script>\n',
    },
    { 'A.vue:11 reset': null, 'A.vue:12 reset': 'Form.vue:4' },
  ));

test('Vue: filters that are written somewhere else', () =>
  check(
    {
      'lib.js': 'export function low() {}\nexport function mid() {}\n',
      'mix.js': 'export default {\n  filters: {\n    mixed() {},\n  },\n};\n',
      'A.vue':
        "<template>\n  <p>{{ a | low }}</p>\n  <p>{{ a | middle }}</p>\n  <p>{{ a | high }}</p>\n  <p>{{ a | mixed }}</p>\n  <p>{{ a | own }}</p>\n</template>\n<script>\nimport { low, mid } from './lib';\nimport mix from './mix';\nfunction high() {}\nexport default {\n  mixins: [mix],\n  filters: {\n    low,\n    middle: mid,\n    high,\n    own() {},\n  },\n};\n</script>\n",
    },
    {
      'A.vue:2 low': 'lib.js:1',
      'A.vue:3 middle': 'lib.js:2',
      'A.vue:4 high': 'A.vue:11',
      'A.vue:5 mixed': 'mix.js:3',
      'A.vue:6 own': 'A.vue:18',
    },
  ));

test('Vue: a method that only `this` reaches still makes its name one of several', () =>
  check(
    {
      'calc.js': 'export class Calc {\n  getData() {}\n}\n',
      'A.vue':
        "<script>\nexport default {\n  methods: {\n    getData() {},\n    drop(e) {\n      e.dataTransfer.getData('x');\n      this.getData();\n    },\n  },\n};\n</script>\n",
    },
    { 'A.vue:6 getData': null, 'A.vue:7 getData': 'A.vue:4' },
  ));

test('Java: a class that a base keeps for itself, or for its package, is unknown to what extends it', () =>
  check(
    {
      'p/Base.java':
        'package p;\npublic class Base {\n  private static class Own { void stop() {} }\n  static class Near { void stop() {} }\n  protected static class Open { void stop() {} }\n}\n',
      'q/A.java':
        'package q;\nimport p.Base;\nclass A {\n  static class Own { void stop() {} }\n  static class Near { void stop() {} }\n  static class Open { void stop() {} }\n  Base b = new Base() {\n    void on(Own a, Near b, Open c) {\n      a.stop();\n      b.stop();\n      c.stop();\n    }\n  };\n}\n',
    },
    {
      'q/A.java:8 Own': 'q/A.java:4',
      'q/A.java:8 Near': 'q/A.java:5',
      'q/A.java:8 Open': 'p/Base.java:5',
      'q/A.java:9 stop': 'q/A.java:4',
      'q/A.java:10 stop': 'q/A.java:5',
      'q/A.java:11 stop': 'p/Base.java:5',
    },
  ));

test('Java: a method with type parameters of its own replaces only what is bound in the same way', () =>
  check(
    {
      'Base.java': 'class Base<T> {\n  void q(String s, T t) {}\n}\n',
      'Sub.java':
        'class Sub extends Base<String> {\n  <X extends Number> void q(String s, X x) {}\n  void go() { q("a", "b"); }\n}\n',
    },
    { 'Sub.java:3 q': null },
  ));

test('Java: a method may be called like a private field, and an annotation may say "private"', () =>
  check(
    {
      'Log.java': 'class Log {\n  void info() {}\n}\n',
      'Base.java':
        'class Base {\n  private Log log;\n  @SuppressWarnings({"private"}) Log open;\n  Log log(CharSequence a) { return log; }\n  Log log(Runnable b) { return log; }\n}\n',
      'A.java':
        'class A extends Base {\n  void go(java.util.function.Supplier<String> u) {\n    log(u.get()).info();\n    open.info();\n  }\n}\n',
    },
    { 'A.java:3 info': 'Log.java:2', 'A.java:4 info': 'Log.java:2' },
  ));

test('Vue: a method comes before an option of the same name, wherever that stands', () =>
  check(
    {
      'mix.js':
        'export const listMixin = {\n  async fetch() {},\n  validate({ params }) {},\n  methods: {\n    fetch() {},\n    validate() {},\n    go() {\n      this.validate();\n      this.fetch();\n    },\n  },\n};\nexport const grid = {\n  actions: {},\n  update() {},\n  go() {\n    this.update();\n  },\n};\n',
    },
    { 'mix.js:8 validate': 'mix.js:6', 'mix.js:9 fetch': 'mix.js:5', 'mix.js:17 update': 'mix.js:15' },
  ));

test('Vue: a ref on a component whose tag is written small', () =>
  check(
    {
      'Editor.vue': '<script>\nexport default {\n  methods: {\n    resetAll() {},\n  },\n};\n</script>\n',
      'A.vue':
        '<template>\n  <editor ref="ed" />\n</template>\n<script>\nimport Editor from \'./Editor.vue\';\nexport default {\n  components: { Editor },\n  methods: {\n    go() {\n      this.$refs.ed.resetAll();\n    },\n  },\n};\n</script>\n',
    },
    { 'A.vue:2 editor': 'Editor.vue', 'A.vue:10 resetAll': 'Editor.vue:4' },
  ));

test('Rust: a crate is known by its name, whatever stands before that, and wherever its first file is', () =>
  check(
    {
      'Cargo.toml': '[package]\nauthors = ["A <a@b.c>"]\nname = "mini-box"\n\n[[bin]]\nname = "other"\npath = "src/bin/run.rs"\n',
      'src/lib.rs': 'pub mod frame;\npub fn start() {}\n',
      'src/frame.rs': 'pub struct Frame;\n',
      'src/bin/run.rs': 'use mini_box::{frame::Frame, start};\nfn main() {\n    start();\n    let f: Frame;\n}\n',
      'two/Cargo.toml': '[package]\nname = "two-tools"\n\n[lib]\nname = "two"\npath = "code/two.rs"\n',
      'two/code/two.rs': 'pub mod deep;\npub fn go() {}\n',
      'two/code/deep.rs': 'pub fn down() {}\n',
      'src/uses.rs': 'use two::{deep::down, go};\nfn f() {\n    go();\n    down();\n}\n',
    },
    {
      'src/bin/run.rs:3 start': 'src/lib.rs:2',
      'src/bin/run.rs:4 Frame': 'src/frame.rs:1',
      'src/uses.rs:3 go': 'two/code/two.rs:2',
      'src/uses.rs:4 down': 'two/code/deep.rs:1',
    },
  ));

test('Rust: a library, and the crate of the same name that makes it known to Python', () =>
  check(
    {
      'core/Cargo.toml': '[package]\nname = "tokens"\n',
      'core/src/lib.rs': 'pub mod model;\npub fn run() {}\n',
      'core/src/model.rs': 'pub struct Model;\n',
      'python/Cargo.toml':
        '[package]\nname = "tokens-python"\n\n[lib]\nname = "tokens"\n\n[dependencies]\ntokens = { path = "../core" }\n',
      'python/src/lib.rs': 'pub mod model;\nfn f() {\n    tokens::run();\n}\n',
      'python/src/model.rs': 'pub struct Model;\n',
      'python/tests/all.rs': 'use tokens::run;\nfn t() {\n    run();\n}\n',
      'cli/Cargo.toml': '[package]\nname = "cli"\n\n[dependencies]\ntokens.workspace = true\n',
      'cli/src/main.rs': 'use tokens::{model::Model, run};\nfn main() {\n    run();\n    let m: Model;\n}\n',
    },
    {
      'python/src/lib.rs:3 run': 'core/src/lib.rs:2',
      'python/tests/all.rs:3 run': 'core/src/lib.rs:2',
      'cli/src/main.rs:3 run': 'core/src/lib.rs:2',
      'cli/src/main.rs:4 Model': 'core/src/model.rs:1',
    },
  ));

test('Rust: what comes after the head of a table in Cargo.toml, and a crate that is called core', () =>
  check(
    {
      'Cargo.toml':
        '  [ package ] # it\r\nname = "tokens"\r\n\r\n[lib]\r\nbench = false\r\n\r\n[[bin]] # the program\r\nname = "tool"\r\npath = "src/main.rs"\r\n',
      'src/lib.rs': 'pub fn run() {}\n',
      'src/main.rs': 'use tokens::run;\nfn main() {\n    run();\n}\n',
      'base/Cargo.toml': '[package]\nname = "core"\n',
      'base/src/lib.rs': 'pub fn swap() {}\n',
      'with/Cargo.toml': '[package]\nname = "with"\n[dependencies]\ncore = { path = "../base" }\n',
      'with/src/lib.rs': 'use core::swap;\nfn f() {\n    swap();\n}\n',
      'sans/Cargo.toml': '[package]\nname = "sans"\n',
      'sans/src/lib.rs': 'use core::swap;\nfn f() {\n    swap();\n}\n',
    },
    {
      'src/main.rs:3 run': 'src/lib.rs:1',
      'with/src/lib.rs:3 swap': 'base/src/lib.rs:1',
      'sans/src/lib.rs:3 swap': null,
    },
  ));

// Keep this one last: it takes the files of all tests above.
test('no file stops the map, wherever it breaks off', async () => {
  const next = random(9);
  const src = 'fn f() {\n match c {\n 1 => {}\n 2 => {\n'; // this one did
  await arrowsOf([{ path: 'a.rs', dir: '', lang: 'rust', src }], new Map());
  assert.ok(new Set(checked.map((f) => f.lang)).size > 8);
  for (const f of checked) {
    if (!f.lang) continue;
    const cuts = Array.from({ length: 8 }, () => Math.floor(next() * f.src.length));
    for (const at of [...cuts, f.src.lastIndexOf('}')]) {
      const part = f.src.slice(0, Math.max(at, 1));
      await arrowsOf([{ ...f, src: part }], f.packages).catch((e) => assert.fail(`${e.stack}\n${f.path}: ${part}`));
    }
  }
});
