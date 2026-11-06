import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storeHistory } from '../../src/jobs/pool-history/write.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const DAY = 86_400;
const T = 1_793_836_800;
const Q96 = 2n ** 96n;
const price = (sqrtPrice: bigint) => ({
  amount0: 5n,
  amount1: 7n,
  usd: null,
  price: { numerator: sqrtPrice ** 2n, denominator: Q96 ** 2n },
});

describe('pool history write', () => {
  let stack: Stack;
  const swapAt = (n: number, time: number, sqrtPrice: bigint) => ({
    revision: BigInt(n),
    time,
    ...price(sqrtPrice),
  });
  const history = (from: number, to: number, swaps = [swapAt(1, from + 100, Q96)]) =>
    storeHistory({ db: stack.as('worker'), poolId: '1', from, to, swaps: swaps as never });
  const coverage = async (source: string) =>
    (
      await sql<{ resolution: string; starts: string; ends: string }>`
        SELECT resolution, (extract(epoch FROM starts_at) - ${T})::bigint::text AS starts,
               (extract(epoch FROM ends_at) - ${T})::bigint::text AS ends
        FROM market.candle_coverage WHERE source = ${source} ORDER BY resolution, starts_at`.execute(stack.owner)
    ).rows.map((row) => [row.resolution, Number(row.starts) / DAY, Number(row.ends) / DAY]);
  const candles = async (basis: string) =>
    (
      await sql<{ resolution: string; at: string }>`
        SELECT resolution, ((extract(epoch FROM bucket) - ${T}) / ${DAY})::float8::text AS at
        FROM (SELECT * FROM market.candles_ltf UNION ALL SELECT * FROM market.candles_htf) c
        WHERE basis = ${basis} AND resolution IN ('1m', '1d') ORDER BY resolution, bucket`.execute(stack.owner)
    ).rows.map((row) => [row.resolution, Number(Number(row.at).toFixed(3))]);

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
        (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'B');
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
      -- The indexer's coverage starts on day 10; a provider covers days 0 to 4 with a daily and a minute bar on day 1 and 3.
      INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
        SELECT 1, r, to_timestamp(${T} + 10 * ${DAY}), to_timestamp(${T} + 11 * ${DAY}), 'swap', 'indexer'
        FROM unnest(ARRAY['1m', '5m', '15m', '30m', '1h', '1d']) r;
      INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
        SELECT 1, r, to_timestamp(${T}), to_timestamp(${T} + 4 * ${DAY}), 'provider', 'provider'
        FROM unnest(ARRAY['1m', '1d']) r;
      INSERT INTO market.candles_ltf (pool_id, resolution, bucket, basis, coverage, open, high, low, close, volume0, volume1,
        usd_coverage, trades)
        SELECT 1, '1m', to_timestamp(${T} + d * ${DAY}), 'provider', 'partial', 1, 1, 1, 1, 0, 0, 'none', 1
        FROM unnest(ARRAY[1, 3]) d;
      INSERT INTO market.candles_htf (pool_id, resolution, bucket, basis, coverage, open, high, low, close, volume0, volume1,
        usd_coverage, trades)
        SELECT 1, '1d', to_timestamp(${T} + d * ${DAY}), 'provider', 'partial', 1, 1, 1, 1, 0, 0, 'none', 1
        FROM unnest(ARRAY[1, 3]) d;`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  it('replaces the provider bars of its days, cuts them from the provider coverage and records its own', async () => {
    expect(await history(T + 2 * DAY, T + 3 * DAY)).toEqual({ written: 6 });
    expect(await candles('provider')).toEqual([
      ['1d', 1],
      ['1d', 3],
      ['1m', 1],
      ['1m', 3],
    ]);
    expect(await candles('swap')).toEqual([
      ['1d', 2],
      ['1m', 2.001],
    ]);
    expect((await coverage('history')).filter(([resolution]) => resolution === '1d')).toEqual([['1d', 2, 3]]);
    expect(await coverage('provider')).toEqual([
      ['1d', 0, 2],
      ['1d', 3, 4],
      ['1m', 0, 2],
      ['1m', 3, 4],
    ]);
  });

  it('run twice, or with the next day, leaves the same rows and one joined history range', async () => {
    await history(T + 2 * DAY, T + 3 * DAY);
    const before = await candles('swap');
    await history(T + 2 * DAY, T + 3 * DAY);
    expect(await candles('swap')).toEqual(before);
    await history(T + 3 * DAY, T + 4 * DAY, []);
    expect(await coverage('history')).toEqual(
      ['15m', '1d', '1h', '1m', '30m', '5m'].map((resolution) => [resolution, 2, 4]),
    );
    expect(await coverage('provider')).toEqual([
      ['1d', 0, 2],
      ['1m', 0, 2],
    ]);
    expect(await candles('provider')).toEqual([
      ['1d', 1],
      ['1m', 1],
    ]);
  });

  it('leaves no candle of a swap a later write no longer has', async () => {
    await history(T + 5 * DAY, T + 6 * DAY);
    expect((await candles('swap')).filter(([, at]) => Number(at) >= 5 && Number(at) < 6)).toHaveLength(2);
    await history(T + 5 * DAY, T + 6 * DAY, []);
    expect((await candles('swap')).filter(([, at]) => Number(at) >= 5 && Number(at) < 6)).toEqual([]);
    expect(await coverage('history')).toContainEqual(['1d', 5, 6]);
  });

  it('refuses a range inside the indexer coverage, writing nothing', async () => {
    const before = await coverage('history');
    await expect(history(T + 10 * DAY, T + 11 * DAY)).rejects.toMatchObject({ code: '23P01' });
    expect(await coverage('history')).toEqual(before);
  });

  it.each([
    [T + DAY / 2, T + 2 * DAY],
    [T + DAY, T + DAY + 3600],
    [T + 2 * DAY, T + DAY],
    [T + DAY, T + DAY],
  ])('refuses a range that is not whole UTC days (%i to %i)', async (from, to) => {
    await expect(history(from, to, [])).rejects.toThrow('whole UTC days');
  });

  it('refuses a swap outside its range', async () => {
    await expect(history(T + 5 * DAY, T + 6 * DAY, [swapAt(1, T + 7 * DAY, Q96)])).rejects.toThrow(RangeError);
  });
});
