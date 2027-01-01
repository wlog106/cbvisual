import path from 'node:path';
import { scan } from './scan.js';
import { isComponent } from './lang/component.js';
import { initParser } from './parse.js';
import { Table } from './table.js';
import { analyseGo } from './lang/go.js';
import { analyseCsharp } from './lang/csharp.js';
import { analyseGeneric } from './lang/generic.js';
import { analysePhp } from './lang/php.js';

/** options: see scan(). */
export async function analyse(root, options) {
  root = path.resolve(root);
  const { files, skipped, packages, aside, links, isHidden } = scan(root, options);
  const table = await arrowsOf(files, packages, aside, links);
  for (const [f, why] of table.partly) skipped.push([f.path, `shown without all of its arrows: ${why}`]);
  return { root, table, skipped, isHidden };
}

/** The symbols and arrows of files that were read already. */
export async function arrowsOf(files, packages, aside = [], links = new Map()) {
  const langs = new Set(files.map((f) => f.lang).filter(Boolean));
  if (files.some(isComponent)) langs.add('tsx'); // <script lang="tsx">
  await initParser(langs);
  const table = new Table(files);
  table.packages = packages;
  table.manifests = [...files, ...aside];
  for (const [name, to] of links) table.alsoAt(name, to);
  analyseGo(table);
  analyseCsharp(table);
  analysePhp(table);
  analyseGeneric(table);
  return table;
}
