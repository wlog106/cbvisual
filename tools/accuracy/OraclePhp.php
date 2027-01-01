<?php
// A rule for PHPStan that finds no faults: it writes down what every name in the code stands for.
// Each process of PHPStan writes a file of its own; oracle-php.js puts them together.

use PhpParser\Node;
use PHPStan\Analyser\Scope;
use PHPStan\Reflection\ClassReflection;
use PHPStan\Reflection\ReflectionProvider;

/** @implements PHPStan\Rules\Rule<Node> */
class OraclePhp implements PHPStan\Rules\Rule
{
    /** @var resource */
    private $out;

    public function __construct(private ReflectionProvider $reflections)
    {
        $this->out = fopen(getenv('ORACLE_OUT') . '/part-' . getmypid() . '.jsonl', 'a');
    }

    public function getNodeType(): string
    {
        return Node::class;
    }

    public function processNode(Node $node, Scope $scope): array
    {
        // $shop->open(...) is a node of its own around the call.
        if ($node instanceof PHPStan\Node\MethodCallableNode || $node instanceof PHPStan\Node\StaticMethodCallableNode || $node instanceof PHPStan\Node\FunctionCallableNode)
            return $this->processNode($node->getOriginalNode(), $scope);
        $file = $scope->isInTrait() ? $scope->getTraitReflection()->getFileName() : $scope->getFile();
        if ($node instanceof PHPStan\Node\FileNode) $this->file($node, $scope);
        elseif (($node instanceof Node\Expr\MethodCall || $node instanceof Node\Expr\NullsafeMethodCall) && $node->name instanceof Node\Identifier)
            $this->member($file, $node->name, $this->methods($scope->getType($node->var), $node->name->name, $scope));
        elseif ($node instanceof Node\Expr\StaticCall && $node->name instanceof Node\Identifier)
            $this->member($file, $node->name, $this->methods($this->typeOf($node->class, $scope), $node->name->name, $scope));
        elseif ($node instanceof Node\Expr\ClassConstFetch && $node->name instanceof Node\Identifier && $node->name->toLowerString() !== 'class')
            $this->member($file, $node->name, $this->constants($this->typeOf($node->class, $scope), $node->name->name));
        elseif (($node instanceof Node\Expr\PropertyFetch || $node instanceof Node\Expr\NullsafePropertyFetch || $node instanceof Node\Expr\StaticPropertyFetch) && $node->name instanceof Node\Identifier)
            $this->say($file, $node->name, 'out');
        elseif ($node instanceof Node\Expr\FuncCall && $node->name instanceof Node\Name) {
            if (!$this->reflections->hasFunction($node->name, $scope)) $this->say($file, $node->name, 'out');
            else {
                $f = $this->reflections->getFunction($node->name, $scope);
                $this->say($file, $node->name, $f->getFileName() ? 'in' : 'out', ['function', $f->getFileName(), $f->getName()]);
            }
        } elseif ($node instanceof Node\Expr\ConstFetch) {
            $name = $this->reflections->resolveConstantName($node->name, $scope);
            // Of define() PHPStan knows little: oracle-php.js looks whether there is one.
            $this->say($file, $node->name, 'in', ['const', null, $name ?? $node->name->getLast()]);
        }
        return [];
    }

    private function typeOf(Node $class, Scope $scope): PHPStan\Type\Type
    {
        return $class instanceof Node\Name ? $scope->resolveTypeByName($class) : $scope->getType($class);
    }

    /** @return array<array{string, ?string, string}>|null where the methods of that name stand; null if that is not known */
    private function methods(PHPStan\Type\Type $type, string $name, Scope $scope): ?array
    {
        return $this->eachClass($type, function (ClassReflection $class) use ($name, $scope) {
            if (!$class->hasMethod($name)) return null;
            // One from a @mixin stands in another class, one from a @method nowhere.
            if (!$class->hasNativeMethod($name)) $class = $class->getMethod($name, $scope)->getDeclaringClass();
            if (!$class->hasNativeMethod($name)) return ['method', null, $name];
            $class = $class->getNativeMethod($name)->getDeclaringClass()->getNativeReflection();
            if (!$class->hasMethod($name)) return ['method', null, $name];
            $m = $class->getMethod($name);
            return ['method', $m->getFileName() ?: null, $m->getName(), $m->getStartLine(), $m->getEndLine()];
        });
    }

    private function constants(PHPStan\Type\Type $type, string $name): ?array
    {
        return $this->eachClass($type, function (ClassReflection $class) use ($name) {
            if (!$class->hasConstant($name)) return null;
            $of = $class->getConstant($name)->getDeclaringClass();
            return ['constant', $of->getFileName(), $of->getName() . '::' . $name];
        });
    }

    private function eachClass(PHPStan\Type\Type $type, callable $find): ?array
    {
        $out = [];
        if ($type instanceof PHPStan\Type\UnionType) {
            $objects = array_filter($type->getTypes(), fn($t) => $t->isObject()->yes());
            if ($objects) $type = PHPStan\Type\TypeCombinator::union(...$objects);
        }
        foreach ($type->getObjectClassReflections() as $class) {
            $hit = $find($class);
            if ($hit) $out[] = $hit;
        }
        return $out ?: null;
    }

    private function member(string $file, Node $name, ?array $hits): void
    {
        if ($hits === null) $this->say($file, $name, 'unknown');
        else $this->say($file, $name, array_filter($hits, fn($h) => $h[1]) ? 'in' : 'out', ...$hits);
    }

    private function say(string $file, Node $at, string $class, array ...$what): void
    {
        $name = $at instanceof Node\Name ? ($at->getAttribute('originalName') ?? $at)->getLast() : $at->name;
        $this->write(['f' => $file, 'e' => $at->getEndFilePos() + 1, 'n' => $name, 'c' => $class, 'w' => $what]);
    }

    private function write(array $line): void
    {
        fwrite($this->out, json_encode($line, JSON_INVALID_UTF8_SUBSTITUTE) . "\n");
    }

    /** What a file declares, and the names of classes in it: they mean the same wherever they stand. */
    private function file(PHPStan\Node\FileNode $node, Scope $scope): void
    {
        $file = $scope->getFile();
        $this->write(['seen' => $file]);
        $visit = function ($n, string $of) use (&$visit, $file, $scope) {
            if (is_array($n)) {
                foreach ($n as $k) $visit($k, $of);
                return;
            }
            if (!$n instanceof Node) return;
            $def = fn(string $kind, Node $at, string $name) => $this->write(['def' => $kind, 'f' => $file, 'e' => $at->getEndFilePos() + 1, 'n' => $at->name, 'as' => $name, 'line' => $n->getStartLine()]);
            if ($n instanceof Node\Stmt\ClassLike) {
                $of = isset($n->namespacedName) ? $n->namespacedName->toString() : '';
                if ($n->name && $of) $def('class', $n->name, $of);
            } elseif ($n instanceof Node\Stmt\ClassMethod) $def('method', $n->name, $of);
            elseif ($n instanceof Node\Stmt\Function_) $def('function', $n->name, $n->namespacedName->toString());
            elseif ($n instanceof Node\Stmt\ClassConst) foreach ($n->consts as $c) $def('constant', $c->name, $of . '::' . $c->name->name);
            elseif ($n instanceof Node\Stmt\EnumCase) $def('constant', $n->name, $of . '::' . $n->name->name);
            elseif ($n instanceof Node\Expr\FuncCall && $n->name instanceof Node\Name && strtolower($n->name->getLast()) === 'define') {
                $first = $n->args[0]->value ?? null;
                if ($first instanceof Node\Scalar\String_) $this->write(['def' => 'const', 'f' => $file, 'e' => $first->getEndFilePos(), 'n' => $first->value, 'as' => $first->value, 'line' => $n->getStartLine()]);
            } elseif ($n instanceof Node\Stmt\TraitUseAdaptation && $n->trait && $this->reflections->hasClass($n->trait->toString()))
                $this->member($file, $n->method, $this->methods(new PHPStan\Type\ObjectType($n->trait->toString()), $n->method->name, $scope));
            elseif ($n instanceof Node\Stmt\Const_) foreach ($n->consts as $c) $def('const', $c->name, $c->namespacedName->toString());
            elseif ($n instanceof Node\Stmt\Use_ || $n instanceof Node\Stmt\GroupUse) {
                foreach ($n->uses as $u) {
                    $kind = [2 => 'function', 3 => 'const'][$n->type ?: $u->type] ?? 'class';
                    $full = ($n instanceof Node\Stmt\GroupUse ? $n->prefix . '\\' : '') . $u->name;
                    $this->say($file, $u->name, 'in', [$kind, null, $full]);
                }
                return;
            } elseif ($n instanceof Node\Name && !$n->isSpecialClassName()) {
                // Those of functions and constants are told by the rule, that knows what there is.
                if ($n instanceof Node\Name\FullyQualified) $this->say($file, $n, 'in', ['class', null, $n->toString()]);
                return;
            }
            foreach ($n->getSubNodeNames() as $k) {
                if ($k === 'name' && ($n instanceof Node\Expr\FuncCall || $n instanceof Node\Expr\ConstFetch) && $n->name instanceof Node\Name) continue;
                if ($n instanceof Node\Stmt\Namespace_ && $k === 'name') continue;
                $visit($n->$k, $of);
            }
        };
        $visit($node->getNodes(), '');
    }
}
