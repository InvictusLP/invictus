import { writeFileSync } from 'node:fs';
import { createAuditQueue } from '../../../src/engine/audit/queue.ts';
import { findFork } from '../../../src/engine/reorg/fork.ts';
import { initialState, next } from '../../../src/engine/runtime/state.ts';

const queue = createAuditQueue(2);
const audit = [];
for (const [from, to, mode] of [
  [1, 2, 'a'],
  [3, 5, 'a'],
  [6, 7, 'b'],
  [9, 10, 'a'],
  [11, 12, 'a'],
  [13, 14, 'a'],
]) {
  audit.push(queue.push({ from, to, mode }));
}
queue.restore({ from: 0, to: 0, mode: 'b' });
audit.push(
  queue.oldest(),
  queue.take({ auditorHead: 12, lag: 1, span: 5 }),
  queue.take({ auditorHead: 16, lag: 2, span: 3 }),
  queue.take({ auditorHead: 16, lag: 2, span: 5 }),
);
while (queue.recheckSize()) audit.push(queue.takeRecheck(3));
const forks = [];
for (const depth of [0, 1, 3, 10, 33, 99, 100]) {
  const blocks = Array.from({ length: 100 }, (_, i) => ({ height: 100 - i, hash: String(i) }));
  const result = await findFork(
    blocks,
    async (heights) => new Map(heights.filter((h) => h <= 100 - depth).map((h) => [h, String(100 - h)])),
  );
  forks.push([depth, result.block?.height ?? null, result.rounds]);
}
const signals = [
  'loaded',
  4,
  3,
  'feedFresh',
  8,
  9,
  'feedStale',
  0,
  'haltDetected',
  'headMoved',
  'forkTooDeep',
  'crashLoop',
  'leaseLost',
  'shutdown',
  'loaded',
];
let state = initialState;
const states = signals.map((s) => {
  state = next(state, typeof s === 'number' ? { type: 'lag', blocks: s } : { type: s }, 4);
  return state;
});
writeFileSync(new URL('control.txt', import.meta.url), JSON.stringify({ audit, forks, states }) + '\n');
