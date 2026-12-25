// Runs the unit tests and counts which lines they reach: fewer than LEAST per cent fail, and so does a run that counted
// nothing, as when the options come after the names of the tests.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const LEAST = 95;
const tests = fs.readdirSync('test').filter((f) => f.endsWith('.test.js'));
const options = ['--test', '--test-timeout=120000', '--experimental-test-coverage', `--test-coverage-lines=${LEAST}`];
const only = ['src/**', 'viewer/**'].map((p) => `--test-coverage-include=${p}`);
const { status, stdout } = spawnSync(
  process.execPath,
  [...options, ...only, '--test-reporter=tap', ...tests.map((f) => `test/${f}`)],
  {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'inherit'],
  },
);
console.log(stdout);
const total = /^# all files\s*\|\s*([\d.]+)/m.exec(stdout);
if (!total) console.error('No line was counted.');
process.exit(total ? status : 1);
