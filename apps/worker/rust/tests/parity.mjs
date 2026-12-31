import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { directory } from './directory.mjs';
import { compare as histories } from './histories.mjs';
import { intake } from './intake.mjs';
import { compare as migration } from './migrations.mjs';
import { compare as portfolio } from './portfolio.mjs';
import { compare as prices } from './prices.mjs';
import { compare as queue } from './queue.mjs';
import { compare as repair } from './repair.mjs';

const cluster = readFileSync(0, 'utf8');
const target = new URL(cluster);
if (
  !['localhost', '127.0.0.1'].includes(target.hostname) ||
  target.pathname !== '/invictus_test' ||
  Number(target.port) <= 1024
)
  throw new Error('expected local Testcontainers endpoint');
await import('./vectors.mjs');
const cargo = ['test', '--locked', '-p', 'invictus-worker', '--all-features'];
const messages = execFileSync('cargo', [...cargo, '--no-run', '--message-format=json-render-diagnostics'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
  maxBuffer: 16 * 1024 * 1024,
})
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
function binary(name) {
  const path = messages.find((m) => m.target?.name === name && m.profile?.test && m.executable)?.executable;
  if (!path) throw new Error(`missing ${name} test binary`);
  return path;
}
execFileSync(binary('invictus_worker'), [], { stdio: 'inherit' });
await migration(cluster);
await portfolio(cluster);
await repair(cluster);
await queue(cluster, binary('queue'));
await prices(cluster, binary('prices'), binary('invictus_worker'));
await histories(cluster, binary('invictus_worker'));
await directory(cluster, binary('invictus_worker'));
await intake(cluster, binary('intake_postgres'));
