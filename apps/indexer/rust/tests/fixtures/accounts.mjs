import { writeFileSync } from 'node:fs';
import { meteora, raydium } from '@invictus/protocols';
import {
  meteoraDammPools,
  meteoraLbPair,
  raydiumClmmExtension,
  raydiumClmmPool,
  raydiumCpmm,
} from '@invictus/protocols/tests';
import pair from '../../../../../packages/protocols/tests/fixtures/meteora-dlmm-lbpair.json' with { type: 'json' };
import { poolState } from '../../../src/chains/solana/state.ts';

const at = new Date('2026-11-08T00:00:00Z');
const rows = [];
const account = ({ owner, data }) => ({ owner, data: Buffer.from(data).toString('base64') });
function add(pool, vaults, rates, tradeFeeRate) {
  const actual = poolState({ poolId: 7n, slot: 466547986, observedAt: at, pool, vaults, rates, tradeFeeRate });
  if (actual.ok) {
    actual.row.ms = actual.row.block_time.getTime();
    delete actual.row.block_time;
  }
  rows.push({ pool: account(pool), vaults: vaults?.map(account), rates, tradeFeeRate, actual });
}
add(raydiumClmmPool);
add(raydiumClmmPool, undefined, undefined, 2500n);
add(meteoraLbPair);
for (const mode of [0, 1, 2, 3]) {
  const [pool] = meteoraDammPools.accounts;
  const data = pool.data.slice();
  data[484] = mode;
  add({ ...pool, data });
}
const { pool, vault0, vault1 } = raydiumCpmm;
add(pool);
add(pool, [vault0, vault1]);
add(pool, [vault0, vault1], { tradeFeeRate: 2500n, creatorFeeRate: 0n });
const data = new Uint8Array(165);
data[108] = 1;
add(pool, [
  { ...vault0, data },
  { ...vault1, data },
]);
add({ ...raydiumClmmPool, data: new Uint8Array(10) });
add({ owner: '11111111111111111111111111111111', data: new Uint8Array() });
writeFileSync(
  new URL('accounts.txt', import.meta.url),
  `${rows.map((row) => JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).join('\n')}\n`,
);

const clmm = raydium.decodeClmmPool(raydiumClmmPool, raydiumClmmPool.owner);
const dlmm = meteora.decodeLbPair(meteoraLbPair, meteoraLbPair.owner);
const extension = raydiumClmmExtension;
const ticks = raydium.tickArrayStarts(clmm.pool, extension.pool, extension.account, raydiumClmmPool.owner);
const bins = meteora.binArrayIndexes(dlmm.pair, pair.key, null, meteoraLbPair.owner);
if (!ticks.ok || !bins.ok) throw Error('Missing depth fixtures');
const depth = [
  {
    points: ticks.starts.map((tick) => ({ tick, net: '1000' })),
  },
  { points: bins.indexes.map((i) => ({ bin: i * 70, x: '7', y: '9' })) },
];
writeFileSync(new URL('depth.txt', import.meta.url), JSON.stringify(depth));
