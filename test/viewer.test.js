// The parts of the viewer that need no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { bundle } from '../src/emit.js';
import { Camera, zoomPath } from '../viewer/camera.js';
import { docOf, importLine, signature } from '../viewer/excerpt.js';
import { titleOf } from '../viewer/symbols.js';
import { TOKENS, refAtPoint, tokenize } from '../viewer/highlight.js';
import { CLASS_NAME, namesOf, tailsOf } from '../viewer/graph.js';
import { clip, clipInside, clipName, fitFileName, fitLine, fitName } from '../viewer/labels.js';
import { HUES, widthOf } from '../viewer/layout.js';
import { circlesOf, namelessIn } from '../viewer/doubts.js';
import { callsIn, runOf } from '../viewer/calls.js';
import { score, search, searchText } from '../viewer/search.js';
import { entryPoints, mostLeanedOn, purposeOf, reachOf, relationsOf, spreadOut } from '../viewer/relations.js';
import { findPath, mentionOf, meetingPoint } from '../viewer/trace.js';
import { stopsOf } from '../viewer/tour.js';
import { LANGUAGES } from '../viewer/strings.js';
import { THEMES } from '../viewer/theme.js';
import { ROOT, SHOP, mapOf, modelOf, random, rounds, withProject } from './helpers.js';

const own = mapOf(await modelOf(ROOT), { show: [true, true, true, true] });

test('the modules join into one script that parses', () => {
  const src = bundle();
  assert.doesNotThrow(() => new vm.Script(`{\n${src}\n}`));
  assert.doesNotMatch(src, /^(import|export)\b/m);
});

test('every language has the same words, taking the same arguments', () => {
  const shape = (o) =>
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => [k, typeof v === 'object' ? shape(v) : typeof v === 'function' ? v.length : typeof v]),
    );
  const { en, ...others } = LANGUAGES;
  for (const [id, { words }] of Object.entries(others)) assert.deepEqual(shape(words), shape(en.words), id);
  for (const { words } of Object.values(LANGUAGES)) {
    for (const [k, v] of Object.entries({ ...words, ...words.kinds }))
      if (typeof v === 'string' && k !== 'space') assert.ok(v.trim(), `${k} is empty`);
  }
});

// ---- colours ------------------------------------------------------------------------------------
/** Relative luminance of an oklch() colour, through linear sRGB clipped to the screen's gamut. */
function luminance(css) {
  const [, L, C, H] = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/.exec(css).map(Number);
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const fit = (v) => Math.min(1, Math.max(0, v));
  const R = fit(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const G = fit(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const B = fit(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('light and dark define the same colours', () => {
  const shape = (o) =>
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? v.length : typeof v === 'object' ? shape(v) : typeof v]),
    );
  assert.deepEqual(shape(THEMES.dark), shape(THEMES.light));
});

const lightness = (css) => Number(/oklch\(([\d.]+)/.exec(css)[1]);
test('the steps of the history are apart from one another, and the oldest from what has no colour at all', () => {
  for (const [name, { heat, faded, ground, heatLand }] of Object.entries(THEMES)) {
    const apart = (a, b) => Math.abs(lightness(a) - lightness(b)) + 1e-9;
    heat.forEach((c, i) => i && assert.ok(apart(c, heat[i - 1]) >= 0.06, `${name}: ${heat[i - 1]} and ${c}`));
    assert.ok(apart(heat[0], faded) >= 0.05, `${name}: ${heat[0]} on ${faded}`);
    for (const g of heatLand) assert.ok(apart(heat[0], g) >= 0.05, `${name}: ${heat[0]} in ${g}`);
    for (const g of ground) assert.ok(apart(heat[0], g) >= 0.02, `${name}: ${heat[0]} on ${g}`);
  }
});

for (const [name, t] of Object.entries(THEMES)) {
  test(`${name}: names and code can be read on every colour they are drawn on`, () => {
    const bad = [];
    const need = (what, ink, paper, least) => {
      const c = contrast(ink, paper);
      if (c < least) bad.push(`${what}: ${c.toFixed(2)} < ${least}`);
    };
    for (const h of HUES) {
      for (const paper of ['land', 'inner', 'sheet', 'func', 'type']) need(`name on ${paper} ${h}`, t.name(h), t[paper](h), 4.5);
      for (const paper of ['sheet', 'func']) {
        for (const [token, ink] of Object.entries(t.code)) need(`${token} on ${paper} ${h}`, ink, t[paper](h), 4.5);
        need(`count on ${paper} ${h}`, t.mute, t[paper](h), 4);
      }
      need(`arrow out on land ${h}`, t.out, t.sheet(h), 3);
      need(`arrow in on land ${h}`, t.in, t.sheet(h), 3);
    }
    for (const paper of t.heat) need(`ink on ${paper}`, t.ink, paper, 4.5);
    for (const [i, paper] of t.heat.entries())
      if (i) need(`step ${i} of the history beside the one before`, paper, t.heat[i - 1], 1.18);
    for (const paper of [...t.ground, t.faded, t.fadedLand]) {
      need(`ink on ${paper}`, t.ink, paper, 7);
      need(`mute on ${paper}`, t.mute, paper, 4);
    }
    for (const [token, ink] of Object.entries(t.code)) need(`${token} on faded`, ink, t.faded, 4);
    assert.deepEqual(bad, []);
  });
}

// ---- labels, camera -------------------------------------------------------------------------------
const pen = { font: '', measureText: (s) => ({ width: s.length * 0.52 * Number(/([\d.]+)px/.exec(pen.font)[1]) }) };

test('a fitted name always stays inside its box', () => {
  const next = random(3);
  const names = [
    'api',
    'docker',
    'kubernetesaudit',
    'manager_run.go',
    'src/main/java',
    'notification-sentinel',
    'x',
    'a_very_long_name_that_never_ends.go',
  ];
  for (let i = 0; i < rounds(3000); i++) {
    const name = names[Math.floor(next() * names.length)];
    const w = 8 + next() ** 2 * 300;
    const h = 8 + next() ** 2 * 300;
    const fit = fitName(pen, [name], w, h, { weight: 700, min: 9.5, max: 24 });
    if (!fit) continue;
    pen.font = `700 ${fit.size}px x`;
    const long = Math.max(...fit.lines.map((s) => pen.measureText(s).width));
    const thick = fit.size * fit.lines.length;
    const [bw, bh] = fit.turned ? [thick, long] : [long, thick];
    assert.ok(bw <= w && bh <= h && fit.size >= 9, `${name} in ${w.toFixed()}x${h.toFixed()}: ${JSON.stringify(fit)}`);
    assert.ok(fit.lines.join('').length >= Math.min(5, name.length), `${name} cut to ${fit.lines}`);
  }
});

test('a dot in a name is a better place to cut than a capital, and no reason to show an ending alone', () => {
  const names = ['NodaTime', 'NodaTime.Test', 'NodaTime.TzdbCompiler', 'NodaTime.Tools.Dump'];
  const tails = tailsOf(names);
  assert.equal(tails.get('NodaTime.TzdbCompiler').at(-1), '…TzdbCompiler');
  assert.equal(tails.get('NodaTime.Tools.Dump').at(-1), '…Tools.Dump');
  const files = tailsOf(['Order.cs', 'Order.ts', 'Order.js', 'Order.py']);
  assert.deepEqual([...files.values()].flat(), []);
});

test('overloads and namesakes are told apart', () =>
  withProject(
    {
      ...SHOP,
      'a.cpp': 'class A {\n  void f(const char *s, int n = 1) {}\n  void f(int) {}\n};\ntemplate <class T> struct B {};\n',
      'b.py': 'class P:\n  def x(self): pass\n  def x(self, v): pass\n  def y(self): pass\n',
      'T.cs':
        'interface I<T> { }\ninterface I<TKey, TValue> { }\nclass C { void F(in int a, [X] Dictionary<string, int> b, string c = "(,") { } void F() { } }\n',
    },
    async (dir) => {
      const { graph } = mapOf(await modelOf(dir));
      const titles = (path) => graph.syms.filter((s) => s.file.path === path).map(titleOf);
      assert.deepEqual(titles('a.cpp'), ['A', 'A.f(const char *, int)', 'A.f(int)', 'B']);
      assert.deepEqual(titles('b.py'), ['P', 'P.x:2', 'P.x:3', 'P.y']);
      assert.deepEqual(titles('T.cs'), ['I<T>', 'I<TKey, TValue>', 'C', 'C.F(int, Dictionary<string, int>, string)', 'C.F()']);
      const { kinds } = LANGUAGES.en.words;
      const order = graph.syms.filter((s) => s.file.path === 'src/Shop/Order.cs').map((s) => kinds[s.kind]);
      assert.deepEqual(order, ['Class', 'Constructor', 'Constructor', 'Property', 'Method', 'Method']);
      const [main] = graph.syms.filter((s) => s.name === 'Order');
      assert.deepEqual(
        main.parts.map((s) => s.file.name),
        ['Order.cs', 'Order.Rules.cs', 'Order.Generated.cs'],
      );
    },
  ));

test('a string is one colour but for the names in its holes', () =>
  withProject(SHOP, async (dir) => {
    const { graph } = mapOf(await modelOf(dir));
    const f = graph.files.find((x) => x.name === 'Till.cs');
    const line = tokenize(f)[4].filter(([, t]) => t.trim());
    const [link, text] = [TOKENS.indexOf('link'), TOKENS.indexOf('str')];
    assert.deepEqual(
      line.filter(([, , c]) => c === link).map(([, t]) => t),
      ['Total', 'Order', 'Total'],
    );
    assert.match(line.find(([, , c]) => c === text)[1], /^\$"\{order\./);
  }));

test('names that begin alike are cut at the front, so that they can be told apart', () => {
  const names = ['ZSTD_seekable_init', 'ZSTD_seekable_free', 'ZSTD_seekable_read', 'ZSTD_x', 'other'];
  const tails = tailsOf(names);
  assert.deepEqual(tails.get(names[0]), ['…seekable_init', '…init']);
  assert.deepEqual(tails.get('other'), []);
  pen.font = '500 10px x';
  const cut = names.slice(0, 3).map((s) => fitLine(pen, [s, ...tails.get(s)], 36));
  assert.equal(new Set(cut).size, 3, cut.join());
  assert.equal(fitLine(pen, [names[0], ...tails.get(names[0])], 500), names[0]);
  const file = { name: 'csharp-declare.js', names: ['csharp-declare.js', 'csharp-declare', '…declare.js'] };
  for (let w = 0; w < 120; w++) assert.doesNotMatch(fitFileName(pen, file, w), /^….*…$/);
  for (let w = 0; w < 60; w++) assert.doesNotMatch(clip(pen, 'ab😀😀cd', w), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test('long names are set in lines that end where a word does, and are never cut at both ends', () => {
  const files = [
    ...['', '.TResult', 'Extensions', 'Extensions.TResult'].map((s) => `CircuitBreakerStrategyOptions${s}.cs`),
    ...['Opened', 'Closed', 'HalfOpened'].map((s) => `OnCircuit${s}Arguments.cs`),
    ...['HTTPServer.cs', '_private_module.cs', 'Retry.cs', 'x.y.cs', '__init__.py', 'kubernetesaudit.cs'],
  ];
  const names = namesOf(files, '.cs');
  assert.deepEqual(names.get('Retry.cs'), ['Retry.cs', 'Retry']);
  assert.deepEqual(names.get('__init__.py'), ['__init__.py']);
  const cuts = [];
  let [cut, all] = [0, 0];
  for (const file of files)
    for (let w = 24; w < 160; w += 8)
      for (let h = 14; h < 90; h += 8) {
        const fit = fitName(pen, names.get(file), w, h, { weight: 500, min: 9, max: 12 });
        if (!fit) continue;
        const text = fit.lines.join('');
        assert.doesNotMatch(text, /^….*…$/, `${file} in ${w}x${h}`);
        assert.ok(file.includes(text.replace(/…/g, '')), text);
        assert.ok(!fit.lines.some((s) => /^\.?(cs|py)$/.test(s)), `an ending alone: ${fit.lines}`);
        all++;
        if (text.includes('…')) cut++;
        else cuts.push(...fit.lines.slice(0, -1));
      }
  assert.ok(cuts.includes('Strategy') || cuts.includes('CircuitBreaker'), [...new Set(cuts)].join());
  assert.ok(cut < all * 0.5, `${cut} of ${all} are cut`);
});

function camera() {
  const cam = new Camera();
  Object.assign(cam, { w: 1200, h: 800, root: { type: 'dir', kids: [], x: 0, y: 0, w: 900, h: 700 }, smallest: 0.001 });
  cam.set([450, 350, 1.2]);
  return cam;
}

test('zooming keeps the point under the pointer where it is', () => {
  const cam = camera();
  const before = cam.at(300, 200);
  for (const f of [1.7, 30, 0.01, 1e9]) {
    cam.zoomAt(300, 200, f);
    const after = cam.at(300, 200);
    assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) < 1e-6, `factor ${f}`);
  }
});

test('a flight starts where we are and ends where it should', () => {
  const next = random(11);
  for (let i = 0; i < rounds(200); i++) {
    const a = [next() * 900, next() * 700, 10 ** (next() * 6 - 3)];
    const b = i % 10 ? [next() * 900, next() * 700, 10 ** (next() * 6 - 3)] : [a[0], a[1], a[2] * 5];
    const path = zoomPath(a, b);
    for (const [t, want] of [
      [0, a],
      [1, b],
    ]) {
      path
        .at(t)
        .forEach((v, k) =>
          assert.ok(
            Math.abs(v - want[k]) <= 1e-6 * Math.max(1, Math.abs(want[k])),
            `end ${t}, part ${k}: ${v} is not ${want[k]}`,
          ),
        );
    }
    for (let t = 0; t <= 1; t += 0.05) assert.ok(path.at(t).every(Number.isFinite) && path.at(t)[2] > 0);
  }
});

// ---- text -------------------------------------------------------------------------------------------
test('highlighting never changes, drops or moves a character', () => {
  for (const f of own.graph.files) {
    const lines = f.src.split('\n');
    const tokens = tokenize(f);
    assert.equal(tokens.length, lines.length, f.path);
    lines.forEach((l, i) => {
      let col = 0;
      let out = '';
      for (const [at, text] of tokens[i]) {
        assert.ok(at >= col, `${f.path}:${i + 1} overlaps`);
        out += ' '.repeat(at - col) + text;
        col = at + widthOf(text);
      }
      let want = '';
      for (const c of l) want += c === '\t' ? ' '.repeat(4 - (widthOf(want) % 4)) : c;
      assert.equal(out.trimEnd(), want.trimEnd(), `${f.path}:${i + 1}`);
    });
  }
});

test('the reference under a character is found, and only there', () => {
  let checked = 0;
  for (const f of own.graph.files) {
    const lines = f.src.split('\n');
    let bol = 0;
    const starts = lines.map((l) => {
      const at = bol;
      bol += l.length + 1;
      return at;
    });
    for (let r = 0; r < f.refAt.length; r += 7) {
      const line = starts.findLastIndex((s) => s <= f.refAt[r]);
      const v0 = widthOf(f.src.slice(starts[line], f.refAt[r]));
      const v1 = v0 + widthOf(f.src.slice(f.refAt[r], f.refAt[r] + f.refLen[r]), v0);
      assert.deepEqual(refAtPoint(f, line, v0 + 0.5), { to: f.refTo[r], line, v0, v1 }, `${f.path}:${line + 1}`);
      assert.notDeepEqual(refAtPoint(f, line, v1 + 0.1)?.v0, v0);
      checked++;
    }
  }
  assert.ok(checked > 100);
});

test('signatures and comments come out whole, in every language', () =>
  withProject(
    {
      'a.go':
        'package a\n\n// Add adds.\n// It is exact.\n//go:noinline\nfunc Add(\n\ta int,\n\tb int,\n) int {\n\treturn a + b\n}\n\n// T holds.\ntype T struct {\n\tn int\n}\n',
      'b.py':
        'def add(a, b=1):\n    """Add two numbers.\n\n    More text.\n    """\n    return a + b\n\n\ndef bare(a):\n    return "x: y"\n',
      'c.c':
        '/**\n * @brief Adds.\n */\nstatic int add(int a, int b)\n{\n  return a + b;\n}\n#include <x.h>\nint next(void) { return 0; }\n',
      'd.ts': '/** Adds. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n',
    },
    async (dir) => {
      const { graph } = mapOf(await modelOf(dir));
      const get = (path, name) => graph.syms.find((s) => s.file.path === path && s.name === name);
      const see = (path, name) => [signature(get(path, name)), docOf(get(path, name))];
      assert.deepEqual(see('a.go', 'Add'), ['func Add(\n  a int,\n  b int,\n) int', 'Add adds. It is exact.']);
      assert.deepEqual(see('a.go', 'T'), ['type T struct {\n  n int\n}', 'T holds.']);
      assert.deepEqual(see('b.py', 'add'), ['def add(a, b=1):', 'Add two numbers.']);
      assert.deepEqual(see('b.py', 'bare'), ['def bare(a):', '']);
      assert.deepEqual(see('c.c', 'add'), ['static int add(int a, int b)', 'Adds.']);
      assert.deepEqual(see('c.c', 'next')[1], '');
      assert.deepEqual(see('d.ts', 'add'), ['export function add(a: number, b: number): number', 'Adds.']);
    },
  ));

test('a comment on Java code is shown as prose, without its tags', () =>
  withProject(
    {
      'A.java':
        '/**\n * Reads {@link java.util.Map maps}, <strong>all</strong> of {@code a < b}.\n *\n * <pre>{@code\n * new A();\n * }</pre>\n *\n * @param <T> what\n */\npublic class A<T> {}\n',
    },
    async (dir) => {
      const { graph } = mapOf(await modelOf(dir));
      const doc = docOf(graph.syms.find((s) => s.name === 'A'));
      assert.match(doc, /^Reads .*maps, all of a < b\.$/);
    },
  ));

test('folders in a circle, and functions that nothing names', () =>
  withProject(
    {
      'a/one.py': 'from b.two import two\n\ndef one():\n    return two() + two()\n\ndef lonely():\n    x = 1\n    return x\n',
      'b/two.py':
        'def two():\n    from a.one import one\n    return one\n\ndef clean_name():\n    return getattr(1, "clean_%s" % "name")\n\ndef said():\n    return 1\n\n@app.route("/")\ndef routed():\n    return 1\n',
      'c/m.c':
        '#define RUN(m) step_##m##_body()\nint step_fast_body(void) {\n  return 1;\n}\nint quite_alone(void) {\n  return 2;\n}\n',
      'c/r.rs':
        'struct A;\nimpl Read for A {\n    fn read_all(&self) {\n        let x = 1;\n    }\n}\nimpl A {\n    fn forgotten(&self) {\n        let x = 1;\n    }\n}\n',
      'c/w.js': 'export class W {\n  walk(n) {\n    return this[n.t](n);\n  }\n  if_statement(n) {\n    return n;\n  }\n}\n',
      'c/D.cs':
        'class D {\n  public void Deconstruct(out int a)\n  {\n    a = 1;\n  }\n  public static D operator +(D a, D b)\n  {\n    return a;\n  }\n}\n',
      'c/V.vue':
        '<script>\nexport default {\n  beforeUnmount() {\n    return 1;\n  },\n  methods: {},\n};\nexport function beforeMount() {\n  return 1;\n}\n</script>\n',
      'c/hook.js': 'function updated() {\n  return 1;\n}\n',
      'c/mixin.js':
        'export default {\n  created() {\n    return 1;\n  },\n  watch: {\n    shown_now() {\n      return 1;\n    },\n  },\n};\n',
      'README.md': '## Options\n\n## config\n',
      'c/keep.js':
        'export class Keep {\n  get(key) {\n    return this[key];\n  }\n  parseOptions(n) {\n    return n;\n  }\n}\nnew Keep().get(1);\n',
      'examples/x.py': 'def shown():\n    x = 1\n    return x\n',
      'tests/test_x.py': 'def test_it():\n    run("said")\n',
    },
    async (dir) => {
      const { graph, root } = mapOf(await modelOf(dir));
      const circles = circlesOf(graph, root).map(({ from, to, count, back }) => [from.name, to.name, count, back]);
      assert.deepEqual(
        circles,
        [['b', 'a', 1, 2]].map(([a, b]) => [a, b, ...circles[0].slice(2)]),
      );
      assert.ok(circles[0][2] <= circles[0][3], 'the weaker way comes first');
      assert.deepEqual(
        namelessIn(graph, root)
          .map((s) => s.name)
          .sort(),
        ['forgotten', 'lonely', 'parseOptions', 'quite_alone', 'updated'],
      );
    },
  ));

test('a name cut in the middle keeps both ends, or is not shown', () => {
  const g = { measureText: (s) => ({ width: [...s].length * 5 }) };
  assert.equal(clipInside(g, 'AsyncAdvancedBreakerSyntax', 80), 'AsyncAdv…rSyntax');
  assert.equal(clipInside(g, 'AsyncAdvancedBreakerSyntax', 40), '');
  assert.equal(clipInside(g, '很多字的名字很多字的名字😀很多字', 80), '');
});

// ---- search -------------------------------------------------------------------------------------------
test('a class shows its text without the docstring that stands above it; banners are no summaries', () =>
  withProject(
    {
      'a.py': 'class A(B):\n    """What it is.\n\n    More.\n    """\n\n    x = 1\n\n    def f(self):\n        pass\n',
      'b.c': '/*-*************\n*  Dependencies\n***************/\n#include <x.h>\nint b;\n',
      'c.ts': '// import { $ZodType } from "./schemas.js";\nexport const c = 1;\n',
    },
    async (dir) => {
      const { graph } = mapOf(await modelOf(dir));
      const a = graph.syms.find((s) => s.name === 'A');
      assert.equal(docOf(a), 'What it is.');
      assert.equal(signature(a), 'class A(B):\n    x = 1\n\n    def f(self):\n        pass');
      assert.deepEqual(
        graph.files.map((f) => f.doc),
        ['', '', ''],
      );
    },
  ));

test('users that are switched off are counted once each, and flat projects are ranked by files', () =>
  withProject(
    {
      'lib.py': 'class Cache:\n    def get(self):\n        pass\n\n    def put(self):\n        pass\n',
      'main.py': 'from lib import Cache\n\ndef run():\n    c = Cache()\n    c.get()\n',
      'more.py': 'from lib import Cache\n\ndef more():\n    Cache().put()\n',
      'tests/test_lib.py': 'from lib import Cache\n\ndef test_all():\n    c = Cache()\n    c.get()\n    c.put()\n',
    },
    async (dir) => {
      const { graph, root } = mapOf(await modelOf(dir));
      const { hidden } = relationsOf(
        graph,
        root,
        graph.syms.find((s) => s.name === 'Cache'),
      );
      assert.equal(hidden[1], 2); // the function, and the file for its import
      const { areas, byFile } = mostLeanedOn(graph);
      assert.equal(byFile, true);
      assert.deepEqual([areas[0][0].path, areas[0][1]], ['lib.py', 2]);
    },
  ));

test('docs/model.md names all that is in a map', () => {
  const said = fs.readFileSync(new URL('../docs/model.md', import.meta.url), 'utf8');
  const { model } = own.graph;
  const keys = [model, model.syms, ...model.files].flatMap((o) => Object.keys(o));
  for (const key of new Set(keys)) assert.match(said, new RegExp(`(^|[\\s{])${key}[:,]`, 'm'), key);
});

test('search: better matches come first', () => {
  const ranked = ['open', 'openFile', 'reOpen', 'reopen', 'o_p_e_n_ed'];
  const scores = ranked.map((s) => score(s, 'open'));
  assert.deepEqual(
    [...scores].sort((a, b) => b - a),
    scores,
  );
  assert.equal(score('close', 'open'), -1);
  const { graph, root } = own;
  assert.equal(search(graph, root, 'layout.js')[0].node.path, 'viewer/layout.js');
  assert.equal(search(graph, root, 'viewer/layout')[0].node.path, 'viewer/layout.js');
  assert.equal(search(graph, root, 'fitname')[0].node.name, 'fitName');
  assert.equal(search(graph, root, 'Camera.zoomAt')[0].node.name, 'zoomAt');
  assert.deepEqual(search(graph, root, '   '), []);
  assert.deepEqual(search(graph, root, 'zzzzqqqq'), []);
});

test('what is left of a name is not left of another as well', () => {
  const names = ['AsyncBreakerSyntax', 'AsyncFastBreakerSyntax', 'AsyncSlowBreakerSyntax', 'BreakerSyntax', 'AsyncRetry'];
  const rests = [...tailsOf(names)].flatMap(([name, tails]) => tails.map((t) => [t.slice(1), name]));
  assert.ok(rests.length > 2);
  for (const [t, name] of rests)
    for (const other of names) assert.ok(other === name || !other.endsWith(t) || t === name, `${t}: ${name}, ${other}`);
});

test('search in the text: lines and not hits, code first, whatever stands in the query', () =>
  withProject(
    {
      'src/a.py': 'x = 1\nallOut = allOut + 1  # AllOut\n\n\ny = "a.*b"\r\nz = allout',
      'tests/test_a.py': 'allOut = 3\n',
      'src/long.py': `a = "${'x'.repeat(500)}Needle${'y'.repeat(500)}"\n`,
      'src/many.py': 'same = 1\n'.repeat(6000),
      'README.md': '# One\n',
      'src/README.md': '# Two\n\nmore\n\nand more\n',
      'src/read.py': 'def readmessage():\n    pass\n',
    },
    async (dir) => {
      const { graph, root } = mapOf(await modelOf(dir));
      const find = (q, n) => {
        const r = searchText(graph, q, n);
        return [r.lines, r.files, ...r.hits.map((x) => `${x.node.path}:${x.line + 1}`)];
      };
      assert.deepEqual(find('allout'), [3, 2, 'src/a.py:2', 'src/a.py:6', 'tests/test_a.py:1']);
      assert.deepEqual(find('ALLOUT', 1), [3, 2, 'src/a.py:2']);
      assert.deepEqual(find('"a.*b"'), [1, 1, 'src/a.py:5']);
      assert.deepEqual(find('al'), [0, 0], 'two letters are everywhere');
      assert.deepEqual(find('(['), [0, 0]);
      const [{ before, hit, after }] = searchText(graph, 'needle').hits;
      assert.deepEqual([before.length, hit, after.length], [25, 'Needle', 160]);
      assert.equal(searchText(graph, 'same').isAll, false);
      assert.equal(search(graph, root, 'readme')[0].node.path, 'README.md');
    },
  ));

test('two things that do not lead to each other: who sets both going', () =>
  withProject(
    {
      'go.mod': 'module m\n',
      'a/a.go': '// Package a sends what it reads. And more.\npackage a\n\nfunc Send() { put() }\nfunc put() {}\n',
      'b/b.go': 'package b\n\nfunc Take() { get() }\nfunc get() {}\nfunc Alone() {}\n',
      'main.go':
        'package main\n\nimport (\n\t"m/a"\n\t"m/b"\n)\n\nfunc main() { run() }\nfunc run() {\n\ta.Send()\n\tb.Take()\n}\n',
    },
    async (dir) => {
      const { graph, root } = mapOf(await modelOf(dir));
      const get = (name) => graph.syms.find((s) => s.name === name);
      assert.equal(findPath(graph, root, get('put'), get('get')), null);
      assert.equal(meetingPoint(graph, root, get('put'), get('get')).name, 'run');
      assert.equal(meetingPoint(graph, root, get('put'), get('Alone')), null);
      // put is called by Send, that by run, and that by main.
      assert.deepEqual(reachOf(graph, root, get('put')), { others: 2, folders: 2 });
      assert.deepEqual(reachOf(graph, root, get('main')), { others: 0, folders: 0 });
      const folder = (name) => root.kids.find((k) => k.name === name);
      assert.deepEqual(purposeOf(folder('a')), { doc: 'Package a sends what it reads.' });
      assert.deepEqual(purposeOf(folder('b')), { names: ['Take'] });
    },
  ));

test('what a function calls is told in the order of its text, each once', () =>
  withProject(
    {
      'a.py':
        'LIMIT = 3\n\n\ndef main():\n    two()\n    one(LIMIT)\n\n    two()\n    main()\n\n\ndef one(n):\n    two()\n\n\ndef two():\n    pass\n',
    },
    async (dir) => {
      const { graph } = mapOf(await modelOf(dir));
      const calls = (name) =>
        callsIn(
          graph,
          graph.syms.find((s) => s.name === name),
        ).map((c) => [c.node.name, c.line + 1, c.count]);
      assert.deepEqual(calls('main'), [
        ['two', 5, 2],
        ['one', 6, 1],
      ]);
      assert.deepEqual(calls('one'), [['two', 13, 1]]);
      assert.deepEqual(calls('two'), []);
    },
  ));

test('what is made is called too; who uses a class does not use its heirs; what only its own file uses is no offer', () =>
  withProject(
    {
      'a.py':
        'class Base:\n    def go(self):\n        pass\n\n\nclass Part(Base):\n    def __init__(self):\n        helper()\n\n\ndef helper():\n    pass\n',
      'b.py': 'from a import Base, Part\n\n\ndef build(kind: Base):\n    return Part()\n\n\ndef top():\n    build(None)\n',
      'c.py': 'from a import Base\n\n\ndef take(b: Base):\n    pass\n\n\ndef far():\n    take(None)\n',
    },
    async (dir) => {
      const { graph, root } = mapOf(await modelOf(dir));
      const get = (name) => graph.syms.find((s) => s.name === name);
      const calls = callsIn(graph, get('build')).map((c) => c.node.name);
      assert.deepEqual(calls, ['Part'], 'and not the type of what it is given');
      assert.equal(runOf(graph, get('Part')).name, '__init__');
      // Part is used by build and that by top; take uses Base.
      assert.equal(reachOf(graph, root, get('Part')).others, 1);
      assert.deepEqual(purposeOf(graph.files.find((f) => f.path === 'a.py')).names.toSorted(), ['Base', 'Part']);
      assert.equal(purposeOf(graph.files.find((f) => f.path === 'c.py')), null);
    },
  ));

test('a path runs through functions, across interfaces, and is the shortest there is', () =>
  withProject(
    {
      'go.mod': 'module m\n',
      'main.go':
        'package main\n\nimport "m/src"\n\nfunc main() {\n\tstart()\n\tlong()\n}\nfunc long()  { start() }\nfunc start() { src.Run(src.New()) }\nfunc alone() {}\n',
      'src/src.go':
        'package src\n\ntype Source interface{ Read() string }\ntype File struct{}\n\nfunc New() Source { return &File{} }\nfunc Run(s Source) { s.Read() }\nfunc (f *File) Read() string { return open() }\nfunc open() string { return "" }\n',
    },
    async (dir) => {
      const { graph, root } = mapOf(await modelOf(dir));
      const get = (name) => graph.syms.find((s) => (s.recv ? `${s.recv}.${s.name}` : s.name) === name);
      const path = (a, b) =>
        findPath(graph, root, a, b)?.map((s) => `${s.how} ${s.node.recv || ''}${s.node.recv ? '.' : ''}${s.node.name}`);
      const whole = ['start main', 'uses start', 'uses Run', 'uses Source.Read', 'implemented File.Read', 'uses open'];
      assert.deepEqual(path(get('main'), get('open')), whole);
      const file = (name) => graph.files.find((f) => f.path === name);
      assert.deepEqual(path(file('main.go'), get('open')), ['start start', ...whole.slice(2)]);
      assert.deepEqual(
        path(
          root.kids.find((k) => k.path === 'src'),
          get('main'),
        ),
        undefined,
      );
      assert.deepEqual(path(get('alone'), get('open')), undefined);
      assert.equal(mentionOf(get('main'), get('start')), 5);
      assert.equal(mentionOf(get('start'), get('Run')), 9);
      assert.equal(mentionOf(get('alone'), get('Run')), null);
    },
  ));

test('third-party code is off at first, and the panel counts what is used there', () =>
  withProject(
    {
      'go.mod': 'module m\n',
      'main.go': 'package main\n\nimport "github.com/x/y"\n\nfunc main() { y.Go() }\n',
      'vendor/github.com/x/y/y.go': 'package y\n\nfunc Go() {}\n',
      'vendor/github.com/x/y/z.go': 'package y\n\nfunc also() { Go() }\n',
    },
    async (dir) => {
      const { graph, root } = mapOf(await modelOf(dir), { show: [true, false, true, false, false] });
      const main = graph.syms.find((s) => s.name === 'main');
      const at = CLASS_NAME.indexOf('vendor');
      assert.equal(relationsOf(graph, root, main).away[at], 1);
      assert.equal(relationsOf(graph, root, main.file).away[at], 1);
      assert.equal(relationsOf(graph, root, main).hidden[at], 0);
      const go = graph.syms.find((s) => s.name === 'Go');
      assert.equal(relationsOf(graph, root, go).hidden[at], 1);
    },
  ));

test('the signature of a Python function begins after its decorators, however long they are', () =>
  withProject(
    { 'a.py': '@mark(\n    ("a", ")"),\n    [1,\n     2],\n)\n@plain\ndef f(a,\n      b):\n    return a\n' },
    async (dir) => {
      const { graph } = mapOf(await modelOf(dir));
      assert.equal(signature(graph.syms.find((s) => s.name === 'f')), 'def f(a,\n      b):');
    },
  ));

test('a file opens where it imports a package, not where its name is part of another word', () => {
  const py = '# json for all\nosc: Optional[str]\nimport sys, os\nfrom json import loads\n';
  assert.deepEqual([importLine(py, 'os'), importLine(py, 'json'), importLine(py, 'none')], [2, 3, 0]);
  const go = '// Package a uses github.com/x/y.\npackage a\n\nimport (\n\t"github.com/x/y/v2"\n)\n';
  assert.equal(importLine(go, 'github.com/x/y'), 4);
  assert.equal(importLine("const fs = require('fs');\n", 'fs'), 0);
});

test('a folder is called by what it is, not by all the way to it', () =>
  withProject(
    {
      'cli/src/a.js': '1;\n',
      'servlet/src/com/google/inject/servlet/B.java': 'class B {}\n',
      'one/two/three/c.js': '1;\n',
      'lib/long/way/to/it/d.js': '1;\n',
      'src/main/java/com/shop/E.java': 'class E {}\n',
      'e.js': '1;\n',
    },
    async (dir) => {
      const { root } = mapOf(await modelOf(dir));
      const names = root.kids.filter((k) => k.type === 'dir').map((k) => [k.name, k.path]);
      assert.deepEqual(names.sort(), [
        ['cli', 'cli/src'],
        ['lib/…/it', 'lib/long/way/to/it'],
        ['one/two/three', 'one/two/three'],
        ['servlet', 'servlet/src/com/google/inject/servlet'],
        ['src/…/shop', 'src/main/java/com/shop'],
      ]);
      // Found by what it is called on the map, and by any part of the way to it.
      for (const [query, to] of [
        ['shop', 'src/main/java/com/shop'],
        ['inject', 'servlet/src/com/google/inject/servlet'],
        ['google inject', 'servlet/src/com/google/inject/servlet'],
      ])
        // prettier-ignore
        assert.equal(search({ files: [], syms: [] }, root, query)[0]?.node.path, to, query);
      const shop = root.kids.find((k) => k.name === 'src/…/shop');
      assert.deepEqual([shop.names[0], shop.names.at(-1)], ['src/…/shop', 'shop']);
      const g = { measureText: (s) => ({ width: [...s].length }) };
      assert.equal(fitLine(g, shop.names, 7), 'shop');
      assert.doesNotMatch(clipName(g, 'src/…/throwingproviders', 9), /….?…/);
    },
  ));

test('what everything uses does not take all the arrows, unless there are no others', () => {
  const into = (b, ...counts) => counts.map((n, i) => [`${b}${i}`, b, n]);
  const links = [...into('hub', 90, 80, 70, 60, 50), ...into('a', 40), ...into('b', 30)];
  const counts = (n) => spreadOut(links, n).map((l) => l[2]);
  assert.deepEqual(counts(5), [90, 80, 70, 40, 30]);
  assert.deepEqual(counts(6), [90, 80, 70, 60, 40, 30]);
  assert.deepEqual(counts(2), [90, 80]);
  assert.deepEqual(counts(0), []);
  assert.equal(counts(99).length, links.length);
  const inside = spreadOut(links, 5, { isSpread: false });
  assert.deepEqual(inside, links.slice(0, 5), 'inside a folder nothing says that stronger ones are left out');
  const asked = [];
  spreadOut(links, 2, { fits: (link) => asked.push(link) });
  assert.equal(asked.length, 2, 'no more links are looked at than are needed');
});

test('a component is coloured as the three languages that it is written in', () => {
  const src = [
    '<p class="a">it isn\'t for sale // really</p>',
    '<script>',
    "const a = 'b'; // c",
    '</script>',
    '{#if a}<Card />{/if}',
    '<style>',
    'p { color: red /* for */ }',
    '</style>',
  ].join('\n');
  const lines = tokenize({ src, name: 'A.svelte', lang: 'svelte', syms: [], refAt: [], refLen: [], refTo: [] });
  const of = (kind) => lines.map((l) => l.filter(([, , c]) => TOKENS[c] === kind).map(([, text]) => text));
  assert.deepEqual(of('key'), [['p', 'p'], ['script'], ['const'], ['script'], ['if', 'Card', 'if'], ['style'], [], ['style']]);
  assert.deepEqual(of('str'), [['"a"'], [], ["'b'"], [], [], [], [], []]);
  assert.deepEqual(of('com'), [[], [], ['// c'], [], [], [], ['/* for */'], []]);
  for (const [i, l] of lines.entries())
    assert.equal(
      l
        .map(([, text]) => text)
        .join('')
        .replace(/\s/g, ''),
      src.split('\n')[i].replace(/\s/g, ''),
    );
});

// ---- the tour -----------------------------------------------------------------------------------
const PROGRAM = {
  'README.md': '# shop\n\nA shop that sells what there is.\n',
  // A file to try something out, which is larger than the program and reaches nothing.
  'src/clock.c': `#ifdef TRY\nint main(void) {\n  return 0;\n}\n#endif\n${'// so many lines\n'.repeat(80)}`,
  'src/server.c': '#include "server.h"\n#include "net.h"\nint main(void) {\n  struct client c;\n  return listenTo(&c);\n}\n',
  'src/server.h': 'struct client {\n  int id;\n};\n',
  'src/net.c':
    '#include "net.h"\n#include "store.h"\nint listenTo(struct client *c) {\n  int n = 0;\n  n += keepIt(c);\n  return n;\n}\n',
  'src/net.h': '#include "server.h"\nint listenTo(struct client *c);\n',
  'src/store.c': '#include "store.h"\nint keepIt(struct client *c) {\n  return writeOut(c->id);\n}\n',
  'src/store.h': '#include "server.h"\n#include "disk.h"\nint keepIt(struct client *c);\n',
  'src/disk.c': '#include "disk.h"\nint writeOut(int id) {\n  return id;\n}\n',
  'src/disk.h': 'int writeOut(int id);\n',
  'src/log.c': '#include "store.h"\nint logIt(struct client *c) {\n  return keepIt(c) + writeOut(1);\n}\n',
  'src/bill.c': '#include "store.h"\nint billIt(struct client *c) {\n  return keepIt(c);\n}\n',
};
const programOf = (files) => withProject(files, async (dir) => mapOf(await modelOf(dir, 'shop')));

test('the tour goes from where the program starts to what it turns on, and its words say so', async () => {
  const { graph, root } = await programOf(PROGRAM);
  assert.equal(entryPoints(graph)[0].file.path, 'src/server.c', 'and not the one from which nothing is reached');
  const stops = stopsOf(graph, root);
  const at = (key) => stops.find((s) => s.key === key);
  assert.equal(at('start').node.file.path, 'src/server.c');
  assert.equal(at('way').pair.to.name, 'keepIt');
  assert.deepEqual(at('way').facts.slice(2), [3, 3], 'as many numbers as on the map, and the files that use it');
  assert.ok(stops.every((s) => s.key !== 'large' || s.node !== at('type').node.file));
  assert.equal(at('type').node.name, 'client');
  assert.equal(stops[0].key, 'whole');
  assert.equal(stops.at(-1).key, 'end');
  for (const [id, { words }] of Object.entries(LANGUAGES))
    for (const [repo, list] of [
      ['shop', stops],
      ['own', stopsOf(own.graph, own.root)],
    ])
      for (const { key, facts } of list) {
        const text = words.stops[key].text(...facts);
        assert.ok(text.length > 12 && text.length < 330, `${id} ${repo} ${key}: ${text}`);
        assert.doesNotMatch(text, /undefined|null|NaN|\[object|\s{2}/, `${id} ${repo} ${key}`);
      }
  assert.deepEqual(
    new Set(own.graph.files.length && Object.keys(LANGUAGES.en.words.stops)),
    new Set(Object.keys(LANGUAGES.zh.words.stops)),
  );
});

test('the tour of a library begins at what its tests use, and a map with nothing on it has one too', async () => {
  const { graph, root } = await programOf({
    'box/__init__.py': 'from .core import Box, close\n',
    'box/core.py': 'class Box:\n  pass\n\ndef close(b):\n  return b\n',
    'box/help.py': 'from . import Box\n\nif __name__ == "__main__":\n  Box()\n',
    'tests/test_a.py': 'from box import Box\n\ndef test_a():\n  Box()\n',
    'tests/test_b.py': 'import box\n\ndef test_b():\n  box.close(1)\n',
  });
  assert.deepEqual(
    stopsOf(graph, root)
      .slice(0, 2)
      .map((s) => s.node.path),
    ['', 'box/__init__.py'],
  );
  const none = mapOf(await withProject({ 'a.js': '' }, (d) => modelOf(d, 'none')));
  assert.deepEqual(
    stopsOf(none.graph, none.root).map((s) => s.key),
    ['whole', 'end'],
  );
});

test('a repository of several libraries: first the one that is used the most, and not the outermost wrapper', async () => {
  const files = { 'package.json': '{}' };
  const pack = (name, src) =>
    Object.assign(files, {
      [`packs/${name}/package.json`]: `{"name": "${name}", "main": "src/index.js"}`,
      [`packs/${name}/src/index.js`]: src,
    });
  pack('core', "export { Shop } from './shop.js';\n");
  files['packs/core/src/shop.js'] = "import { a } from './a.js';\nexport class Shop {\n  sell() {\n    return a();\n  }\n}\n";
  files['packs/core/src/a.js'] = 'export const a = () => 1;\n';
  pack(
    'tools',
    "import { Shop } from '../../core/src/index.js';\nimport { a } from '../../core/src/a.js';\nexport const t = () => [new Shop(), a()];\n",
  );
  for (const name of ['red', 'blue'])
    pack(name, `import { Shop } from '../../core/src/index.js';\nexport const ${name} = () => new Shop();\n`);
  for (const i of [1, 2, 3])
    files[`packs/core/test/${i}.test.js`] = `import { Shop } from '../src/shop.js';\ntest('${i}', () => new Shop().sell());\n`;
  const { graph, root } = await programOf(files);
  assert.equal(entryPoints(graph)[0].path, 'packs/core/src/index.js');
  const second = stopsOf(graph, root)[1];
  assert.deepEqual([second.key, second.node.path], ['door', 'packs/core/src/shop.js']);
});

test('what most of it stands on, when nearly all of it lies in one folder', async () => {
  const files = {
    'src/all.h': 'struct all {\n  int id;\n};\n',
    'src/module.h': 'int module(int a);\n',
    'src/module.c': '#include "module.h"\nint module(int a) {\n  return a;\n}\n',
  };
  for (let i = 0; i < 9; i++) files[`src/f${i}.c`] = `#include "all.h"\nint f${i}(struct all *a) {\n  return a->id;\n}\n`;
  for (let i = 0; i < 7; i++) files[`mod${i}/m.c`] = `int g${i}(int a) {\n  return a;\n}\n`;
  for (let i = 0; i < 3; i++) files[`mod${i}/m.c`] = `#include "../src/module.h"\nint g${i}(int a) {\n  return module(a);\n}\n`;
  const { graph } = await programOf(files);
  const { areas, byFile } = mostLeanedOn(graph);
  assert.deepEqual([areas[0][0].path, areas[0][1], byFile], ['src/all.h', 9, true]);
});

test('no arrow from afar between a file and its own header', async () => {
  const { root } = await programOf(PROGRAM);
  const links = root.areaLinks.map(([a, b]) => `${a.name} ${b.name}`);
  for (const pair of ['server.c server.h', 'net.c net.h', 'store.c store.h']) assert.ok(!links.includes(pair), pair);
  assert.ok(links.includes('net.c store.c') && links.includes('server.c net.c'), links.join(', '));
});
