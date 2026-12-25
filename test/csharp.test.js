// What each arrow in C# should point at. Every case here once went wrong. As in resolution.test.js: a use is
// 'file:line name', lines count from 1, and null means that there must be no arrow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse, arrowsOf } from '../src/analyse.js';
import { summarise } from '../src/docs.js';
import { markEntries } from '../src/entries.js';
import { choose, symbolsFor } from '../src/lang/csharp-if.js';
import { codeOf, lex } from '../src/lang/csharp-lex.js';
import { mend } from '../src/lang/csharp-mend.js';
import { fitsPath } from '../src/patterns.js';
import { CLASS, classify } from '../src/scan.js';
import { docOf, signature } from '../viewer/excerpt.js';
import { tokenize } from '../viewer/highlight.js';
import { check, checked, mapOf, modelOf, random, rounds, text, withProject } from './helpers.js';
import { compared, programs } from '../tools/accuracy/cases.js';

const project = (inside = '') =>
  `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup>${inside}</ItemGroup></Project>\n`;

test('C#: what follows the : in a hole is text, whatever it looks like', () => {
  const holes = [
    String.raw`$"{ts:h\"h \"m}"`,
    '$"{d:dd//MM}"',
    '$"{x:0 /* units}"',
    '$@"{ts:h""h}"',
    '$"{(a ? b : c):0.0}"',
    '$"{global::A.B}"',
  ];
  for (const hole of holes) {
    const src = `class P { string s = ${hole}; // }\n#if NOPE\n  int no;\n#else\n  int yes;\n#endif\n}`;
    const code = codeOf(src);
    assert.equal(code.length, src.length, hole);
    assert.ok(code.includes('; ') && !code.includes('//') && !code.includes('units'), code);
    const seen = [];
    lex(src, 0, { directive: (at) => void seen.push(src.slice(at, at + 4)) });
    assert.deepEqual(seen, ['#if ', '#els', '#end'], hole);
  }
});

test('C#: what stands above a method is not in its signature', () =>
  withProject(
    { 'A.cs': 'class A {\n  [Obsolete]\n  [Case(1,\n    2)]\n  public int Go(\n    int a)\n  {\n    return a;\n  }\n}\n' },
    async (dir) => {
      const { graph } = mapOf(await modelOf(dir));
      const s = graph.syms.find((x) => x.name === 'Go');
      assert.equal(signature(s), 'public int Go(\n  int a)');
    },
  ));

test('C#: a file made to take long does not', () => {
  const start = performance.now();
  for (const bad of ['$', '@', 'extension(', '{*(a*)b', '$"{', '$"{a:', "'"]) mend(bad.repeat(200_000 / bad.length));
  assert.ok(performance.now() - start < 8000, `${performance.now() - start} ms`);
});

test('c#: names go by namespace and not by file', () =>
  check(
    {
      'Data/Store.cs': text`
namespace Shop.Data;
public class Store {
  public static Store Open() => new();
  public void Save(int id) { }
}
`,
      'Other/Store.cs': 'namespace Other { public class Store { public void Save(int id) { } } }\n',
      'App.cs': text`
using Shop.Data;
namespace Shop {
  class App {
    private readonly Store _store = Store.Open();
    void Run() {
      _store.Save(1);
      this.Again();
      var other = new global::Other.Store();
      other.Save(2);
    }
    void Again() => Run();
  }
}
`,
    },
    {
      'App.cs:4 Store': 'Data/Store.cs:2',
      'App.cs:4 Open': 'Data/Store.cs:3',
      'App.cs:6 Save': 'Data/Store.cs:4',
      'App.cs:7 Again': 'App.cs:11',
      'App.cs:9 Save': 'Other/Store.cs:1',
      'App.cs:11 Run': 'App.cs:5',
    },
  ));

test('c#: a partial class is one, and `using` inside a namespace starts from there', () =>
  check(
    {
      'A.One.cs': 'namespace Shop;\npublic partial class A { void One() => Two(); }\n',
      'A.Two.cs': 'namespace Shop;\npublic partial class A { void Two() { } }\n',
      'Rules/Rule.cs': 'namespace Shop.Rules { public class Rule { public static void Go() { } } }\n',
      'B.cs': 'namespace Shop {\n  using Rules;\n  class B { void X() => Rule.Go(); }\n}\n',
      'C.cs':
        'using R = Shop.Rules.Rule;\nusing static Shop.Rules.Rule;\nclass C {\n  void X() => R.Go();\n  void Y() => Go();\n}\n',
    },
    {
      'A.One.cs:2 Two': 'A.Two.cs:2',
      'B.cs:3 Go': 'Rules/Rule.cs:1',
      'C.cs:4 Go': 'Rules/Rule.cs:1',
      'C.cs:5 Go': 'Rules/Rule.cs:1',
    },
  ));

test('c#: overloads go by the types of the arguments', () =>
  check(
    {
      'A.cs': text`
class Animal { }
class Dog : Animal { }
class Cat : Animal { }
class A {
  void F(int n) { }
  void F(long n) { }
  void F(string s) { }
  void F(object o) { }
  void F(Animal a) { }
  void F(Dog d) { }
  void F(int a, int b = 1) { }
  void F(params string[] all) { }
  void F<T>(System.Collections.Generic.List<T> all) { }
  void Go(byte b, int? maybe) {
    F(1);
    F(1L);
    F("s");
    F(new Dog());
    F(new Cat());
    F(1, 2);
    F("a", "b");
    F(b);
    F(new System.Collections.Generic.List<int>());
    F(1.5);
    F(1 + 2L);
    F(b: 2, a: 1);
    F(maybe);
  }
}
`,
    },
    {
      'A.cs:15 F': 'A.cs:5',
      'A.cs:16 F': 'A.cs:6',
      'A.cs:17 F': 'A.cs:7',
      'A.cs:18 F': 'A.cs:10',
      'A.cs:19 F': 'A.cs:9',
      'A.cs:20 F': 'A.cs:11',
      'A.cs:21 F': 'A.cs:12',
      'A.cs:22 F': 'A.cs:5',
      'A.cs:23 F': 'A.cs:13',
      'A.cs:24 F': 'A.cs:8',
      'A.cs:25 F': 'A.cs:6',
      'A.cs:26 F': 'A.cs:11',
      'A.cs:27 F': 'A.cs:8',
    },
  ));

test('c#: what is nearer goes first, and an override counts where it was first declared', () =>
  check(
    {
      'A.cs': text`
abstract class Base {
  public abstract string Say(long n);
  public virtual void Run(int n) { }
}
class Mine : Base {
  public override string Say(long n) => Say(n, true);
  private string Say(long n, bool isLoud, bool isLong = true) => "";
  public override void Run(int n) { }
  public void Run(object o) { }
  void Go(long n) {
    Say(n / 1000);
    Say(n / 1000, false);
    Run(1);
    base.Run(1);
  }
}
`,
    },
    {
      'A.cs:6 Say': 'A.cs:7',
      'A.cs:11 Say': 'A.cs:6',
      'A.cs:12 Say': 'A.cs:7',
      'A.cs:13 Run': 'A.cs:9', // as strange as it is
      'A.cs:14 Run': 'A.cs:3',
    },
  ));

test('c#: Task and Task<T> are two types', () =>
  check(
    {
      'Tasks.cs': text`
using System;
using System.Threading.Tasks;
static class Tasks {
  public static void Forget(this Task task) { }
  public static T Hold<T>(this Task<T> task) => default;
  public static void Hold(this Task task) { }
  static Task<int> Count() => Task.FromResult(1);
  static Task Run(Func<Task> work) => work();
  static Task<T> Run<T>(Func<Task<T>> work) => work();
  static async Task Go() {
    Count().Forget();
    Count().Hold();
    Count().Wait();
    Task.Delay(1).Hold();
    await Run(() => Count());
  }
}
`,
    },
    {
      'Tasks.cs:11 Forget': 'Tasks.cs:4',
      'Tasks.cs:12 Hold': 'Tasks.cs:5',
      'Tasks.cs:14 Hold': 'Tasks.cs:6',
      'Tasks.cs:15 Run': 'Tasks.cs:9', // Func<Task<int>> says more of the lambda than Func<Task>
    },
  ));

test('c#: extensions, generics and chains', () =>
  check(
    {
      'Lib.cs': text`
using System;
using System.Collections.Generic;
namespace Lib {
  public interface IRule<T, P> { }
  public class Order { public Customer Owner { get; set; } public int? Count { get; set; } }
  public class Customer { public void Greet() { } public string Name; }
  public static class Rules {
    public static IRule<T, P> Above<T, P>(this IRule<T, P> r, P n) where P : IComparable<P> => r;
    public static IRule<T, P?> Above<T, P>(this IRule<T, P?> r, P n) where P : struct, IComparable<P> => r;
    public static void Each<T>(this IEnumerable<T> all, Action<T> act) { }
  }
  public class Checks<T> { public IRule<T, P> For<P>(Func<T, P> get) => null; }
}
`,
      'Main.cs': text`
using System.Collections.Generic;
using System.Linq;
using Lib;
class Main {
  void Go(List<Order> orders, Dictionary<string, Order> named, Checks<Order> checks) {
    orders.First().Owner.Greet();
    orders.Where(o => o.Owner != null).Select(o => o.Owner).Each(c => c.Greet());
    foreach (var (key, order) in named) order.Owner.Greet();
    if (named.TryGetValue("a", out var found)) found.Owner.Greet();
    checks.For(o => o.Count).Above(1);
    checks.For(o => o.Owner.Name).Above("a");
    object some = orders;
    if (some is Order { Owner: var c }) c.Greet();
  }
}
`,
    },
    {
      'Main.cs:6 Greet': 'Lib.cs:6',
      'Main.cs:7 Each': 'Lib.cs:10',
      'Main.cs:7 Greet': 'Lib.cs:6',
      'Main.cs:8 Greet': 'Lib.cs:6',
      'Main.cs:9 Greet': 'Lib.cs:6',
      'Main.cs:10 Above': 'Lib.cs:9',
      'Main.cs:11 Above': 'Lib.cs:8',
      'Main.cs:13 Greet': 'Lib.cs:6',
    },
  ));

test('c#: a property may have the name of its type', () =>
  check(
    {
      'A.cs': text`
class Color {
  public static Color Red;
  public void Mix() { }
}
class Pen {
  public Color Color { get; set; }
  void Go() {
    Color.Mix();
    Color = Color.Red;
  }
}
`,
    },
    { 'A.cs:8 Color': 'A.cs:6', 'A.cs:8 Mix': 'A.cs:3', 'A.cs:9 Color': ['A.cs:6', 'A.cs:1'] },
  ));

test('c#: calls that the grammar takes for two comparisons', () =>
  check(
    {
      'A.cs': text`
class Shop { }
static class Reader {
  public static T Read<T>(string from) => default;
  static object Go() => (object)Reader.Read<Shop>("x") ?? Reader.Read<int>("y");
}
`,
    },
    { 'A.cs:4 Read': 'A.cs:3', 'A.cs:4 Shop': 'A.cs:1' },
  ));

test('c#: what the library has belongs to nobody', () =>
  check(
    {
      'A.cs': text`
using System.Collections.Generic;
class Box { public void Add(int n) { } public int Length; public void Print() { } }
class A {
  void Go(List<int> all, dynamic d, string s) {
    all.Add(1);
    System.Console.WriteLine(s.Length);
    d.Print();
    string.Join(",", all);
  }
}
`,
    },
    { 'A.cs:5 Add': null, 'A.cs:6 Length': null, 'A.cs:7 Print': null, 'A.cs:8 Join': null },
  ));

test('c#: a project sees only itself and what it refers to', () =>
  check(
    {
      'core/Core.csproj': project('<Using Include="Core.Text" />'),
      'core/Util.cs': 'namespace Core.Text { public static class Util { public static void Go() { } } }\n',
      'core/Use.cs': 'class Use { void X() => Util.Go(); }\n',
      'app/App.csproj': project('<ProjectReference Include="..\\core\\Core.csproj" />'),
      'app/App.cs': 'using Core.Text;\nclass App { void X() => Util.Go(); }\n',
      'alone/Alone.csproj': project(),
      'alone/Alone.cs': 'using Core.Text;\nclass Alone { void X() => Util.Go(); }\n',
    },
    { 'core/Use.cs:1 Go': 'core/Util.cs:1', 'app/App.cs:2 Go': 'core/Util.cs:1', 'alone/Alone.cs:2 Go': null },
  ));

test('c#: attributes, constructors, initializers, operators', () =>
  check(
    {
      'A.cs': text`
using System;
class HintAttribute : Attribute { public HintAttribute(string s) { } public int Level { get; set; } }
class Point {
  public Point() : this(1) { }
  public Point(int x) { }
  public int X { get; init; }
  public static Point operator +(Point a, Point b) => a;
  public static implicit operator Point(string s) => new(2);
  public void Draw() { }
}
class Dot : Point {
  public Dot() : base(3) { }
  [Hint("a", Level = 2)]
  void Go(Point p) {
    (p + p).Draw();
    var q = new Point { X = 1 };
    Take("text");
  }
  void Take(Point p) { }
  void Take(int n) { }
}
`,
    },
    {
      'A.cs:4 this': 'A.cs:5',
      'A.cs:12 base': 'A.cs:5',
      'A.cs:13 Hint': 'A.cs:2',
      'A.cs:15 Draw': 'A.cs:9',
      'A.cs:17 Take': 'A.cs:19',
    },
  ));

test('c#: a class is where its references go, though the grammar loses count of the brackets', () =>
  check(
    {
      'A.cs': text`
namespace Shop {
  class Lost { void Go() { foreach (ref Order o in all) { } } } }
  class Till { Order _order; void Go() { _order.Pay(); var t = System.Tuple.Create(1); } }
}
`,
      'Order.cs': 'namespace Shop { class Order { public void Pay() { } } }\n',
    },
    { 'A.cs:3 Pay': 'Order.cs:1' },
  ));

test('c#: a name with type arguments is never a property', () =>
  check(
    {
      'A.cs': text`
class Rules<T> { public static Rules<T> None; public static void Go() { } }
class Policy<T> { Rules<T> Rules { get; } void X() { Rules<T>.Go(); } }
`,
    },
    { 'A.cs:2 Rules': 'A.cs:1', 'A.cs:2 Go': 'A.cs:1' },
  ));

test('c#: who is above whom', async () => {
  const { syms, kin } = await check(
    {
      'A.cs':
        'interface I { }\nabstract class A : I { }\nclass B<T> : A { }\nclass C : B<int>, System.IDisposable { }\nstruct S : I { }\n',
    },
    {},
  );
  assert.deepEqual(kin.map(([a, b]) => `${syms[a].name} > ${syms[b].name}`).sort(), ['A > I', 'B > A', 'C > B', 'S > I']);
});

test('c#: which branch of #if counts', () => {
  const defined = (src, at = 'src/App') =>
    symbolsFor([{ path: `${at}/App.csproj`, dir: at, src }])({ dir: `${at}/deep`, path: `${at}/deep/A.cs` });
  const of = (target) =>
    defined(`<Project><PropertyGroup><TargetFrameworks>${target}</TargetFrameworks></PropertyGroup></Project>`);
  assert.ok(of('net462;netstandard2.0;net8.0').has('NET8_0'), 'the newest');
  assert.ok(of('net462;netstandard2.0;net8.0').has('NET6_0_OR_GREATER'));
  assert.ok(!of('net462;netstandard2.0;net8.0').has('NETSTANDARD'));
  assert.ok(of('net462;netstandard2.0').has('NETSTANDARD2_0'));
  const src = '#if NET462 || (NETSTANDARD && !X)\nold();\n#elif NET8_0_OR_GREATER\nnew_();\n#else\nnone();\n#endif\nend();\n';
  const left = choose(src, of('net8.0'));
  assert.equal(left.length, src.length, 'nothing moves');
  assert.deepEqual(left.split(/\s+/).filter(Boolean), ['new_();', 'end();']);
});

test('c#: what is said in texts and comments is not code', () => {
  const on = (src) => choose(src, new Set(['A']));
  const kept = [
    'var a = @"\n#if B\n"; b();\n#if A\n#endif\n',
    'var a = $"{(b ? "x" : @"\n#if B\n")}"; c();\n#if A\n#endif\n',
    'var a = """\n#if B\n"""; b();\n#if A\n#endif\n',
    "var a = '\"'; b(); /*\n#if B\n#endif*/ c();\n#if A\n#endif\n",
  ];
  for (const src of kept) assert.equal(on(src), src.replace('#if A', '     ').replace(/#endif\n$/, '      \n'));
  assert.equal(on('#if B\nit\'s "off\n#endif\na();\n').trim(), 'a();', 'and what does not count is not even text');
  // What is there to help the grammar leaves texts as they are, and everything in its place.
  const same = [
    '[Case("sum(1, 2) = 3")] void M() { }',
    'if (b) // was new List<int>(count)\n{ }',
    '// use $@"{ and *(int*)p = 1\nvar a = \'"\'; var b = "async = (ref x) => x";',
    'Go(/*(void*)*/p);',
  ];
  for (const src of same) assert.equal(mend(src), src);
  const marks = 'var s = $"{a}"; var t = "}}}"; var u = $"{{{c}}}";';
  assert.equal(mend(marks), 'var s = $"{a}"; var t = "}}}"; var u = $"(({c}))";');
});

test('c#: long lines and odd patterns take no time to speak of', async () => {
  const of = (src) => [{ path: 'a.cs', dir: '', lang: 'csharp', cls: CLASS.code, src }];
  const deep = (n) => `${'F(['.repeat(n)}1${'])'.repeat(n)}`;
  const three = 'void F(int[] a) { } void F(string[] a) { } void F(A[] a) { }';
  const all = {
    marks: () => mend(`// ${'$@"{ '.repeat(20000)}\n`),
    quotes: () => choose(`#if A\n#endif\n${'"" '.repeat(20000)}`, new Set()),
    numbers: () => arrowsOf(of(`class A { int[] a = new[] { ${'1, '.repeat(20000)} }; }`), []),
    lists: () => arrowsOf(of(`class A { ${three} void M() { ${deep(12)}; } }`), []),
    glob: () => fitsPath(`${'**/'.repeat(30)}${'*a'.repeat(30)}.cs`)(`${'aaaa/'.repeat(30)}${'a'.repeat(80)}.txt`),
  };
  for (const [name, run] of Object.entries(all)) {
    const started = process.cpuUsage();
    await run();
    const { user } = process.cpuUsage(started);
    assert.ok(user < 4e6, `${name} takes ${user / 1e6} s`);
  }
});

test('c#: classes of files, summaries, entry points', async () => {
  const kind = (p, src = 'class A { }\n') => Object.keys(CLASS).find((k) => CLASS[k] === classify(p, src, true));
  assert.equal(kind('src/Shop/Order.cs'), 'code');
  assert.equal(kind('test/Shop.Tests/OrderTests.cs'), 'test');
  assert.equal(kind('Shop.UnitTests/Order.cs'), 'test');
  assert.equal(kind('src/Contest.cs'), 'code');
  assert.equal(kind('src/Form.Designer.cs'), 'generated');
  assert.equal(kind('src/A.cs', '// <auto-generated/>\nclass A { }\n'), 'generated');

  const about = (src) => summarise({ path: 'A.cs', src, lang: 'csharp' });
  assert.equal(
    about(
      'using System;\nnamespace X;\n\n/// <summary>\n/// Keeps orders, see <see cref="T:Shop.Order{T}"/>.\n/// </summary>\n[Serializable]\npublic sealed class A { }\n',
    ),
    'Keeps orders, see Order.',
  );
  assert.equal(about('class A {\n  /// <summary>Adds two numbers.</summary>\n  int Add() => 1;\n}\n'), '');

  // The type that the file is named after, and not what stands inside it.
  const nested =
    '[Immutable] // it is\npublic sealed class A {\n  /// <summary>Only there for the order of things.</summary>\n  static class B { }\n}\n';
  assert.equal(about(nested), '');
  assert.equal(about(`/// <summary>Reads the <c>zones</c>.<list><item>a</item></list></summary>\n${nested}`), 'Reads the zones.');

  const long = '/// <summary>Reads zones.</summary>\n[Map(\n  typeof(B),\n  new[] { 1 }\n)]\npublic class A { }\nclass B { }\n';
  assert.equal(about(long), 'Reads zones.');

  const files = {
    'A.cs': 'class A {\n  static async Task<int> Main(string[] args) => 0;\n}\n',
    'B.cs': 'using System;\nConsole.WriteLine("a program without a class");\n',
    'C.cs': 'class C {\n  void Main() { }\n}\n',
    'D.cs': 'class D { [STAThread] static void Main() { } }\n',
    'E.cs': 'class E {\n  static async System.Threading.Tasks.Task Main(params string[] args) { }\n}\n',
    'F.cs': 'class F {\n  static void Main(int depth, object x) { }\n  /*\n  static void Main() { }\n  */\n}\n',
  };
  await withProject(files, async (dir) => {
    const { table } = await analyse(dir);
    markEntries(table.files);
    assert.deepEqual(
      table.files.filter((f) => f.entry).map((f) => f.path),
      ['A.cs', 'B.cs', 'D.cs', 'E.cs'],
    );
  });
});

test('c#: the panel shows what a comment says and not its tags', async () => {
  const src = text`
#region orders
/// <summary>
/// Keeps an <see cref="T:Shop.Order{T}"/>, never <c>null</c>.
/// <para>List&lt;T&gt; is <see langword="sealed"/>.</para>
/// </summary>
/// <param name="x">Nobody needs this here.</param>
/// <remarks>Nor this.</remarks>
[Serializable]
class A {
  /// <inheritdoc/>
  void Go() { }
  // As it was.
  void Old() { }
}
#endregion
class B { }
`;
  const { syms } = await check({ 'A.cs': src }, {});
  const [a, go, old, b] = syms.map((s) => docOf(s));
  assert.equal(a, 'Keeps an Order, never null.\nList<T> is sealed.');
  assert.deepEqual([go, old, b], ['', 'As it was.', '']);
});

test('c#: strings of all kinds are coloured as strings', () => {
  const src =
    'var a = @"C:\\"; var b = $"x {n}"; var c = """\n  he said "no" // not a comment\n  """; var d = \'\\\'\'; // yes\n#region x\nint e;\n';
  const colours = tokenize({ src, lang: 'csharp', syms: [], refAt: [], refLen: [], refTo: [] });
  const colourOf = (line, word) => colours[line].find(([, t]) => t.includes(word))?.[2];
  assert.equal(colourOf(1, 'not a comment'), colourOf(0, 'C:'));
  assert.notEqual(colourOf(2, 'yes'), colourOf(0, 'C:'));
  assert.equal(colourOf(2, 'var'), colourOf(0, 'var'));
  assert.equal(colourOf(4, 'int'), colourOf(0, 'var'));
});

test('c#: project files are read as what they are', () =>
  check(
    {
      // Refers to a neighbour from the file for all: once it was looked for again below every folder it led to.
      'Directory.Build.props':
        '<Project><ItemGroup><ProjectReference Include="$(MSBuildThisFileDirectory)tools\\Tools.csproj" />' +
        '<ProjectReference Include="lost\\Lost.csproj" /></ItemGroup></Project>\n',
      'tools/Tools.csproj': project('<!-- <ProjectReference Include="../b/B.csproj" /> -->'),
      'tools/Tool.cs': 'namespace Tools; public class Tool { public static void Run() { } }\n',
      'a/A.csproj': project(
        '<ProjectReference Condition="true" Include="../b/B.csproj" /><Using Static="true" Include="Tools.Tool" />',
      ),
      'a/A.cs': 'class A { void Go(BB.B b) { Run(); b.Do(); } }\n',
      'b/B.csproj': project('<!-- <Using Include="Tools" /> -->'),
      'b/B.cs': 'namespace BB; public class B { public void Do() => Tool.Run(); }\n',
    },
    { 'a/A.cs:1 Run': 'tools/Tool.cs:1', 'a/A.cs:1 Do': 'b/B.cs:1', 'b/B.cs:1 Run': null },
  ));

test('c#: a project can ask for Linq without saying so in any file', () => {
  const files = (implicit) => ({
    'A.csproj': `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><ImplicitUsings>${implicit}</ImplicitUsings></PropertyGroup></Project>\n`,
    'X.cs': 'namespace Lib; static class X { public static bool Any(this System.Collections.IEnumerable all) => true; }\n',
    'B.cs': 'using Lib;\nclass B { bool Go(List<int> l) => l.Any(); }\n',
  });
  return Promise.all([check(files('enable'), { 'B.cs:2 Any': null }), check(files('disable'), { 'B.cs:2 Any': 'X.cs:1' })]);
});

test('c#: a constructor above is given functions as any other', () =>
  check(
    {
      'A.cs': text`
class T { public void Hit() { } public void Miss() { } }
class B { protected B(System.Action<T> a) { } }
class C : B { C() : base(t => t.Hit()) { } }
class D() : B(t => t.Miss()) { }
`,
    },
    { 'A.cs:3 Hit': 'A.cs:1', 'A.cs:4 Miss': 'A.cs:1' },
  ));

test('c#: a record is taken apart as it is declared, whatever other constructors it has', () =>
  check(
    {
      'A.cs': 'partial record R { public R(Foo a, Foo b) : this(new Bar(), new Bar()) { } }\n',
      'B.cs': 'partial record R(Bar a, Bar b);\nclass Foo { public void F() { } }\nclass Bar {\n  public void F() { } }\n',
      'C.cs': 'class C { void Go(R r) { var (x, y) = r; x.F(); } }\n',
    },
    { 'C.cs:1 F': 'B.cs:4' },
  ));

test('c#: variables may have the names that every object has', () =>
  check(
    { 'A.cs': 'class A {\n  void K() { }\n  void Z(valueOf a, toString b, constructor c) { var d = a + b + c; K(); }\n}\n' },
    { 'A.cs:3 K': 'A.cs:2' },
  ));

test('c#: nothing that is written makes it run for ever, or stops it', async () => {
  const many = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join('\n');
  const deep = (x) => `${'IEnumerable<'.repeat(60)}${x}${'>'.repeat(60)}`;
  const files = {
    'chain.cs': `class K0 { }\n${many(8000, (i) => `class K${i + 1} : K${i} { }`)}\n`,
    'deep.cs': `class A { }\nclass B { }\nclass Q { void F(${deep('B')} b) { } void F(string s) { } void G(${deep('A')} a) { F(a); } }\n`,
    'wide.cs': `interface IO {\n${many(3000, (i) => `void F(T${i} a);`)}\n}\nclass O : IO {\n${many(3000, (i) => `public void F(T${i} a, int b) { }`)}\n}\n`,
  };
  for (let i = 0; i < 400; i++) {
    const refs = many(
      20,
      (j) => `<ProjectReference Include="..\\p${(i + j) % 400}\\p.csproj" /><PackageReference Include="P${j}" />`,
    );
    files[`p${i}/p.csproj`] = project(refs);
    files[`p${i}/a.cs`] = `public class P${i} { public void Go(P${(i + 7) % 400} other) => other.Go(null); }\n`;
  }
  await withProject(files, async (dir) => {
    const started = process.cpuUsage(); // and not the clock, for other tests run at the same moment
    const { table } = await analyse(dir);
    const { user } = process.cpuUsage(started);
    assert.ok(user < 15e6, `${user / 1e6} s`);
    const refs = table.files.filter((f) => f.path.startsWith('p') && f.refs.length).length;
    assert.equal(refs, 400);
  });
});

test('c#: half a file is no reason to stop', async () => {
  const rnd = random(5);
  const sources = checked.filter((f) => f.lang === 'csharp');
  assert.ok(sources.length > 10);
  for (const [file, src] of programs('csharp'))
    if (file.endsWith('.cs')) sources.push({ path: file, dir: file.slice(0, file.lastIndexOf('/')), lang: 'csharp', cls: CLASS.code, src }); // prettier-ignore
  // Names that belong to a method and to a field at once.
  const twice =
    'partial class A { partial void Go(); int Go; object GetEnumerator; void M() { foreach (var a in this) a.Go(); } }';
  const open =
    'class A { void M() { Read<(int a, )>(1); new Bag<(int a, , A b)>(1); x is > 1 ? : 2; } extension() { } extension(A';
  for (const src of [twice, open]) await arrowsOf([{ path: 'a.cs', dir: '', lang: 'csharp', cls: CLASS.code, src }], []);
  const at = (src) => Math.floor(rnd() * src.length);
  const damaged = (src) => {
    const cut = at(src);
    const how = rnd();
    if (how < 0.2) return src.slice(0, cut);
    if (how < 0.6) return src.slice(0, cut) + src.slice(cut + 1 + Math.floor(rnd() * 20));
    return `${src.slice(0, cut)}${'(){};<>[],.?:=>"$'[Math.floor(rnd() * 17)]}${src.slice(cut)}`;
  };
  for (let i = 0; i < rounds(40); i++) await arrowsOf(sources.map((f) => ({ ...f, src: rnd() < 0.5 ? damaged(f.src) : damaged(damaged(f.src)) })), []); // prettier-ignore
});

test('c#: arrows go where the compiler says', async () => {
  const { is, wouldBe } = await compared('csharp');
  const lines = (a, b) => a.split('\n').filter((l) => !b.includes(`${l}\n`)); // prettier-ignore
  const [now, before] = [lines(wouldBe, is), lines(is, wouldBe)];
  const hint = 'If this is better than before: node tools/accuracy/cases.js csharp --marks';
  assert.equal(now.join('\n'), before.join('\n'), `The arrows of test/csharp/cases.txt have changed. ${hint}`);
});
