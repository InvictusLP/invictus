import { writeFileSync } from 'node:fs';
import { meteoraDammSwaps, meteoraSwaps, raydiumClmmSwaps, raydiumCpmm } from '@invictus/protocols/tests';
import { extractSwaps } from '../../../src/chains/solana/swaps.ts';
import recordings from '../../../tests/fixtures/solana-transactions.json' with { type: 'json' };

const token0 = 'So11111111111111111111111111111111111111112';
const vectors = recordings.map((row, index) => {
  const { signature, variant } = row;
  const key = {
    dlmm: meteoraSwaps.find((s) => s.signature === signature)?.pool,
    damm: meteoraDammSwaps.pool,
    clmm: raydiumClmmSwaps.pool,
    cpmm: raydiumCpmm.key,
  }[variant];
  if (!key) throw new Error('missing recorded pool');
  const pool = {
    variant,
    key,
    token0,
    ...(variant === 'cpmm' && { fees: { protocolFeeRate: 120000n, fundFeeRate: 40000n } }),
  };
  const tx = { ...row, inner: row.inner.map((i) => ({ ...i, data: Buffer.from(i.data, 'base64') })) };
  const run = (input) => extractSwaps(pool, signature, input);
  const normal = run(tx);
  if (!normal.swaps.length || normal.refused.length) throw new Error('recording did not decode');
  const vector = {
    index,
    pool: { address: key, variant, token0, fees: pool.fees },
    normal,
    failed: run({ ...tx, failed: true }),
  };
  if (variant === 'cpmm' || variant === 'clmm') {
    vector.truncated = run({ ...tx, logs: [...tx.logs, 'Log truncated'] });
    vector.short = run({
      ...tx,
      logs: tx.logs.map((line) =>
        line.startsWith('Program data: ')
          ? 'Program data: ' + Buffer.from(line.slice(14), 'base64').subarray(0, -1).toString('base64')
          : line,
      ),
    });
  }
  return vector;
});
writeFileSync(
  new URL('swaps.json', import.meta.url),
  JSON.stringify(vectors, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2) + '\n',
);
