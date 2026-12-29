import { writeFileSync } from 'node:fs';
import { meteora as m, raydium as r } from '../../../src/index.ts';
import {
  meteoraBinArray,
  meteoraDammSwaps,
  meteoraLbPair,
  meteoraSwaps,
  raydiumClmmSwaps,
  raydiumCpmm,
  raydiumCpmmSwaps,
} from '../../../tests/index.ts';

const rows = [];
function pack(data) {
  return Buffer.from(data)
    .toString('hex')
    .replace(/(?:00){4,}/g, (x) => 'z' + x.length + 'z');
}
function add(key, data, result) {
  const expected = result.ok ? Object.values(result.event).join(',') : result.error.reason;
  rows.push([key, pack(data), expected].join('|'));
}
for (const [key, source, decode, flag] of [
  ['damm', meteoraDammSwaps.swaps, m.decodeDammSwap, 42],
  ['dlmm', meteoraSwaps, m.decodeDlmmSwap, 80],
  ['cpmm', raydiumCpmmSwaps, r.decodeCpmmSwap, 88],
  ['clmm', raydiumClmmSwaps.swaps, r.decodeClmmSwap, 168],
]) {
  const raw = source[0].event;
  const data = typeof raw === 'string' ? Buffer.from(raw, 'base64') : raw;
  const bad = Uint8Array.from(data);
  bad[flag] = 2;
  for (const bytes of [data, bad, data.slice(1), data.slice(0, -1)]) add(key, bytes, decode(bytes));
}
writeFileSync(new URL('solana.txt', import.meta.url), rows.join('\n') + '\n');
