import path from 'node:path';
import { scan } from './scan.js';
import { initParser } from './parse.js';
import { Table } from './table.js';
import { analyseGo } from './lang/go.js';
import { analyseGeneric } from './lang/generic.js';

export async function analyse(root) {
  root = path.resolve(root);
  const { files, skipped, packages } = scan(root);
  await initParser(new Set(files.map((f) => f.lang).filter(Boolean)));
  const table = new Table(files);
  table.packages = packages;
  analyseGo(table);
  analyseGeneric(table);
  for (const [f, why] of table.partly) skipped.push([f.path, `shown without all of its arrows: ${why}`]);
  return { root, table, skipped };
}
