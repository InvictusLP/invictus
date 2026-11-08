import type { Header, RawLog } from '@invictus/chains';
import type { Answered, ProviderBars } from '@invictus/providers';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPoolHistory } from '../../src/jobs/pool-history/index.ts';
import type { ChainLogs } from '../../src/jobs/pool-history/logs.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';
import { address, Q96, swapLog, word } from '../fakes/swap-log.ts';

const DAY = 86_400;
const T = 1_793_836_800;
const pool = {
  chain: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'base',
  poolKey: { kind: 'address', value: `0x${'0'.repeat(39)}1` },
} as const;
const NOW = T + 20 * DAY;

// Block n is at time 10 n, so a day is 8640 blocks; swaps sit in blocks of days 3 and 4 before the indexer's day 10.
const header = (number: number): Header => ({
  number,
  hash: word(number),
  parentHash: word(0),
  logsBloom: '0x',
  timestamp: number * 10,
});
const swapBlocks = [(T + 3 * DAY + 100) / 10, (T + 3 * DAY + 5000) / 10, (T + 4 * DAY + 70) / 10];

describe('pool history job', () => {
  let stack: Stack;
  const asked: [number, number][] = [];
  const chain: ChainLogs = {
    head: async () => header((T + 30 * DAY) / 10),
    headerAt: async (n) => header(n),
    logs: async ({ fromBlock, toBlock }) => {
      asked.push([fromBlock, toBlock]);
      const logs: RawLog[] = swapBlocks
        .filter((block) => block >= fromBlock && block <= toBlock)
        .map((block, n) => ({ ...swapLog(block, n, 5n, -7n, BigInt(n + 1) * Q96), address: address(1) }));
      return { logs, headers: new Map(logs.map((log) => [Number(log.blockNumber), header(Number(log.blockNumber))])) };
    },
  };
  const options = (overrides = {}) => ({
    db: stack.as('worker'),
    chain: () => chain,
    settings: () => ({ ...settingDefaults['worker.pool_history'], replay_days: 3 }),
    now: () => NOW,
    onReport: vi.fn(),
    ...overrides,
  });
  const rows = async () =>
    (
      await sql<{ resolution: string; bucket: Date; open: string; close: string; trades: number }>`
        SELECT resolution, bucket, open, close, trades FROM (
          SELECT * FROM market.candles_ltf UNION ALL SELECT * FROM market.candles_htf) c ORDER BY resolution, bucket`.execute(
        stack.owner,
      )
    ).rows;
  const coverage = async () =>
    (
      await sql<{ source: string; days: string }>`
        SELECT source, string_agg(((extract(epoch FROM starts_at) - ${T}) / ${DAY})::int || '-' ||
          ((extract(epoch FROM ends_at) - ${T}) / ${DAY})::int, ',' ORDER BY starts_at) AS days
        FROM market.candle_coverage WHERE resolution = '1d' GROUP BY source ORDER BY source`.execute(stack.owner)
    ).rows;

  beforeAll(async () => {
    stack = await openStack();
    await sql
      .raw(`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
        VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
      INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap'), ('other', 'Other');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
        (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'A'),
        (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'B');
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing, created_on_chain_at)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60,
          to_timestamp(${T}));`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  const run = (overrides = {}) => {
    const opts = options(overrides);
    return createPoolHistory(opts)
      .handler({ pool }, { signal: new AbortController().signal, attempt: 1 })
      .then(() => opts);
  };

  it('waits until the indexer has recorded coverage', async () => {
    const opts = await run();
    expect(opts.onReport).toHaveBeenCalledWith(expect.objectContaining({ idle: 'no coverage yet' }));
    expect(await rows()).toEqual([]);
  });

  it('fills the whole days before the indexer, from the logs, and again changes nothing', async () => {
    await sql
      .raw(`INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
        SELECT 1, r, to_timestamp(${T + 10 * DAY}), to_timestamp(${T + 11 * DAY}), 'swap', 'indexer'
        FROM unnest(ARRAY['1m', '5m', '15m', '30m', '1h', '1d']) r`)
      .execute(stack.owner);
    const first = await run();
    // The indexer starts on day 10, so days 7 to 9 are replayed (three of them), a day at a time.
    expect(first.onReport).toHaveBeenCalledWith({
      days: 3,
      swaps: 0,
      skipped: 0,
      providerSeconds: 604_800,
      providerFilled: 0,
    });
    expect(await coverage()).toEqual([
      { source: 'history', days: '7-10' },
      { source: 'indexer', days: '10-11' },
    ]);
    // A day is 8640 blocks, read 2000 at a time.
    expect(asked).toHaveLength(15);
    const written = await rows();
    const second = await run();
    expect(second.onReport).toHaveBeenCalledWith(expect.objectContaining({ idle: 'nothing to fill' }));
    expect(await rows()).toEqual(written);
    expect(asked).toHaveLength(15);
  });

  it('reads swaps of the days it replays into candles', async () => {
    await sql.raw(`DELETE FROM market.candle_coverage WHERE source = 'history'`).execute(stack.owner);
    const opts = await run({ settings: () => ({ ...settingDefaults['worker.pool_history'], replay_days: 8 }) });
    expect(opts.onReport).toHaveBeenCalledWith(expect.objectContaining({ days: 8, swaps: 3 }));
    const daily = (await rows()).filter((row) => row.resolution === '1d');
    expect(daily.map((row) => [Number((row.bucket as Date).getTime() / 1000 - T) / DAY, row.trades])).toEqual([
      [3, 2],
      [4, 1],
    ]);
  });

  it('stops between days when its signal aborts, keeping the days it finished', async () => {
    await sql.raw(`DELETE FROM market.candle_coverage WHERE source = 'history'`).execute(stack.owner);
    const controller = new AbortController();
    const before = asked.length;
    const stopping: ChainLogs = {
      ...chain,
      logs: async (query) => {
        controller.abort();
        return chain.logs(query);
      },
    };
    await expect(
      createPoolHistory(options({ chain: () => stopping })).handler(
        { pool },
        { signal: controller.signal, attempt: 1 },
      ),
    ).rejects.toThrow('stopped');
    // The first day was read (five pieces) and stored; the second was not started.
    expect(asked.length - before).toBe(5);
    expect(await coverage()).toContainEqual({ source: 'history', days: '7-8' });
  });

  it('is idle for a variant it cannot replay, and fails for a chain it has no endpoint for', async () => {
    const report = vi.fn();
    await createPoolHistory({ ...options(), onReport: report }).handler(
      { pool: { ...pool, variant: 'other' } as never },
      { signal: new AbortController().signal, attempt: 1 },
    );
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ idle: 'not replayable' }));
    await sql.raw(`DELETE FROM market.candle_coverage WHERE source = 'history'`).execute(stack.owner);
    await expect(run({ chain: () => undefined })).rejects.toThrow('no endpoint');
  });
});

describe('pool history from a provider', () => {
  let stack: Stack;
  const chain: ChainLogs = {
    head: async () => header((T + 30 * DAY) / 10),
    headerAt: async (n) => header(n),
    logs: async () => ({ logs: [], headers: new Map() }),
  };
  const bar = (time: number) => ({ time, open: '1', high: '2', low: '0.5', close: '1.5' });
  const calls: { from: number; to: number; resolution: string }[] = [];
  const answer =
    (bars: (query: { from: number; to: number; resolution: string }) => ProviderBars['bars']) =>
    (query: { from: number; to: number; resolution: string }): Promise<Answered<ProviderBars>> => {
      calls.push(query);
      return Promise.resolve({
        reading: { value: { bars: bars(query), unpriced: [] }, source: 'codex', observedAt: NOW },
        cost: 4,
      });
    };
  const spent: number[] = [];
  const budget = (monthCap: number) => ({
    reserve: async (cost: number) => {
      if (spent.reduce((a, b) => a + b, 0) + cost > monthCap) return undefined;
      const index = spent.push(cost) - 1;
      return async (actual: number) => {
        spent[index] = actual;
      };
    },
  });
  const run = async (provider: NonNullable<Parameters<typeof createPoolHistory>[0]['provider']>) => {
    const onReport = vi.fn();
    await createPoolHistory({
      db: stack.as('worker'),
      chain: () => chain,
      settings: () => ({ ...settingDefaults['worker.pool_history'], replay_days: 3, provider_chunk_days: 4 }),
      provider,
      now: () => NOW,
      onReport,
    }).handler({ pool }, { signal: new AbortController().signal, attempt: 1 });
    return onReport;
  };
  const stored = async () =>
    (
      await sql<{ resolution: string; bucket: Date; basis: string; trades: number | null }>`
        SELECT resolution, bucket, basis, trades FROM market.candles_htf WHERE basis = 'provider'
        ORDER BY resolution, bucket`.execute(stack.owner)
    ).rows;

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
          token1_id, fee_kind, fee_ppb, tick_spacing, created_on_chain_at)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60,
          to_timestamp(${T}));
      INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
        SELECT 1, r, to_timestamp(${T + 10 * DAY}), to_timestamp(${T + 11 * DAY}), 'swap', 'indexer'
        FROM unnest(ARRAY['1m', '5m', '15m', '30m', '1h', '1d']) r;`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  it('reads nothing when the budget refuses, and says so', async () => {
    const onReport = await run({ bars: () => answer(() => [bar(T)]), budget: budget(0) });
    expect(calls).toEqual([]);
    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({ providerFilled: 0, providerStopped: 'budget' }));
    expect(await stored()).toEqual([]);
  });

  it('stores the days before the replay window, hourly then daily, in windows, and again changes nothing', async () => {
    const source = answer(({ from, to, resolution }) => [
      bar(from),
      bar(from + (resolution === '60' ? 3600 : DAY)),
      bar(to),
    ]);
    const onReport = await run({ bars: () => source, budget: budget(1_000) });
    // Days 0 to 7 are planned: windows of 4 and 3 days, two resolutions each; a bar at `to` is outside its window.
    expect(calls.map((call) => [call.resolution, (call.from - T) / DAY, (call.to - T) / DAY])).toEqual([
      ['60', 0, 4],
      ['1D', 0, 4],
      ['60', 4, 7],
      ['1D', 4, 7],
    ]);
    expect(onReport).toHaveBeenCalledWith(
      expect.objectContaining({ providerSeconds: 7 * DAY, providerFilled: 7 * DAY }),
    );
    const first = await stored();
    expect(first.map((row) => [row.resolution, (row.bucket.getTime() / 1000 - T) / DAY, row.trades])).toEqual([
      ['1d', 0, null],
      ['1d', 1, null],
      ['1d', 4, null],
      ['1d', 5, null],
      ['1h', 0, null],
      ['1h', 4 / 96, null],
      ['1h', 4, null],
      ['1h', 4 + 4 / 96, null],
    ]);
    expect(spent).toEqual([4, 4, 4, 4]);
    calls.length = 0;
    expect(await run({ bars: () => answer(() => [bar(T)]), budget: budget(1_000) })).toHaveBeenCalledWith(
      expect.objectContaining({ idle: 'nothing to fill' }),
    );
    expect(calls).toEqual([]);
    expect(await stored()).toEqual(first);
  });
});
