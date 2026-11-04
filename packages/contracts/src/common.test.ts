import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  caip2,
  chainSlug,
  decimal,
  measured,
  poolIdentitySchema,
  publicId,
  signedUnits,
  tokenAmountSchema,
  units,
  unixSeconds,
  usd,
  walletRef,
} from './common.ts';
import { problemSchema, walletBusyProblemSchema } from './errors.ts';
import { referralCode, username } from './private/handles.ts';

const usdc = {
  chain: 'base',
  address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  symbol: 'USDC',
  name: 'USD Coin',
  logo: null,
  decimals: 6,
};

describe('measured()', () => {
  it('carries a value in exact, stale and provisional', () => {
    expect(usd.parse({ status: 'exact', value: '1.25', observedAt: 1 })).toEqual({
      status: 'exact',
      value: '1.25',
      observedAt: 1,
    });
    expect(usd.safeParse({ status: 'stale', value: '1', observedAt: 1 }).success).toBe(true);
    expect(usd.safeParse({ status: 'provisional', value: '1', observedAt: 1, source: 'pool' }).success).toBe(true);
    expect(usd.safeParse({ status: 'provisional', value: '1', observedAt: 1 }).success).toBe(false);
  });

  it('refuses a number in unavailable, in any form', () => {
    expect(usd.safeParse({ status: 'unavailable', reason: 'no price route' }).success).toBe(true);
    for (const value of ['0', 0, null, '12.5'])
      expect(usd.safeParse({ status: 'unavailable', reason: 'no price route', value }).success).toBe(false);
    expect(usd.safeParse({ status: 'unavailable', reason: '' }).success).toBe(false);
  });

  it('needs both values of a dispute, each with a different source', () => {
    const one = { value: '1.00', source: 'pool' };
    const other = { value: '1.10', source: 'aggregator' };
    expect(usd.safeParse({ status: 'disputed', values: [one, other], observedAt: 1 }).success).toBe(true);
    expect(usd.safeParse({ status: 'disputed', values: [one], observedAt: 1 }).success).toBe(false);
    expect(usd.safeParse({ status: 'disputed', value: '1', observedAt: 1 }).success).toBe(false);
    expect(usd.safeParse({ status: 'disputed', values: [one, one], observedAt: 1 }).success).toBe(false);
  });

  it('refuses the states the web prototype used', () => {
    expect(usd.safeParse({ status: 'ok', value: '1', observedAt: 1 }).success).toBe(false);
    expect(usd.safeParse({ status: 'unknown' }).success).toBe(false);
  });

  it('checks the value with the schema it wraps', () => {
    const amount = measured(units);
    expect(amount.safeParse({ status: 'exact', value: '1500000', observedAt: 1 }).success).toBe(true);
    expect(amount.safeParse({ status: 'exact', value: '1.5', observedAt: 1 }).success).toBe(false);
  });
});

describe('numbers on the wire', () => {
  it('reads token amounts as base-unit integer strings', () => {
    for (const ok of ['0', '1500000', (2n ** 256n - 1n).toString()]) expect(units.safeParse(ok).success).toBe(true);
    for (const bad of ['1.5', '-1', '01', '', 1500000, (2n ** 256n).toString()])
      expect(units.safeParse(bad).success).toBe(false);
  });

  it('keeps prices, USD and percents as decimal text', () => {
    expect(decimal.safeParse('-0.0005').success).toBe(true);
    expect(decimal.safeParse(1.5).success).toBe(false);
    expect(decimal.safeParse('1e-7').success).toBe(false);
  });

  it('carries the token decimals beside an amount', () => {
    const amount = { token: usdc, units: '1500000', valueUsd: { status: 'exact', value: '1.5', observedAt: 1 } };
    expect(tokenAmountSchema.parse(amount).token.decimals).toBe(6);
    const { decimals: _, ...withoutDecimals } = usdc;
    expect(tokenAmountSchema.safeParse({ ...amount, token: withoutDecimals }).success).toBe(false);
    expect(tokenAmountSchema.safeParse({ ...amount, units: '1.5' }).success).toBe(false);
  });

  it('takes a logo only as a content id on the CDN, never an address', () => {
    const valueUsd = { status: 'unavailable', reason: 'x' };
    const ok = { ...usdc, logo: 'a'.repeat(64) };
    expect(tokenAmountSchema.safeParse({ token: ok, units: '1', valueUsd }).success).toBe(true);
    for (const logo of ['javascript:alert(1)', 'https://evil.example/logo.svg', 'A'.repeat(64), 'a'.repeat(63)])
      expect(tokenAmountSchema.safeParse({ token: { ...usdc, logo }, units: '1', valueUsd }).success).toBe(false);
  });
});

describe('identities and problems', () => {
  it('refuses a pool that is not a valid identity', () => {
    const pool = {
      chain: 'ethereum',
      protocol: 'uniswap',
      variant: 'v3',
      deployment: 'mainnet',
      poolKey: { kind: 'address', value: '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640' },
    };
    expect(poolIdentitySchema.safeParse(pool).success).toBe(true);
    expect(poolIdentitySchema.safeParse({ ...pool, poolKey: { kind: 'account', value: 'x' } }).success).toBe(false);
  });

  it('answers errors as problem details with a code', () => {
    const problem = { type: 'about:blank', title: 'Too many requests', status: 429, code: 'rate_limited' };
    expect(problemSchema.safeParse({ ...problem, retryAfterSeconds: 5 }).success).toBe(true);
    expect(problemSchema.safeParse({ error: { code: 'x', message: 'y' } }).success).toBe(false);
  });

  it('requires HTTP 409 for wallet_busy problems', () => {
    const problem = {
      type: 'about:blank',
      title: 'Wallet busy',
      status: 409,
      code: 'wallet_busy',
      operationId: 'op_12345678',
      wallet: 'evm:0xabc',
      chain: 'ethereum',
    };
    expect(walletBusyProblemSchema.safeParse(problem).success).toBe(true);
    for (const status of [400, 404, 429, 500, 503, 599]) {
      expect(problemSchema.safeParse({ ...problem, status }).success).toBe(true);
      expect(walletBusyProblemSchema.safeParse({ ...problem, status }).success).toBe(false);
    }
  });

  it('accepts absolute and relative URI references for a problem instance', () => {
    const problem = { type: 'about:blank', title: 'Too many requests', status: 429, code: 'rate_limited' };
    for (const instance of [
      undefined,
      '',
      'https://example.com/problems/123',
      'urn:problem:123',
      '/problems/123',
      'problems/123',
      '../problems/123',
      '//example.com/problems/123',
      '?request=123',
      '#request-123',
      '/problems/request%20123?detail=a/b?c#occurrence',
      'https://user:pass@[::1]:443/problems/123',
      'http://[::ffff:192.0.2.1]/123',
      'http://[v1.example:address]/123',
    ]) {
      expect(problemSchema.safeParse({ ...problem, instance }).success, String(instance)).toBe(true);
    }
  });

  it('rejects invalid URI references for a problem instance', () => {
    const problem = { type: 'about:blank', title: 'Too many requests', status: 429, code: 'rate_limited' };
    for (const instance of [
      'not a uri reference',
      '/problems/123\n',
      '/problems/\t123',
      '/problems/\\123',
      '/problems/%',
      '/problems/%GG',
      '/problems/[123]',
      '/problems/é',
      '1invalid:scheme',
      'https://example.com:port/123',
      'http://[invalid]/123',
      'http://[1:2:3]/123',
      'http://[::ffff:192.0.2.999]/123',
      '/problems/123#one#two',
      `/${'x'.repeat(200)}`,
    ]) {
      expect(problemSchema.safeParse({ ...problem, instance }).success, instance).toBe(false);
    }
  });
});

describe('examples', () => {
  // An example in the document is one an agent may copy: each must pass its own schema.
  it.each(
    Object.entries({
      caip2,
      chainSlug,
      decimal,
      publicId,
      referralCode,
      signedUnits,
      units,
      unixSeconds,
      username,
      walletRef,
    }),
  )('%s', (_, schema: z.ZodType) => {
    const examples = (schema.meta()?.examples ?? []) as unknown[];
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) expect(schema.safeParse(example).success, String(example)).toBe(true);
  });
});
