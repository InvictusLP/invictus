import { lockPoolCandles, writeHistory } from '@invictus/db';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCandleRepair, repairCandles } from '../../src/jobs/candle-repair/index.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const DAY = 86_400;
const DAY0 = 1_793_836_800;
const NOW = DAY0 + 2 * DAY + 100;
const Q96 = 2n ** 96n;
const pool = {
  chain: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'base',
  poolKey: { kind: 'address', value: `0x${'0'.repeat(39)}1` },
} as const;

describe('candle repair job', () => {
  let stack: Stack;
  const swap = (n: number, offset: number, sqrtPrice: bigint) => `
    (1, to_timestamp(${DAY0 + offset}), decode(repeat('aa', 32), 'hex'), decode(lpad(to_hex(${n}), 64, '0'), 'hex'), 0,
     ${n}, 0, ${n}, 1, 5, -7, ${sqrtPrice}, 0, 1, 1)`;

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
      INSERT INTO market.swaps (chain_no, block_time, block_hash, tx_hash, event_ordinal, block_number, tx_index,
          event_index, pool_id, amount0, amount1, sqrt_price, tick, decoder_rev, liquidity) VALUES
        ${swap(1, 10, Q96)}, ${swap(2, 40, 2n * Q96)}, ${swap(3, 70, 3n * Q96)}, ${swap(4, 3700, Q96)}, ${swap(5, DAY + 500, Q96)};
      INSERT INTO network.heads (chain_no, latest_block, safe_block, finalized_block, latest_time)
        VALUES (1, 1000, 1000, 1000, to_timestamp(${NOW}));
      INSERT INTO network.checkpoints (chain_no, dataset, scope, cursor_block) VALUES (1, 'swaps', '', 1000);`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  const repair = (from = DAY0, to = DAY0 + DAY) =>
    repairCandles({
      db: stack.as('worker'),
      pool,
      from,
      to,
      settings: settingDefaults['worker.candle_repair'],
      now: NOW,
    });
  const candles = async () =>
    (
      await sql<{
        resolution: string;
        at: string;
        open: string;
        high: string;
        low: string;
        close: string;
        v0: string;
        trades: number;
      }>`
        SELECT resolution, (extract(epoch FROM bucket)::bigint - ${DAY0})::text AS at, open::float8::text AS open,
          high::float8::text AS high, low::float8::text AS low, close::float8::text AS close, volume0::text AS v0, trades
        FROM (SELECT * FROM market.candles_ltf UNION ALL SELECT * FROM market.candles_htf) c
        ORDER BY resolution, bucket`.execute(stack.owner)
    ).rows;

  it('writes the fold of the range from the stored swaps, in every stored resolution', async () => {
    expect(await repair()).toEqual({ swaps: 4, removed: 0, written: 12 });
    const rows = await candles();
    const of = (resolution: string) => rows.filter((row) => row.resolution === resolution);
    expect(of('1m').map((row) => [row.at, row.open, row.high, row.low, row.close, row.trades])).toEqual([
      ['0', '1', '4', '1', '4', 2],
      ['60', '9', '9', '9', '9', 1],
      ['3660', '1', '1', '1', '1', 1],
    ]);
    expect(of('1h').map((row) => [row.at, row.open, row.high, row.low, row.close, row.v0, row.trades])).toEqual([
      ['0', '1', '9', '1', '9', '15', 3],
      ['3600', '1', '1', '1', '1', '5', 1],
    ]);
    expect(of('1d').map((row) => [row.open, row.high, row.low, row.close, row.trades])).toEqual([
      ['1', '9', '1', '1', 4],
    ]);
  });

  it('run twice leaves the same rows, replaces only its range and drops a candle no swap makes', async () => {
    const first = await candles();
    await sql`
      INSERT INTO market.candles_ltf (pool_id, resolution, bucket, basis, coverage, open, high, low, close, volume0, volume1,
        usd_coverage, trades) VALUES
        (1, '1m', to_timestamp(${DAY0 + 7200}), 'swap', 'complete', 1, 1, 1, 1, 1, 1, 'none', 1),
        (1, '1m', to_timestamp(${DAY0 + DAY + 60}), 'swap', 'complete', 2, 2, 2, 2, 1, 1, 'none', 1)`.execute(
      stack.owner,
    );
    expect(await repair()).toEqual({ swaps: 4, removed: 13, written: 12 });
    const second = await candles();
    expect(second.filter((row) => Number(row.at) < DAY)).toEqual(first);
    expect(second.filter((row) => Number(row.at) >= DAY).map((row) => row.open)).toEqual(['2']);
  });

  it('refuses a range older than the swaps that are kept, without a retry', async () => {
    await expect(repair(DAY0 - 40 * DAY, DAY0 - 39 * DAY)).rejects.toMatchObject({ name: 'UnrecoverableError' });
  });

  it('asks to be tried again while the indexer is far behind the head, or the head is not past the range', async () => {
    await sql`UPDATE network.checkpoints SET cursor_block = 1`.execute(stack.owner);
    await expect(repair()).rejects.toThrow('has not caught up');
    await expect(repair()).rejects.toMatchObject({ name: 'DeferJob', delayMs: 300_000 });
    await sql`UPDATE network.checkpoints SET cursor_block = 1000`.execute(stack.owner);
    await sql`UPDATE network.heads SET latest_time = to_timestamp(${DAY0 + 100})`.execute(stack.owner);
    await expect(repair()).rejects.toThrow('has not caught up');
    // Past the range, but not yet by the time the audit takes to settle it.
    await sql`UPDATE network.heads SET latest_time = to_timestamp(${DAY0 + DAY + 100})`.execute(stack.owner);
    await expect(repair()).rejects.toThrow('has not caught up');
    await sql`UPDATE network.heads SET latest_time = to_timestamp(${NOW})`.execute(stack.owner);
    expect(await repair()).toMatchObject({ swaps: 4 });
  });

  it('gives up waiting once the range is older than the settle time and the longest wait', async () => {
    await sql`UPDATE network.checkpoints SET cursor_block = 1`.execute(stack.owner);
    const { settle_s, max_wait_s } = settingDefaults['worker.candle_repair'];
    const late = (now: number) =>
      repairCandles({
        db: stack.as('worker'),
        pool,
        from: DAY0,
        to: DAY0 + DAY,
        settings: { ...settingDefaults['worker.candle_repair'], swap_days: 30 },
        now,
      });
    await expect(late(DAY0 + DAY + settle_s + max_wait_s)).rejects.toMatchObject({ name: 'DeferJob' });
    await expect(late(DAY0 + DAY + settle_s + max_wait_s + 1)).rejects.toMatchObject({ name: 'UnrecoverableError' });
    await sql`UPDATE network.checkpoints SET cursor_block = 1000`.execute(stack.owner);
  });

  it('refuses a range that holds history or provider candles, which no stored swap backs, and leaves them', async () => {
    const before = await candles();
    for (const [source, basis] of [
      ['history', 'swap'],
      ['provider', 'provider'],
    ] as const) {
      await sql`INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
        VALUES (1, '1h', to_timestamp(${DAY0 + 3600}), to_timestamp(${DAY0 + 7200}), ${basis}, ${source})`.execute(
        stack.owner,
      );
      await expect(repair()).rejects.toMatchObject({ name: 'UnrecoverableError' });
      expect(await candles()).toEqual(before);
      await sql`DELETE FROM market.candle_coverage WHERE source = ${source}`.execute(stack.owner);
    }
    expect(await repair()).toMatchObject({ swaps: 4 });
  });

  it('refuses a range that reaches the current day, which the indexer is writing', async () => {
    await expect(repair(DAY0 + DAY, DAY0 + 3 * DAY)).rejects.toMatchObject({ name: 'UnrecoverableError' });
  });

  it('runs as the handler of the job and reports', async () => {
    const onReport = vi.fn();
    const { handler } = createCandleRepair({
      db: stack.as('worker'),
      settings: () => settingDefaults['worker.candle_repair'],
      now: () => NOW,
      onReport,
    });
    await handler({ pool, from: DAY0, to: DAY0 + DAY }, { signal: new AbortController().signal, attempt: 1 });
    expect(onReport).toHaveBeenCalledWith({ swaps: 4, removed: 12, written: 12 });
  });

  it("takes the pool's candle lock, which a history write of the same pool also takes", async () => {
    const worker = stack.as('worker');
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = worker.transaction().execute(async (trx) => {
      await lockPoolCandles(trx, '1');
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const settled = vi.fn();
    const day = DAY0 + 5 * DAY;
    const running = [
      repair().then(settled, settled),
      writeHistory(worker, {
        poolId: '1',
        from: new Date(day * 1000),
        to: new Date((day + DAY) * 1000),
        candles: [],
      }).then(settled, settled),
    ];
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled).not.toHaveBeenCalled();
    release();
    await Promise.all([holding, ...running]);
    expect(settled).toHaveBeenCalledTimes(2);
    await sql`DELETE FROM market.candle_coverage WHERE source = 'history'`.execute(stack.owner);
  });
});
