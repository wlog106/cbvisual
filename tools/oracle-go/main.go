// oracle-go prints ground truth for cbvisual's Go analysis.
//
// For every identifier in the module that go/types resolves to a package-level object or
// method declared in the module, it prints one line:  file:line:col<TAB>file:line:col
// (use, then definition; paths relative to the module root). Lines that start with IMPL say which
// type implements which interface, for the types and interfaces the module declares itself.
package main

import (
	"bufio"
	"fmt"
	"go/types"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/tools/go/packages"
)

func main() {
	root, _ := filepath.Abs(os.Args[1])
	root, _ = filepath.EvalSymlinks(root)
	cfg := &packages.Config{
		Dir: root, Tests: true,
		Mode: packages.NeedName | packages.NeedFiles | packages.NeedSyntax | packages.NeedTypes |
			packages.NeedTypesInfo | packages.NeedImports | packages.NeedDeps,
	}
	pkgs, err := packages.Load(cfg, "./...")
	if err != nil {
		panic(err)
	}
	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()
	seen := map[string]bool{}
	bad := 0
	for _, p := range pkgs {
		for _, e := range p.Errors {
			bad++
			if bad < 10 {
				fmt.Fprintln(os.Stderr, "load:", e)
			}
		}
		rel := func(f string) string {
			if !strings.HasPrefix(f, root+"/") {
				return ""
			}
			return f[len(root)+1:]
		}
		for _, f := range p.Syntax {
			if name := rel(p.Fset.Position(f.Pos()).Filename); name != "" && !seen["F"+name] {
				seen["F"+name] = true
				fmt.Fprintf(w, "FILE\t%s\n", name)
			}
		}
		for id, obj := range p.TypesInfo.Uses {
			if obj.Pkg() == nil || !obj.Pos().IsValid() {
				continue
			}
			kind := ""
			switch o := obj.(type) {
			case *types.Func:
				kind = "func"
				obj = o.Origin()
				if o.Type().(*types.Signature).Recv() != nil {
					kind = "method"
				}
			case *types.TypeName, *types.Const, *types.Var:
				if v, ok := obj.(*types.Var); ok && v.IsField() {
					continue
				}
				if obj.Parent() != obj.Pkg().Scope() {
					continue
				}
				kind = "value"
				if _, ok := obj.(*types.TypeName); ok {
					kind = "type"
				}
			default:
				continue
			}
			u, d := p.Fset.Position(id.Pos()), p.Fset.Position(obj.Pos())
			uf, df := rel(u.Filename), rel(d.Filename)
			if uf == "" || df == "" {
				continue
			}
			line := fmt.Sprintf("%s:%d:%d\t%s:%d:%d\t%s", uf, u.Line, u.Column, df, d.Line, d.Column, kind)
			if !seen[line] {
				seen[line] = true
				fmt.Fprintln(w, line)
			}
		}
	}
	implementations(pkgs, root, w)
	fmt.Fprintln(os.Stderr, "load errors:", bad)
}

func implementations(pkgs []*packages.Package, root string, w *bufio.Writer) {
	type named struct {
		at string
		t  *types.Named
	}
	var concrete, ifaces []named
	seen := map[string]bool{}
	for _, p := range pkgs {
		// Test variants repeat every type under another identity, so look at the plain packages only.
		if strings.Contains(p.ID, " [") || strings.HasSuffix(p.ID, ".test") {
			continue
		}
		scope := p.Types.Scope()
		for _, n := range scope.Names() {
			tn, ok := scope.Lookup(n).(*types.TypeName)
			if !ok || tn.IsAlias() {
				continue
			}
			t, ok := tn.Type().(*types.Named)
			if !ok || t.TypeParams().Len() > 0 {
				continue
			}
			pos := p.Fset.Position(tn.Pos())
			if !strings.HasPrefix(pos.Filename, root+"/") {
				continue
			}
			at := fmt.Sprintf("%s:%d", pos.Filename[len(root)+1:], pos.Line)
			if seen[at+n] {
				continue
			}
			seen[at+n] = true
			if i, ok := t.Underlying().(*types.Interface); ok {
				if i.NumMethods() > 0 && i.IsMethodSet() {
					ifaces = append(ifaces, named{at, t})
				}
			} else {
				concrete = append(concrete, named{at, t})
			}
		}
	}
	for _, i := range ifaces {
		for _, c := range concrete {
			it := i.t.Underlying().(*types.Interface)
			if types.Implements(c.t, it) || types.Implements(types.NewPointer(c.t), it) {
				fmt.Fprintf(w, "IMPL\t%s\t%s\n", c.at, i.at)
			}
		}
	}
}
