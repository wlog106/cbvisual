// What Roslyn says about every name in C# files. It reads them; nothing is built and no code of theirs runs.
//   dotnet oracle.dll <folder> <projects.json> <truth.json> <folder with the assemblies of .NET>
// The format of the truth file is described in compare.js, that of the projects in csharp-projects.js.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

record Project(string Name, string[] Files, string[] Own, string[] Defines, string[] Usings, string[] Refs);

static class Oracle
{
    static string root = "";
    static readonly List<object> uses = new();

    static void Main(string[] args)
    {
        root = args[0];
        var options = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
        var projects = JsonSerializer.Deserialize<Project[]>(File.ReadAllText(args[1]), options)!.ToDictionary(p => p.Name);
        var outside = Directory.GetFiles(args[3], "*.dll").Select(f => (MetadataReference)MetadataReference.CreateFromFile(f)).ToArray();
        var made = new Dictionary<string, CSharpCompilation>();
        CSharpCompilation Compile(string name)
        {
            if (made.TryGetValue(name, out var known)) return known;
            var p = projects[name];
            var parse = new CSharpParseOptions(LanguageVersion.Preview, DocumentationMode.None, SourceCodeKind.Regular, p.Defines);
            var trees = p.Files.Select(f => CSharpSyntaxTree.ParseText(File.ReadAllText(Path.Combine(root, f)), parse, f)).ToList();
            trees.Add(CSharpSyntaxTree.ParseText(string.Concat(p.Usings.Select(u => $"global using {u};\n")), parse, "#usings"));
            var all = Reach(p, projects).Select(r => (MetadataReference)Compile(r).ToMetadataReference());
            var kind = new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true);
            return made[name] = CSharpCompilation.Create(name, trees, outside.Concat(all), kind);
        }
        var seen = new HashSet<string>();
        foreach (var p in projects.Values)
        {
            var c = Compile(p.Name);
            foreach (var tree in c.SyntaxTrees)
                if (p.Own.Contains(tree.FilePath) && seen.Add(tree.FilePath)) Read(c.GetSemanticModel(tree, true), tree);
        }
        File.WriteAllText(args[2], JsonSerializer.Serialize(new { lang = "cs", seen, uses }));
    }

    /// <summary>All projects that a project refers to, and those that they refer to.</summary>
    static IEnumerable<string> Reach(Project p, Dictionary<string, Project> projects)
    {
        var found = new HashSet<string>();
        void Visit(Project x)
        {
            foreach (var r in x.Refs) if (r != p.Name && projects.ContainsKey(r) && found.Add(r)) Visit(projects[r]);
        }
        Visit(p);
        return found;
    }

    static void Read(SemanticModel model, SyntaxTree tree)
    {
        foreach (var n in tree.GetRoot().DescendantNodes())
        {
            if (n is SimpleNameSyntax name && !name.IsVar && name.Identifier.ValueText is not ("" or "nameof" or "_"))
                Use(tree, name.Identifier, SymbolOf(model, name));
            else if (n is ConstructorInitializerSyntax call) Use(tree, call.ThisOrBaseKeyword, SymbolOf(model, call));
        }
    }

    static ISymbol? SymbolOf(SemanticModel model, SyntaxNode n)
    {
        var info = model.GetSymbolInfo(n);
        // Another assembly may well see what is internal: the repository says so in places that are not read here.
        return info.Symbol ?? (info.CandidateReason == CandidateReason.Inaccessible && info.CandidateSymbols.Length == 1 ? info.CandidateSymbols[0] : null);
    }

    static void Use(SyntaxTree tree, SyntaxToken token, ISymbol? s)
    {
        if (s is IMethodSymbol m)
        {
            s = m.ReducedFrom ?? m;
            // [Obsolete] names a type, though it calls what makes one.
            if (m.MethodKind == MethodKind.Constructor && token.Parent is SimpleNameSyntax) s = m.ContainingType;
        }
        s = s?.OriginalDefinition;
        var isKnown = s is not null and not IErrorTypeSymbol && s.Kind != SymbolKind.ErrorType;
        var d = isKnown ? Places(s!) : new();
        var isShown = d.Count > 0 && IsShown(s!);
        uses.Add(new {
            f = tree.FilePath, o = token.SpanStart, n = token.Text, c = !isKnown ? "unknown" : isShown ? "in" : "out",
            k = s?.Kind.ToString() ?? "unknown", d = d.Count > 0 ? d : null,
        });
    }

    static List<object[]> Places(ISymbol s)
    {
        var all = new List<ISymbol> { s };
        if (s is IMethodSymbol m) foreach (var part in new[] { m.PartialDefinitionPart, m.PartialImplementationPart }) if (part != null) all.Add(part);
        var found = new List<object[]>();
        foreach (var r in all.SelectMany(x => x.DeclaringSyntaxReferences))
        {
            SyntaxToken? at = r.GetSyntax() switch {
                BaseTypeDeclarationSyntax t => t.Identifier,
                DelegateDeclarationSyntax t => t.Identifier,
                MethodDeclarationSyntax t => t.Identifier,
                ConstructorDeclarationSyntax t => t.Identifier,
                PropertyDeclarationSyntax t => t.Identifier,
                VariableDeclaratorSyntax t => t.Identifier,
                EnumMemberDeclarationSyntax t => t.Identifier,
                _ => null,
            };
            if (at is { } id && r.SyntaxTree.FilePath[0] != '#') found.Add(new object[] { r.SyntaxTree.FilePath, id.SpanStart, s.Kind.ToString(), 1, null! });
        }
        return found;
    }

    /// <summary>What a map shows: types, methods, constants, and properties that do something or that others have to write.</summary>
    static bool IsShown(ISymbol s) => s switch {
        INamedTypeSymbol => true,
        IMethodSymbol m => m.MethodKind is MethodKind.Ordinary or MethodKind.ExplicitInterfaceImplementation
            || m.MethodKind == MethodKind.Constructor && m.DeclaringSyntaxReferences[0].GetSyntax() is ConstructorDeclarationSyntax,
        IFieldSymbol f => f.IsConst || f.IsStatic && f.IsReadOnly,
        IPropertySymbol p => p.DeclaringSyntaxReferences.Any(r => r.GetSyntax() is PropertyDeclarationSyntax t && (p.IsAbstract
            || p.ContainingType.TypeKind == TypeKind.Interface || t.ExpressionBody != null || t.AccessorList!.Accessors.Any(a => a.Body != null || a.ExpressionBody != null))),
        _ => false,
    };
}
