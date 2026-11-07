import { revisionOf } from '@invictus/data';
import { sqrtPriceToPrice } from '@invictus/protocols';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repairCandles } from '../../src/jobs/candle-repair/index.ts';
import { storeHistory } from '../../src/jobs/pool-history/write.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const DAY = 86_400;
const T = 1_793_836_800;
const Q96 = 2n ** 96n;

describe('pool history parity', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
    await sql
      .raw(`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
        VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
      INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
        (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'A'),
        (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 6, 'BBB', 'B');
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
      INSERT INTO network.heads (chain_no, latest_block, safe_block, finalized_block, latest_time)
        VALUES (1, 1000, 1000, 1000, to_timestamp(${T + 2 * DAY}));
      INSERT INTO network.checkpoints (chain_no, dataset, scope, cursor_block) VALUES (1, 'swaps', '', 1000);`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  const rows = async () =>
    (
      await sql`
        SELECT resolution, bucket, open, high, low, close, volume0, volume1, trades
        FROM (SELECT * FROM market.candles_ltf UNION ALL SELECT * FROM market.candles_htf) c
        ORDER BY resolution, bucket`.execute(stack.owner)
    ).rows;

  it('builds the candles the stored swaps of the same range give, to the last digit (decimals 18 and 6)', async () => {
    // Twenty swaps over a day, some in one block, with prices that do not round (a different decimal count each side).
    const swaps = Array.from({ length: 20 }, (_, n) => ({
      block: 100 + Math.floor(n / 3),
      index: n % 3,
      time: T + n * 4_000,
      sqrtPrice: Q96 + BigInt((n * 7919) % 100_003) * (Q96 / 100_003n),
      amount0: BigInt(n + 1) * (n % 2 === 0 ? 1n : -1n),
      amount1: BigInt(3 * n + 2) * (n % 2 === 0 ? -1n : 1n),
    }));
    await storeHistory({
      db: stack.as('worker'),
      poolId: '1',
      from: T,
      to: T + DAY,
      swaps: swaps.map((swap) => ({
        revision: revisionOf(swap.block, swap.index),
        time: swap.time,
        price: sqrtPriceToPrice(swap.sqrtPrice, 18, 6),
        amount0: swap.amount0 < 0n ? -swap.amount0 : swap.amount0,
        amount1: swap.amount1 < 0n ? -swap.amount1 : swap.amount1,
        usd: null,
      })),
    });
    const history = await rows();
    expect(history.length).toBeGreaterThan(20);

    await sql
      .raw(
        `INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index,
           event_index, pool_id, amount0, amount1, sqrt_price, tick, liquidity, decoder_rev) VALUES ${swaps
             .map(
               (s, n) =>
                 `(1, to_timestamp(${s.time}), decode(repeat('aa', 32), 'hex'), decode(lpad(to_hex(${n}), 64, '0'), 'hex'), 0, ${s.block}, 0, ${s.index}, 1, ${s.amount0}, ${s.amount1}, ${s.sqrtPrice}, 0, 1, 1)`,
             )
             .join(
               ',',
             )}, (1, to_timestamp(${T + DAY + 10}), decode(repeat('bb', 32), 'hex'), decode(lpad('ff', 64, '0'), 'hex'), 0, 999, 0, 0, 1, 1, 1, ${Q96}, 0, 1, 1)`,
      )
      .execute(stack.owner);
    // A repair refuses history coverage; the swaps are stored beside it only so the fold can be the oracle.
    await sql`DELETE FROM market.candle_coverage WHERE source = 'history'`.execute(stack.owner);
    await repairCandles({
      db: stack.as('worker'),
      pool: {
        chain: 'eip155:8453',
        protocol: 'uniswap',
        variant: 'v3',
        deployment: 'base',
        poolKey: { kind: 'address', value: `0x${'0'.repeat(39)}1` },
      },
      from: T,
      to: T + DAY,
      settings: settingDefaults['worker.candle_repair'],
      now: T + 2 * DAY + 10,
    });
    expect(await rows()).toEqual(history);
  });
});
