// Run from the repository root with Docker available. Build only local test executables.
// The test harness accepts a loopback Bot API URL that a production binary cannot take.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

function run(command, args, collect = false) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', collect ? 'pipe' : 'inherit', 'inherit'],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout;
}
const built = run(
  'cargo',
  [
    'test',
    '--locked',
    '--no-run',
    '-p',
    'invictus-telegram',
    '--bin',
    'invictus-telegram',
    '--message-format=json-render-diagnostics',
  ],
  true,
);
const binary = built
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
  .find((row) => row.target?.name === 'invictus-telegram' && row.profile?.test && row.executable)?.executable;
assert(binary, 'Missing bot test executable');
process.env.PARITY_TELEGRAM_TEST_BIN = binary;
run('cargo', ['build', '--locked', '-p', 'invictus-api', '--features', 'public-runtime', '--example', 'parity']);
process.chdir('apps/api');
run(process.execPath, [
  'node_modules/vitest/vitest.mjs',
  'run',
  '--config',
  'vitest.parity.config.ts',
  'telegram.test.ts',
]);
