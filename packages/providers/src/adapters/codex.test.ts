import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { codexBars, codexNetwork } from './codex.ts';

const query = {
  chain: 'eip155:8453',
  pool: '0xb4cb800910b228ed3d0834cf79d697127bbb00e5',
  from: 1794060000,
  to: 1794081600,
  resolution: '60',
};

describe('codexBars', () => {
  it('reads recorded bars as exact decimal text with the cost the answer reports', async () => {
    const { reading, cost } = await codexBars(fakeDeps({ body: fixture('codex-get-bars-base') }), 'k', query);
    expect(cost).toBe(4);
    if (!('value' in reading)) throw new Error('expected bars');
    expect(reading.source).toBe('codex');
    expect(reading.value.unpriced).toEqual([]);
    expect(reading.value.bars).toHaveLength(6);
    expect(reading.value.bars[0]).toEqual({
      time: 1794060000,
      open: '2242.68410468',
      high: '2245.20585549',
      low: '2241.4898127',
      close: '2244.08117231',
      volumeUsd: '39753.6556731',
    });
  });

  it('lists a bar with no price as unpriced and never writes it as zero', async () => {
    const { reading } = await codexBars(fakeDeps({ body: fixture('codex-get-bars-unknown') }), 'k', query);
    if (!('value' in reading)) throw new Error('expected a reading');
    expect(reading.value.bars).toEqual([]);
    expect(reading.value.unpriced).toHaveLength(6);
  });

  it('sends the key only in the Authorization header, with the pool and network in variables', async () => {
    let seen: { headers?: Readonly<Record<string, string>>; body?: string; url: string } | undefined;
    const deps = {
      now: () => 1,
      fetch: async (url: string, options: { headers?: Readonly<Record<string, string>>; body?: string }) => {
        seen = { url, ...options };
        return { status: 200, retryAfterS: undefined, body: new TextEncoder().encode(fixture('codex-get-bars-base')) };
      },
    };
    await codexBars(deps as never, 'secret-key', query);
    expect(seen?.url).toBe('https://graph.codex.io/graphql');
    expect(seen?.headers?.authorization).toBe('secret-key');
    expect(seen?.body).not.toContain('secret-key');
    expect(JSON.parse(seen?.body ?? '{}').variables).toEqual({
      symbol: `${query.pool}:8453`,
      from: query.from,
      to: query.to,
      resolution: '60',
    });
  });

  it('expands a price written with an exponent exactly', async () => {
    const body = JSON.stringify({
      data: {
        getBars: { t: [1], o: [1.5e-7], h: [2e21], l: [0.000001], c: [12.5], volume: ['0'] },
        usageData: { total: { computeUnits: '4000000' } },
      },
    });
    const { reading } = await codexBars(fakeDeps({ body }), 'k', query);
    if (!('value' in reading)) throw new Error('expected a reading');
    expect(reading.value.bars[0]).toMatchObject({
      open: '0.00000015',
      high: '2000000000000000000000',
      low: '0.000001',
      close: '12.5',
    });
  });

  it('charges a fixed cost when the answer reports none, and is unavailable for a null, a failure or a wrong shape', async () => {
    const none = JSON.stringify({ data: { getBars: null, usageData: null } });
    expect(await codexBars(fakeDeps({ body: none }), 'k', query)).toEqual({
      reading: { unavailable: 'provider has no bars for the pool' },
      cost: 5,
    });
    expect((await codexBars(fakeDeps({ status: 429 }), 'k', query)).reading).toEqual({ unavailable: 'rate limited' });
    expect((await codexBars(fakeDeps({ body: '{"data":{}}' }), 'k', query)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
    const ragged = JSON.stringify({
      data: { getBars: { t: [1, 2], o: [1], h: [1], l: [1], c: [1], volume: ['1'] }, usageData: null },
    });
    expect((await codexBars(fakeDeps({ body: ragged }), 'k', query)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
  });

  it('does not call for a chain the provider does not serve', async () => {
    const deps = fakeDeps({ body: '{}' });
    expect(await codexBars(deps, 'k', { ...query, chain: 'cosmos:hub' })).toEqual({
      reading: { unavailable: 'chain is not one the provider serves' },
      cost: 0,
    });
    expect(deps.urls).toEqual([]);
  });
});

describe('codexNetwork', () => {
  it('is the chain id for an EVM chain and Codex’s own id for Solana', () => {
    expect(codexNetwork('eip155:4663')).toBe('4663');
    expect(codexNetwork('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')).toBe('1399811149');
    expect(codexNetwork('eip155:abc')).toBeUndefined();
  });
});

describe('a price written with an exponent', () => {
  it('equals the exact decimal a BigInt calculation gives, for any mantissa and exponent', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.integer({ min: -20, max: 25 }),
        async (mantissa, exponent) => {
          const written = `${mantissa}e${exponent}`;
          const body = `{"data":{"getBars":{"t":[1],"o":[${written}],"h":[${written}],"l":[${written}],"c":[${written}],"volume":["0"]},"usageData":null}}`;
          const { reading } = await codexBars(fakeDeps({ body }), 'k', query);
          if (!('value' in reading)) throw new Error('expected a reading');
          // Oracle: mantissa * 10^exponent as an exact decimal.
          const digits = mantissa.toString();
          const expected =
            exponent >= 0
              ? `${digits}${'0'.repeat(exponent)}`
              : digits.length > -exponent
                ? `${digits.slice(0, exponent)}.${digits.slice(exponent)}`.replace(/\.?0+$/, (zeros) =>
                    zeros.startsWith('.') ? '' : zeros,
                  )
                : `0.${'0'.repeat(-exponent - digits.length)}${digits}`;
          const plain = expected.includes('.') ? expected.replace(/0+$/, '').replace(/\.$/, '') : expected;
          expect(reading.value.bars[0]?.open).toBe(plain);
        },
      ),
    );
  });
});
