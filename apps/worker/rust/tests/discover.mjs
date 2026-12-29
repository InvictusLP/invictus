import { writeFileSync } from 'node:fs';
import { POOL_SORTS } from '@invictus/schemas';
import { discoverKey } from '@invictus/schemas/internal';
import { topK } from '../../src/loops/discover/top.ts';

const input = [
  '-3.05',
  '-3.1',
  '0',
  '001.0200',
  '1.02',
  '1.0200000000000000000001',
  '100000000000000000.5',
  '3',
  '3.0',
  '0.00000000000001',
];
const rows = input.map((value, i) => ({ value, id: String(9007199254741000n - BigInt(i)) }));
const pages = POOL_SORTS.map((sort, i) => {
  const heap = topK(i + 3);
  for (const row of rows) heap.offer(row);
  const key = discoverKey('local', 'eip155:8453', 'all', sort);
  const body = JSON.stringify({ stamp: 1700000000, poolIds: heap.result().map((r) => r.id) });
  return ['SET', key, body, 'PX', '60000'];
});
writeFileSync(new URL('fixtures/discover.json', import.meta.url), `${JSON.stringify({ rows, pages }, null, 2)}\n`);
