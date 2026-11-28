import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  attentionKey,
  budgetKey,
  candleRow,
  coverageRange,
  dueKey,
  formatDueMember,
  JOBS,
  jobIdOf,
  type OutboxEvent,
  observation,
  outboxEvent,
  parseDueMember,
  poolTopicPayload,
  providerBudget,
  providerUsage,
  sessionRevokedChannel,
  tokenPriceTopicPayload,
  topicChannel,
  watermark,
} from './index.ts';

const pool = {
  chain: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'mainnet',
  poolKey: { kind: 'address', value: '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640' },
} as const;
const block = { number: 10, hash: '0xabc' };
const poolEvent: OutboxEvent = {
  type: 'pool.discovered',
  v: 1,
  chain: 'eip155:8453',
  pool,
  block,
  tokens: ['0xa', '0xb'],
};
const ohlc = { open: '1', high: '2', low: '0.5', close: '1.5' };
const candle = {
  interval: '1m',
  time: 60,
  quote: ohlc,
  volume_token0: '1000',
  volume_token1: '2000',
  token0_usd: ohlc,
  token1_usd: ohlc,
  usd_coverage: 'complete',
  basis: 'swap',
  trades: 3,
};

const samples: [string, z.ZodType, unknown][] = [
  ['outbox pool', outboxEvent, poolEvent],
  ['outbox token', outboxEvent, { type: 'token.discovered', v: 1, chain: 'eip155:8453', token: '0xa', block }],
  [
    'outbox token without a block hash',
    outboxEvent,
    {
      type: 'token.discovered',
      v: 1,
      chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      token: 'Mint',
      block: { number: 5 },
    },
  ],
  ['outbox wallet', outboxEvent, { type: 'wallet.added', v: 1, wallet: 'evm:0xabc' }],
  ['candle row', candleRow, candle],
  ['coverage range', coverageRange, { interval: '1m', from: 0, to: 60, basis: 'swap' }],
  ['watermark', watermark, { block: 1, blockTimeMs: 2, flushedAtMs: 3 }],
  ['usage', providerUsage, { provider: 'mobula', day: '2026-10-30', spent: 5 }],
  ['budget', providerBudget, { provider: 'mobula', monthCap: 10_000, dailyShare: 300 }],
  ['pool topic', poolTopicPayload, { writer: 'event', rev: '1', fields: { tick: '5' } }],
  ['token price topic', tokenPriceTopicPayload, { rev: 1, price: { status: 'exact', value: '1.5', observedAt: 1 } }],
  ['observation', observation(watermark), { unavailable: 'no answer' }],
];

describe('internal contracts are strict', () => {
  it.each(samples)('%s parses and refuses an unknown key', (_name, schema, sample) => {
    expect(schema.safeParse(sample).success).toBe(true);
    expect(schema.safeParse({ ...(sample as object), extra: 1 }).success).toBe(false);
  });

  it('refuses a pool event whose chain differs from the pool chain', () => {
    expect(outboxEvent.safeParse({ ...poolEvent, chain: 'eip155:1' }).success).toBe(false);
  });

  it('refuses an extra key inside pool or pool.poolKey', () => {
    expect(outboxEvent.safeParse({ ...poolEvent, pool: { ...pool, extra: 1 } }).success).toBe(false);
    expect(
      outboxEvent.safeParse({ ...poolEvent, pool: { ...pool, poolKey: { ...pool.poolKey, extra: 1 } } }).success,
    ).toBe(false);
    expect(
      JOBS['pool-history'].payload.safeParse({ pool: { ...pool, poolKey: { ...pool.poolKey, extra: 1 } } }).success,
    ).toBe(false);
  });

  it('refuses an unknown event type or version', () => {
    expect(outboxEvent.safeParse({ type: 'pool.removed', v: 1 }).success).toBe(false);
    expect(outboxEvent.safeParse({ ...poolEvent, v: 2 }).success).toBe(false);
  });
});

describe('jobs', () => {
  it.each(Object.entries(JOBS))('%s declares every field', (name, job) => {
    expect(job.queue).toBe(name);
    expect(job.deadLetter).toBe(`${name}.dead`);
    for (const key of ['attempts', 'concurrency', 'timeoutMs'] as const) {
      expect(Number.isInteger(job[key]) && job[key] > 0, `${name}.${key}`).toBe(true);
    }
    expect(job.backoff.delayMs).toBeGreaterThanOrEqual(0);
    expect(['fixed', 'exponential']).toContain(job.backoff.type);
    expect(job.payload).toBeDefined();
    expect(typeof job.jobId).toBe('function');
  });

  it('enrich keys its job by the event', () => {
    expect(JOBS.enrich.jobId({ event: poolEvent as never })).toBe(jobIdOf(poolEvent));
  });
});

describe('jobIdOf', () => {
  it('is equal for the same event with keys in another order', () => {
    const reordered = {
      tokens: ['0xa', '0xb'],
      block: { hash: '0xabc', number: 10 },
      pool: {
        poolKey: { value: pool.poolKey.value, kind: 'address' },
        deployment: 'mainnet',
        variant: 'v3',
        protocol: 'uniswap',
        chain: pool.chain,
      },
      chain: 'eip155:8453',
      v: 1,
      type: 'pool.discovered',
    } as OutboxEvent;
    expect(jobIdOf(reordered)).toBe(jobIdOf(poolEvent));
    expect(jobIdOf(poolEvent)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs for another version or another subject', () => {
    expect(jobIdOf({ ...poolEvent, v: 2 } as never)).not.toBe(jobIdOf(poolEvent));
    expect(jobIdOf({ type: 'wallet.added', v: 1, wallet: 'evm:0xabc' })).not.toBe(
      jobIdOf({ type: 'wallet.added', v: 1, wallet: 'evm:0xabd' }),
    );
  });

  it('is the same however the block is reported', () => {
    expect(jobIdOf({ ...poolEvent, block: { number: 99, hash: '0xdef' } } as OutboxEvent)).toBe(jobIdOf(poolEvent));
  });
});

describe('candles', () => {
  it('refuses a USD value where usd_coverage is none', () => {
    expect(candleRow.safeParse({ ...candle, usd_coverage: 'none' }).success).toBe(false);
    expect(candleRow.safeParse({ ...candle, usd_coverage: 'none', token0_usd: null, token1_usd: null }).success).toBe(
      true,
    );
  });

  it('refuses complete USD coverage with a missing side', () => {
    expect(candleRow.safeParse({ ...candle, token1_usd: null }).success).toBe(false);
  });

  it('refuses an empty coverage range', () => {
    expect(coverageRange.safeParse({ interval: '1m', from: 60, to: 60, basis: 'swap' }).success).toBe(false);
  });
});

describe('due queue and keys', () => {
  it('round-trips a member and refuses a malformed one', () => {
    const member = { pool: 'p1', group: 'depth' } as const;
    expect(parseDueMember(formatDueMember(member))).toEqual(member);
    expect(() => parseDueMember('p1|depth|x')).toThrow();
    expect(() => parseDueMember('p1|nope')).toThrow();
  });

  it('prefixes every key and channel with the env', () => {
    expect(dueKey('staging', 'eip155:8453')).toBe('staging:due:eip155:8453');
    expect(attentionKey('local', 'hot', 'eip155:1')).toBe('local:att:hot:eip155:1');
    expect(budgetKey('production', 'mobula', '2026-10-30')).toBe('production:budget:mobula:2026-10-30');
    expect(topicChannel('local', 'pool/x')).toBe('local:t:pool/x');
    expect(sessionRevokedChannel('staging')).toBe('staging:session:revoked');
  });

  it('refuses a day that is not on the calendar', () => {
    expect(providerUsage.safeParse({ provider: 'mobula', day: '2026-02-30', spent: 1 }).success).toBe(false);
    expect(providerUsage.safeParse({ provider: 'mobula', day: '2028-02-29', spent: 1 }).success).toBe(true);
  });

  it('refuses a budget daily share over the month cap', () => {
    expect(providerBudget.safeParse({ provider: 'mobula', monthCap: 10, dailyShare: 11 }).success).toBe(false);
  });
});
