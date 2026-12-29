import { writeFileSync } from 'node:fs';
import { readPoolFeesOnce } from '../../src/loops/pool-fee/run.ts';
import { feeMember, feeOf } from '../../src/loops/pool-fee/solidly.ts';

const words = [0n, 30n, 10000n, 10001n, null, 1n << 200n].map((n) =>
  n === null ? null : n.toString(16).padStart(64, '0'),
);
const targets = words.map((_, i) => ({
  pool_id: String(i + 1),
  pool: 'bb'.repeat(20),
  factory: 'aa'.repeat(20),
  stable: i % 2 === 0,
}));
let fees;
const report = await readPoolFeesOnce({
  chain: 'eip155:8453',
  settings: { batch: 6, max_age_s: 3600 },
  cursor: '0',
  now: () => 1700000000123,
  next: async () => targets,
  read: async () => words.map((word) => feeOf(word === null ? { ok: false } : { ok: true, data: `0x${word}` })),
  write: async (rows) => {
    fees = rows;
  },
});
const calls = targets.slice(0, 2).map(feeMember);
writeFileSync(new URL('fixtures/fees.json', import.meta.url), JSON.stringify({ words, calls, fees, report }));
