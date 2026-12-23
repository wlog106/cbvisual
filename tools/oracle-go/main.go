// oracle-go prints ground truth for cbvisual's Go analysis.
//
// For every identifier in the module that go/types resolves to a package-level object or
// method declared in the module, it prints one line:  file:line:col<TAB>file:line:col
// (use, then definition; paths relative to the module root).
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
	fmt.Fprintln(os.Stderr, "load errors:", bad)
}
