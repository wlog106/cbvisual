<?php
// Writes src/lang/php-library.txt: what comes with PHP itself. Needed again only for a new version of PHP.
//
//   php -n tools/php-library/make.php
//
// The first line has the names of all functions, with the places of what they take by reference: preg_match&2. Then there is a line for each class and interface, with what it builds on
// and its methods, each with the class that it gives if it gives one:
//   class ArrayIterator:SeekableIterator ArrayAccess Countable|__construct|count|current|getArrayCopy
$parts = 'Core SPL standard date json pcre Reflection dom libxml SimpleXML xml xmlreader xmlwriter xsl PDO pdo_mysql pdo_pgsql ' .
    'pdo_sqlite mysqli curl intl fileinfo hash openssl sodium zip Phar ctype mbstring gd ftp sockets random iconv pgsql sqlite3 ' .
    'zlib tokenizer filter session posix pcntl calendar exif FFI gettext readline shmop sysvmsg sysvsem sysvshm bcmath gmp soap ldap';
$out = [];
$names = [];
foreach (explode(' ', $parts) as $part) {
    if (!extension_loaded($part) && !(PHP_SHLIB_SUFFIX && @dl($part))) {
        fwrite(STDERR, "without $part\n");
        continue;
    }
    foreach ((new ReflectionExtension($part))->getFunctions() as $f) $names[$f->getName() . changed($f)] = true;
    foreach ((new ReflectionExtension($part))->getClasses() as $c) $out[$c->getName()] = line($c);
}
ksort($names);
ksort($out);
$file = __DIR__ . '/../../src/lang/php-library.txt';
file_put_contents($file, implode(' ', array_keys($names)) . "\n" . implode("\n", $out) . "\n");
echo count($names), ' functions, ', count($out), ' classes, ', filesize($file), " bytes\n";

function line(ReflectionClass $c): string
{
    $above = $c->getInterfaceNames();
    if ($parent = $c->getParentClass()) $above = array_merge([$parent->getName()], array_diff($above, $parent->getInterfaceNames()));
    $methods = [];
    foreach ($c->getMethods() as $m) {
        if ($m->isPrivate() || $m->getDeclaringClass()->getName() !== $c->getName()) continue;
        $methods[] = $m->getName() . gives($m, $c);
    }
    $kind = $c->isInterface() ? 'interface' : ($c->isEnum() ? 'enum' : 'class');
    return "$kind {$c->getName()}:" . implode(' ', $above) . implode('', array_map(fn($m) => "|$m", $methods));
}
/** Which arguments a function may give a new value. */
function changed(ReflectionFunction $f): string
{
    $all = array_filter($f->getParameters(), fn($p) => $p->isPassedByReference());
    return $all ? '&' . implode(',', array_map(fn($p) => $p->getPosition(), $all)) : '';
}
/** The class that a method gives, if it is one. */
function gives(ReflectionMethod $m, ReflectionClass $c): string
{
    $type = $m->getReturnType() ?? $m->getTentativeReturnType();
    foreach ($type instanceof ReflectionUnionType ? $type->getTypes() : [$type] as $t) {
        if (!$t instanceof ReflectionNamedType) continue;
        if (!$t->isBuiltin() || $t->getName() === 'static') return ' ' . ($t->getName() === 'self' ? $c->getName() : $t->getName());
    }
    return '';
}
