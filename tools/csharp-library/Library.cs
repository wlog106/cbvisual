// Writes down what the types of .NET have, for src/lang/csharp-library.txt: for each namespace a line with its name, one
// for each type in it and one for its extension methods. The names are facts about a public interface; no code is taken over.
//
//   node tools/csharp-library/make.js
//
//   class List<T>:IList<T> IReadOnlyList<T> IList|Count int|Find(Predicate<T>)T|Sort();(IComparer<T>)|*Empty List<T>
//
// After the name and what it builds on, members between bars. A method has brackets with what it takes, and its
// overloads stand together; one without a result gives nothing. In front of a name * is static and - protected. In front
// of a parameter & is ref or out, ~ params, and = that it may be left out.
#nullable disable
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

static class Library
{
    // Of several types with one name, the one that code is more likely to mean comes first.
    static readonly string[] Spaces = {
        "System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Threading.Tasks", "System.Threading", "System.Text",
        "System.Collections", "System.Reflection", "System.Collections.Concurrent", "System.Collections.ObjectModel", "System.Collections.Immutable",
        "System.Text.RegularExpressions", "System.Globalization", "System.Diagnostics", "System.Net", "System.Net.Http", "System.ComponentModel",
        "System.Runtime.CompilerServices", "System.Linq.Expressions", "System.Data", "System.Data.Common", "System.Xml", "System.Xml.Linq",
        "System.Text.Json", "System.Text.Json.Serialization", "System.Buffers", "System.Numerics", "System.Security.Cryptography",
        "System.Net.Sockets", "System.Net.Http.Headers", "System.Threading.Channels", "System.Timers", "System.Security.Claims", "System.Dynamic",
        "System.Collections.Specialized", "System.IO.Compression", "System.IO.Pipelines", "System.Collections.Frozen", "System.Runtime.Serialization",
        "System.ComponentModel.DataAnnotations", "System.Runtime.InteropServices", "System.Diagnostics.CodeAnalysis", "System.Security", "System.Runtime.ExceptionServices", "System.Runtime", "System.Resources", "System.Xml.Schema", "System.Xml.Serialization", "System.Net.Mail", "System.Security.Principal", "System.Threading.Tasks.Sources",
        "System.Diagnostics.Metrics", "Microsoft.Extensions.DependencyInjection", "Microsoft.Extensions.DependencyInjection.Extensions",
        "Microsoft.Extensions.Logging", "Microsoft.Extensions.Logging.Abstractions", "Microsoft.Extensions.Options", "Microsoft.Extensions.Configuration",
        "Microsoft.Extensions.Hosting", "Microsoft.Extensions.Primitives", "Microsoft.Extensions.FileProviders", "Microsoft.Extensions.Caching.Memory",
        "Microsoft.Extensions.Caching.Distributed", "Microsoft.Extensions.Diagnostics.Metrics",
    };

    static void Main(string[] args)
    {
        // The package with the reference assemblies is a zip file.
        using var package = ZipFile.OpenRead(args[0]);
        var refs = package.Entries.Where(e => e.FullName.StartsWith("ref/") && e.Name.EndsWith(".dll")).Select(Read).ToList();
        var global = CSharpCompilation.Create("library", null, refs).GlobalNamespace;
        using var to = new StreamWriter(args[1]) { NewLine = "\n" };
        foreach (var name in Spaces)
        {
            INamespaceSymbol at = global;
            foreach (var part in name.Split('.')) at = at?.GetNamespaceMembers().FirstOrDefault(n => n.Name == part);
            if (at == null) continue; // it is in a package of its own
            var open = at.GetTypeMembers().Where(t => t.DeclaredAccessibility == Accessibility.Public && !IsForFew(t));
            var types = open.OrderBy(t => t.Name, StringComparer.Ordinal).ThenBy(t => t.Arity).ToList();
            to.WriteLine($"namespace {name}");
            foreach (var t in types) to.WriteLine(Line(t));
            var methods = types.Where(t => t.IsStatic).SelectMany(t => t.GetMembers().OfType<IMethodSymbol>()).Where(m => m.IsExtensionMethod && IsShown(m, true) && m.Parameters[0].Type.Name is not ("ParallelQuery" or "Vector" or "Vector2" or "Vector3" or "Vector4"));
            var line = string.Join("|", methods.GroupBy(m => m.Name).Select(g => g.Key + string.Join(";", g.Select(Sign).Where(s => s != null).Distinct())).Where(s => s.Contains('(')));
            if (line != "") to.WriteLine($"extensions|{line}");
        }
    }

    static MetadataReference Read(ZipArchiveEntry entry)
    {
        using var from = entry.Open();
        var all = new MemoryStream();
        from.CopyTo(all);
        all.Position = 0;
        return MetadataReference.CreateFromStream(all);
    }

    /// <summary>Types that hardly any program names, and that take much room.</summary>
    static bool IsForFew(INamedTypeSymbol t)
    {
        if (t.Name is "NFloat" or "Half" or "WebClient" or "Vector" or "Matrix4x4" or "Matrix3x2" or "Plane" or "Complex" or "BufferedWebSocket" or "TotalOrderIeee754Comparer") return true;
        if (t.Name.StartsWith("XmlDictionary") || t.Name.StartsWith("ServicePoint") || t.Name.StartsWith("Dsa") || t.Name.StartsWith("ECD") || t.Name.StartsWith("Cng") || t.Name.StartsWith("DataContract")) return true;
        var space = t.ContainingNamespace.ToString();
        if (space is "System.Runtime.InteropServices" or "System.Runtime.CompilerServices" or "System.Runtime.Serialization")
            return !t.Name.EndsWith("Attribute") && !Known.Contains(t.Name);
        return false;
    }
    static readonly HashSet<string> Known = new("Unsafe RuntimeHelpers GCHandle SafeHandle MemoryMarshal CollectionsMarshal Marshal ConditionalWeakTable ITuple RuntimeInformation OSPlatform DefaultInterpolatedStringHandler FormattableStringFactory TaskAwaiter ConfiguredTaskAwaitable ConfiguredValueTaskAwaitable INotifyCompletion StrongBox Architecture ISerializable IDeserializationCallback SerializationInfo StreamingContext SerializationException IFormatter ICriticalNotifyCompletion IAsyncStateMachine".Split(' '));

    static string Line(INamedTypeSymbol t)
    {
        var kind = t.TypeKind switch { TypeKind.Struct => "struct", TypeKind.Interface => "interface", TypeKind.Enum => "enum", TypeKind.Delegate => "delegate", _ => "class" };
        var bases = new List<string>();
        if (t.BaseType is { SpecialType: SpecialType.None } b && t.TypeKind != TypeKind.Delegate) bases.Add(Text(b));
        var all = t.Interfaces;
        var above = all.Where(i => !all.Any(j => !SymbolEqualityComparer.Default.Equals(i, j) && j.AllInterfaces.Contains(i, SymbolEqualityComparer.Default)));
        if (t.TypeKind != TypeKind.Enum) bases.AddRange(above.Where(i => i.DeclaredAccessibility == Accessibility.Public).Select(Text));
        var members = new List<string> { $"{kind} {t.Name}{Generic(t.TypeParameters)}:{string.Join(" ", bases.Where(x => x != null))}" };
        if (t.TypeKind == TypeKind.Delegate) members.Add("Invoke" + Sign(t.DelegateInvokeMethod));
        else if (t.TypeKind != TypeKind.Enum && !(t.Name.EndsWith("Attribute") && t.Name != "Attribute"))
        {
            foreach (var g in t.GetMembers().Where(m => IsShown(m, false)).GroupBy(m => (m.Name, m.IsStatic, m.DeclaredAccessibility == Accessibility.Public, m is IMethodSymbol)))
            {
                var name = (g.Key.IsStatic ? "*" : "") + (g.Key.Item3 ? "" : "-") + g.Key.Name;
                if (!g.Key.Item4) members.Add(TypeOf(g.First()) is { } type ? $"{name} {type}" : name);
                else members.Add(name + string.Join(";", g.Cast<IMethodSymbol>().Select(m => Sign(m) ?? "?").Distinct()));
            }
            var made = t.InstanceConstructors.Where(c => c.DeclaredAccessibility == Accessibility.Public && c.Parameters.Any(p => p.Type.TypeKind == TypeKind.Delegate)).Select(Sign).Where(s => s != null).ToList();
            if (made.Count > 0) members.Add("new" + string.Join(";", made));
            foreach (var p in t.GetMembers().OfType<IPropertySymbol>().Where(p => p.IsIndexer && !p.IsOverride && p.DeclaredAccessibility == Accessibility.Public).Take(4))
                if (Text(p.Type) is { } of) members.Add($"[]({string.Join(",", p.Parameters.Select(Parameter))}){of}");
            if (t.SpecialType is SpecialType.None or SpecialType.System_DateTime)
                foreach (var (name, sign) in new[] { ("op_Addition", "+"), ("op_Subtraction", "-"), ("op_Multiply", "*"), ("op_Division", "/"), ("op_Modulus", "%") })
                    if (t.GetMembers(name).OfType<IMethodSymbol>().Select(Sign).Where(s => s != null).ToList() is { Count: > 0 } all2) members.Add($"op{sign}{string.Join(";", all2)}");
            foreach (var m in t.GetMembers("op_Implicit").OfType<IMethodSymbol>())
                if (Text(m.Parameters[0].Type) is { } from && Text(m.ReturnType) is { } into) members.Add($"=>({from}){into}");
        }
        return string.Join("|", members);
    }

    static bool IsShown(ISymbol m, bool isExtension)
    {
        if (m.DeclaredAccessibility is not (Accessibility.Public or Accessibility.Protected or Accessibility.ProtectedOrInternal) || m.IsOverride || !m.CanBeReferencedByName) return false;
        if (m is IMethodSymbol method) return method.MethodKind == MethodKind.Ordinary && method.IsExtensionMethod == isExtension;
        return m is IPropertySymbol or IFieldSymbol or IEventSymbol;
    }
    static string TypeOf(ISymbol m) => m switch { IPropertySymbol x => Text(x.Type), IFieldSymbol x => Text(x.Type), IEventSymbol x => Text(x.Type), _ => null };

    static string Generic(IEnumerable<ITypeParameterSymbol> all)
    {
        var names = all.Select(p => (p.Variance switch { VarianceKind.In => "-", VarianceKind.Out => "+", _ => "" }) + p.Name + (p.HasValueTypeConstraint ? "!" : "")).ToList();
        return names.Count > 0 ? $"<{string.Join(",", names)}>" : "";
    }
    /// <summary>&lt;T>(IEnumerable&lt;T>,int)T</summary>
    static string Sign(IMethodSymbol m)
    {
        var result = m.ReturnsVoid ? "" : Text(m.ReturnType) ?? "?";
        return $"{Generic(m.TypeParameters)}({string.Join(",", m.Parameters.Select(Parameter))}){result}";
    }
    static string Parameter(IParameterSymbol p) => (p.RefKind is RefKind.Ref or RefKind.Out ? "&" : IsOpen(p) ? "~" : p.IsOptional ? "=" : "") + (Text(p.Type) ?? "?");
    // An older compiler does not know `params ReadOnlySpan<T>`, but sees what marks it.
    static bool IsOpen(IParameterSymbol p) => p.IsParams || p.GetAttributes().Any(a => a.AttributeClass?.Name == "ParamCollectionAttribute");

    /// <summary>A type as code writes it, without blanks. null for what the map has no way to say.</summary>
    static string Text(ITypeSymbol t)
    {
        switch (t)
        {
            case ITypeParameterSymbol p: return p.Name;
            case IArrayTypeSymbol { Rank: 1 } a: return Text(a.ElementType) is { } of ? of + "[]" : null;
            case INamedTypeSymbol { OriginalDefinition.SpecialType: SpecialType.System_Nullable_T } n: return Text(n.TypeArguments[0]) is { } of2 ? of2 + "?" : null;
            case INamedTypeSymbol { IsTupleType: true } n:
                var parts = n.TupleElements.Select(e => Text(e.Type) is { } of3 ? of3 + (e.IsExplicitlyNamedTupleElement ? " " + e.Name : "") : null).ToList();
                return parts.Contains(null) ? null : $"({string.Join(",", parts)})";
            case INamedTypeSymbol { TypeKind: TypeKind.Error }: return null;
            // List<T>.Enumerator, Dictionary<K, V>.KeyCollection: what matters about them is what one gets out of them.
            case INamedTypeSymbol { ContainingType: not null } n:
                return n.AllInterfaces.Where(i => i.Name is "ICollection" or "IEnumerator" or "IEnumerable" && i.Arity == 1).OrderBy(i => i.Name).Select(Text).FirstOrDefault()
                    ?? (n.IsGenericType || n.ContainingType.IsGenericType ? null : n.Name);
            case INamedTypeSymbol n:
                var args = n.TypeArguments.Select(Text).ToList();
                if (args.Contains(null)) return null;
                var isPlain = n.SpecialType is SpecialType.System_Object or SpecialType.System_Void or SpecialType.System_Boolean or SpecialType.System_Char or >= SpecialType.System_SByte and <= SpecialType.System_String;
                return (isPlain ? n.WithNullableAnnotation(NullableAnnotation.None).ToDisplayString() : n.Name) + (args.Count > 0 ? $"<{string.Join(",", args)}>" : "");
            default: return null;
        }
    }
}
