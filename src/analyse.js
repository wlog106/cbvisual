import path from 'node:path';
import { scan } from './scan.js';
import { initParser } from './parse.js';
import { Table } from './table.js';
import { analyseGo } from './lang/go.js';
import { analyseGeneric } from './lang/generic.js';

export async function analyse(root) {
  root = path.resolve(root);
  const { files, skipped, packages } = scan(root);
  const table = await arrowsOf(files, packages);
  for (const [f, why] of table.partly) skipped.push([f.path, `shown without all of its arrows: ${why}`]);
  return { root, table, skipped };
}

/** The symbols and arrows of files that were read already. */
export async function arrowsOf(files, packages) {
  await initParser(new Set(files.map((f) => f.lang).filter(Boolean)));
  const table = new Table(files);
  table.packages = packages;
  analyseGo(table);
  analyseGeneric(table);
  return table;
}
