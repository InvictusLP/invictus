import type { DB, SwapRow } from '@invictus/db';
import type { Transaction } from 'kysely';
import { describe, expect, it } from 'vitest';
import { candleRows } from './ingest.ts';

const swap = (overrides: Partial<SwapRow> = {}): SwapRow => ({
  chain_no: 1,
  block_time: new Date(1_800_000_000_000),
  block_hash: Buffer.alloc(32),
  tx_hash: Buffer.alloc(32),
  event_ordinal: 0,
  block_number: '1',
  tx_index: 0,
  event_index: 0,
  pool_id: '1',
  amount0: '-10',
  amount1: '20',
  sqrt_price: null,
  tick: null,
  liquidity: null,
  active_bin_id: null,
  reserve0: '100',
  reserve1: '200',
  fee_ppb: null,
  sender: null,
  decoder_rev: 1,
  ...overrides,
});

// Supply stored swaps and no previously stored candles to the refold's reads.
function transaction(swaps: readonly SwapRow[]): Transaction<DB> {
  return {
    selectFrom(table: string) {
      const query = {
        selectAll: () => query,
        where: () => query,
        execute: async () => (table === 'market.swaps' ? swaps : []),
      };
      return query;
    },
  } as unknown as Transaction<DB>;
}

const fold = (swaps: readonly SwapRow[]) =>
  candleRows(swaps, transaction(swaps), () => ({ decimals0: 0, decimals1: 0 }));

describe('candle refolding with zero reserves', () => {
  it.each([
    ['0', '200'],
    ['100', '0'],
    ['0', '0'],
  ])('excludes reserves %s/%s while folding priced swaps at every resolution', async (reserve0, reserve1) => {
    const priced = swap();
    const unpriced = swap({ reserve0, reserve1, event_index: 1 });
    const expected = await fold([priced]);
    expect(expected).toHaveLength(6);
    expect(
      await candleRows([unpriced], transaction([priced, unpriced]), () => ({ decimals0: 0, decimals1: 0 })),
    ).toEqual(expected);
    expect(await fold([unpriced])).toEqual([]);
  });

  it('uses a tick price before considering zero reserves', async () => {
    const rows = await fold([swap({ sqrt_price: (2n ** 96n).toString(), reserve0: '0', reserve1: '0' })]);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({
      open: '1.000000000000000000000000000000000000',
      close: '1.000000000000000000000000000000000000',
      trades: 1,
      volume0: '10',
      volume1: '20',
    });
  });

  it('prices an oracle pool by the amounts of each swap and leaves a one-sided swap unpriced', async () => {
    const oracle = (swaps: readonly SwapRow[]) =>
      candleRows(swaps, transaction(swaps), () => ({ decimals0: 0, decimals1: 0, byAmounts: true }));
    const bare = { reserve0: null, reserve1: null };
    const rows = await oracle([swap({ ...bare, amount0: '-10', amount1: '25' })]);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ open: '2.500000000000000000000000000000000000', trades: 1, volume0: '10' });
    expect(await oracle([swap({ ...bare, amount0: '0', amount1: '25' })])).toEqual([]);
  });

  it('still rejects swaps with neither a tick price nor both reserves', async () => {
    await expect(fold([swap({ reserve0: null })])).rejects.toThrow('swap of pool 1 at block 1 has no price');
  });
});
