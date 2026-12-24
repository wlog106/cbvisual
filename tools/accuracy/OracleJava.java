// What javac says about every name in Java files. It reads them; no processor runs and no class is written.
//   java --add-exports jdk.compiler/com.sun.tools.javac.{tree,code}=ALL-UNNAMED OracleJava.java <folder> <truth.json>
// The format of the truth file is described in compare.js.
import com.sun.source.tree.*;
import com.sun.source.util.*;
import com.sun.tools.javac.code.Symbol;
import com.sun.tools.javac.tree.JCTree;
import java.io.PrintWriter;
import java.nio.file.*;
import java.util.*;
import java.util.regex.Pattern;
import javax.lang.model.element.*;
import javax.tools.ToolProvider;

public class OracleJava {
  /** What a map shows: types, methods, constants. Not fields, parameters and variables. */
  static final Set<String> SHOWN =
      Set.of("CLASS", "INTERFACE", "ENUM", "RECORD", "ANNOTATION_TYPE", "METHOD", "CONSTRUCTOR", "ENUM_CONSTANT");

  record Place(String file, int offset) {}

  static final Map<Element, Place> places = new HashMap<>();
  static final StringJoiner uses = new StringJoiner(",\n");

  static String quoted(String s) {
    return '"' + s.replace("\\", "\\\\").replace("\"", "\\\"") + '"';
  }

  static boolean isConstant(Element e) {
    return e.getKind() == ElementKind.FIELD && e.getModifiers().containsAll(Set.of(Modifier.STATIC, Modifier.FINAL));
  }

  public static void main(String[] args) throws Exception {
    Path root = Path.of(args[0]).toRealPath();
    List<Path> files;
    try (var all = Files.walk(root)) {
      files = all.filter(p -> p.toString().endsWith(".java") && !p.endsWith("module-info.java")).sorted().toList();
    }
    var compiler = ToolProvider.getSystemJavaCompiler();
    var manager = compiler.getStandardFileManager(d -> {}, null, null);
    // Go on after errors: the libraries that a package needs are not here.
    var options =
        List.of("-proc:none", "-implicit:none", "-nowarn", "-XDshould-stop.ifError=FLOW", "-XDshould-stop.at=ATTR");
    var task = (JavacTask) compiler.getTask(null, manager, d -> {}, options, null, manager.getJavaFileObjectsFromPaths(files));
    var units = new ArrayList<CompilationUnitTree>();
    for (var u : task.parse()) units.add(u);
    task.analyze();
    var trees = Trees.instance(task);
    for (var u : units) new Definitions(trees, name(root, u), text(u)).scan(u, null);
    for (var u : units) new Uses(trees, u, name(root, u), text(u)).scan(u, null);
    var seen = new StringJoiner(",");
    for (var u : units) seen.add(quoted(name(root, u)));
    try (var out = new PrintWriter(args[1], "UTF-8")) {
      out.println("{\"lang\":\"java\",\"seen\":[" + seen + "],\"uses\":[" + uses + "]}");
    }
  }

  static String name(Path root, CompilationUnitTree u) {
    return root.relativize(Path.of(u.getSourceFile().toUri())).toString();
  }

  static String text(CompilationUnitTree u) throws java.io.IOException {
    return u.getSourceFile().getCharContent(true).toString();
  }

  static class Definitions extends TreePathScanner<Void, Void> {
    final Trees trees;
    final String file, text;

    Definitions(Trees trees, String file, String text) {
      this.trees = trees;
      this.file = file;
      this.text = text;
    }

    void at(int offset) {
      Element e = trees.getElement(getCurrentPath());
      if (e != null) places.putIfAbsent(e, new Place(file, offset));
    }

    @Override
    public Void visitClass(ClassTree t, Void v) {
      int pos = ((JCTree) t).pos; // of the modifiers or of the word `class`
      var m = Pattern.compile("\\b(?:class|interface|enum|record)\\s+(" + Pattern.quote(t.getSimpleName().toString()) + ")\\b").matcher(text);
      if (!t.getSimpleName().isEmpty() && m.find(pos)) at(m.start(1));
      return super.visitClass(t, v);
    }

    @Override
    public Void visitMethod(MethodTree t, Void v) {
      at(((JCTree) t).pos);
      return super.visitMethod(t, v);
    }

    @Override
    public Void visitVariable(VariableTree t, Void v) {
      at(((JCTree) t).pos);
      return super.visitVariable(t, v);
    }
  }

  static class Uses extends TreePathScanner<Void, Void> {
    final Trees trees;
    final CompilationUnitTree unit;
    final String file, text;

    Uses(Trees trees, CompilationUnitTree unit, String file, String text) {
      this.trees = trees;
      this.unit = unit;
      this.file = file;
      this.text = text;
    }

    void use(String name, long offset) {
      if (offset < 0 || !text.startsWith(name, (int) offset)) return;
      Element e = trees.getElement(getCurrentPath());
      boolean isError = e instanceof Symbol s && !(s instanceof Symbol.VarSymbol) && s.type != null && s.type.isErroneous();
      Place place = e == null ? null : places.get(e);
      String kind = e == null || isError ? "unknown" : e.getKind().toString();
      boolean isShown = place != null && (SHOWN.contains(kind) || isConstant(e));
      String c = kind.equals("unknown") ? "unknown" : isShown ? "in" : "out";
      String d = place == null ? "" : ",\"d\":[[" + quoted(place.file()) + "," + place.offset() + ",\"" + kind + "\",1,null]]";
      uses.add(
          "{\"f\":" + quoted(file) + ",\"o\":" + offset + ",\"n\":" + quoted(name) + ",\"c\":\"" + c + "\",\"k\":\"" + kind + "\"" + d + "}");
    }

    @Override
    public Void visitImport(ImportTree t, Void v) {
      return null;
    }

    @Override
    public Void visitPackage(PackageTree t, Void v) {
      return scan(t.getAnnotations(), v);
    }

    @Override
    public Void visitIdentifier(IdentifierTree t, Void v) {
      use(t.getName().toString(), ((JCTree) t).pos);
      return null;
    }

    @Override
    public Void visitMemberSelect(MemberSelectTree t, Void v) {
      last(t.getIdentifier().toString(), t);
      return super.visitMemberSelect(t, v);
    }

    @Override
    public Void visitMemberReference(MemberReferenceTree t, Void v) {
      last(t.getName().toString(), t);
      return super.visitMemberReference(t, v);
    }

    void last(String name, Tree t) {
      use(name, trees.getSourcePositions().getEndPosition(unit, t) - name.length());
    }
  }
}
