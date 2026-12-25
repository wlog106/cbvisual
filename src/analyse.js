import path from 'node:path';
import { scan } from './scan.js';
import { initParser } from './parse.js';
import { Table } from './table.js';
import { analyseGo } from './lang/go.js';
import { analyseCsharp } from './lang/csharp.js';
import { analyseGeneric } from './lang/generic.js';
import { analysePhp } from './lang/php.js';

/** options: see scan(). */
export async function analyse(root, options) {
  root = path.resolve(root);
  const { files, skipped, packages, aside, isHidden } = scan(root, options);
  const table = await arrowsOf(files, packages, aside);
  for (const [f, why] of table.partly) skipped.push([f.path, `shown without all of its arrows: ${why}`]);
  return { root, table, skipped, isHidden };
}

/** The symbols and arrows of files that were read already. */
export async function arrowsOf(files, packages, aside = []) {
  await initParser(new Set(files.map((f) => f.lang).filter(Boolean)));
  const table = new Table(files);
  table.packages = packages;
  table.manifests = [...files, ...aside];
  analyseGo(table);
  analyseCsharp(table);
  analysePhp(table);
  analyseGeneric(table);
  return table;
}
