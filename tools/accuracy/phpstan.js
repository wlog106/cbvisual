// PHPStan 2.4.1, which knows for PHP what a compiler knows for other languages. It is one file, from its own repository.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { get, verify } from './fetch.js';

const COMMIT = 'bbf7021779e4d878e07921175373886dc8464944';
const SHA256 = 'cffaef13a39181cf196706da6540a9a987430306716044860cb04677d5406690';

/** Where phpstan.phar is; it is fetched the first time. */
export async function phpstan(dir = path.join(os.tmpdir(), 'cbvisual-accuracy')) {
  const phar = path.join(dir, `phpstan-${COMMIT}.phar`);
  if (!fs.existsSync(phar)) {
    fs.mkdirSync(dir, { recursive: true });
    const work = fs.mkdtempSync(path.join(dir, 'phpstan-'));
    fs.writeFileSync(path.join(work, 'archive.tgz'), await get(`https://codeload.github.com/phpstan/phpstan/tar.gz/${COMMIT}`));
    execFileSync('tar', ['-xzf', path.join(work, 'archive.tgz'), '-C', work, `phpstan-${COMMIT}/phpstan.phar`]);
    fs.renameSync(path.join(work, `phpstan-${COMMIT}`, 'phpstan.phar'), phar);
    fs.rmSync(work, { recursive: true });
  }
  verify(phar, fs.readFileSync(phar), SHA256);
  return phar;
}
