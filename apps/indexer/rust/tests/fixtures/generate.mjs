import { writeFileSync } from 'node:fs';
import { createCommitted } from '../../../src/engine/reorg/committed.ts';
import { findFork } from '../../../src/engine/reorg/fork.ts';

// Probe every common-prefix length and every shortening within a four-header window.
const rows = [];
const committed = createCommitted(3);
for (let i = 1; i <= 6; i++) committed.record(i, String(i));
for (let head = 2; head <= 7; head++) {
  for (let common = 2; common <= head; common++) {
    const result = await findFork(
      committed.newestFirst(),
      async (heights) =>
        new Map(heights.filter((h) => h <= head).map((h) => [h, h <= common ? String(h) : String(h + 10)])),
    );
    rows.push([head, common, result.kind === 'found' ? result.block.height : result.kind]);
  }
}
writeFileSync(new URL('forks.jsonl', import.meta.url), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);

// Optional parity suites keep the quick fork generator usable on its own.
if (process.argv[2] === 'live') {
  await import('./settings.mjs');
  await import('./live.mjs');
  await import('./accounts.mjs');
  await import('./restarts.mjs');
  await import('./adapters.mjs');
  await import('./registry.mjs');
  await import('./instructions.mjs');
  await import('./simulator.mjs');
}
if (process.argv[2] === 'postgres') await import('../postgres.mjs');
