import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { codexBars, codexNetwork, codexToken, codexTraders } from './codex.ts';

const WETH = '0x4200000000000000000000000000000000000006';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const query = {
  chain: 'eip155:8453',
  pool: '0xb4cb800910b228ed3d0834cf79d697127bbb00e5',
  token0: WETH,
  token1: USDC,
  from: 1794060000,
  to: 1794081600,
  resolution: '60',
};
const recorded = fixture('codex-pair-bars-base');
const swappedAnswer = recorded.replace(WETH, 'TMP').replace(USDC, WETH).replace('TMP', USDC);

/** A guarded fetch that answers its calls in turn with the bodies given and records each request body. */
const turns = (...bodies: string[]) => {
  const sent: string[] = [];
  const deps = {
    now: () => 1,
    fetch: async (_url: string, options: { body?: string }) => {
      sent.push(options.body ?? '');
      const body = bodies[Math.min(sent.length, bodies.length) - 1] ?? '';
      return { status: 200, retryAfterS: undefined, body: new TextEncoder().encode(body) };
    },
  };
  return { deps: deps as never, sent };
};
const side = (body: string): string => /quoteToken: (token[01])/.exec(JSON.parse(body).query)?.[1] ?? '';

describe('codexBars', () => {
  it('reads recorded bars as exact decimal text in the pool’s orientation, with the cost the answer reports', async () => {
    const { reading, cost } = await codexBars(fakeDeps({ body: recorded }), 'k', query);
    expect(cost).toBe(14);
    if (!('value' in reading)) throw new Error('expected bars');
    expect(reading.source).toBe('codex');
    expect(reading.value.unpriced).toEqual([]);
    expect(reading.value.bars).toHaveLength(6);
    expect(reading.value.bars[0]).toEqual({
      time: 1794060000,
      open: '2243.16883103',
      high: '2245.67744775',
      low: '2242.01148393',
      close: expect.stringMatching(/^2\d{3}\./),
    });
  });

  it('takes the address match from the answer, in either case of an EVM address', async () => {
    const upper = recorded.replace(USDC, USDC.toUpperCase().replace('0X', '0x'));
    const { reading } = await codexBars(fakeDeps({ body: upper }), 'k', query);
    expect('value' in reading).toBe(true);
  });

  it('asks again for the other token when the provider orders the pool’s tokens the other way', async () => {
    const other = swappedAnswer.replace('2243.16883103', '0.000445');
    const { deps, sent } = turns(swappedAnswer, other);
    const { reading, cost } = await codexBars(deps, 'k', query);
    expect(sent.map(side)).toEqual(['token0', 'token1']);
    expect(cost).toBe(28);
    if (!('value' in reading)) throw new Error('expected bars');
    expect(reading.value.bars[0]?.open).toBe('0.000445');
  });

  it('refuses an answer whose tokens are not the pool’s, and one that flips order between calls', async () => {
    const stranger = recorded.replace(WETH, '0x0000000000000000000000000000000000000001');
    expect((await codexBars(fakeDeps({ body: stranger }), 'k', query)).reading).toEqual({
      unavailable: 'provider tokens are not the pool’s',
    });
    expect((await codexBars(turns(swappedAnswer, recorded).deps, 'k', query)).reading).toEqual({
      unavailable: 'provider changed the order of the pool’s tokens',
    });
  });

  it('is unavailable for a pool the provider does not know', async () => {
    const { reading } = await codexBars(fakeDeps({ body: fixture('codex-pair-bars-unknown') }), 'k', query);
    expect(reading).toEqual({ unavailable: 'provider does not know the pool' });
  });

  it('lists a bar with no price as unpriced and never writes it as zero', async () => {
    const body = JSON.parse(recorded);
    body.data.getBars = { t: ['1', '2'], o: [null, '1.5'], h: [null, '2'], l: [null, '1'], c: [null, '1.5'] };
    const { reading } = await codexBars(fakeDeps({ body: JSON.stringify(body) }), 'k', query);
    if (!('value' in reading)) throw new Error('expected a reading');
    expect(reading.value.unpriced).toEqual([1]);
    expect(reading.value.bars).toEqual([{ time: 2, open: '1.5', high: '2', low: '1', close: '1.5' }]);
  });

  it('sends the key only in the Authorization header, with the pool and network in variables', async () => {
    let seen: { headers?: Readonly<Record<string, string>>; body?: string; url: string } | undefined;
    const deps = {
      now: () => 1,
      fetch: async (url: string, options: { headers?: Readonly<Record<string, string>>; body?: string }) => {
        seen = { url, ...options };
        return { status: 200, retryAfterS: undefined, body: new TextEncoder().encode(recorded) };
      },
    };
    await codexBars(deps as never, 'secret-key', query);
    expect(seen?.url).toBe('https://graph.codex.io/graphql');
    expect(seen?.headers?.authorization).toBe('secret-key');
    expect(seen?.body).not.toContain('secret-key');
    expect(JSON.parse(seen?.body ?? '{}').variables).toEqual({
      symbol: `${query.pool}:8453`,
      pair: `${query.pool}:8453`,
      from: query.from,
      to: query.to,
      resolution: '60',
    });
  });

  it('expands a price written with an exponent exactly', async () => {
    const body = JSON.parse(recorded);
    const text = '{"t":["1"],"o":[1.5e-7],"h":[2e21],"l":[0.000001],"c":[12.5]}';
    const raw = JSON.stringify(body).replace(/"getBars":\{.*?\}(?=,"usageData")/, `"getBars":${text}`);
    const { reading } = await codexBars(fakeDeps({ body: raw }), 'k', query);
    if (!('value' in reading)) throw new Error('expected a reading');
    expect(reading.value.bars[0]).toEqual({
      time: 1,
      open: '0.00000015',
      high: '2000000000000000000000',
      low: '0.000001',
      close: '12.5',
    });
  });

  it('charges a fixed cost when the answer reports none, and is unavailable for a null, a failure or a wrong shape', async () => {
    const none = JSON.parse(recorded);
    none.data.getBars = null;
    none.data.usageData = null;
    expect(await codexBars(fakeDeps({ body: JSON.stringify(none) }), 'k', query)).toEqual({
      reading: { unavailable: 'provider has no bars for the pool' },
      cost: 5,
    });
    expect((await codexBars(fakeDeps({ status: 429 }), 'k', query)).reading).toEqual({ unavailable: 'rate limited' });
    expect((await codexBars(fakeDeps({ body: '{"data":{}}' }), 'k', query)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
    const ragged = JSON.parse(recorded);
    ragged.data.getBars = { t: ['1', '2'], o: ['1'], h: ['1'], l: ['1'], c: ['1'] };
    expect((await codexBars(fakeDeps({ body: JSON.stringify(ragged) }), 'k', query)).reading).toEqual({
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
          const body = recorded.replace(
            /"getBars":\s*\{[^}]*\}/,
            `"getBars":{"t":[1],"o":[${written}],"h":[${written}],"l":[${written}],"c":[${written}]}`,
          );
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

describe('codexTraders', () => {
  const asked = { chain: 'eip155:8453', pool: query.pool, timestamp: 1794106800 };

  it('reads the unique buyers and sellers of a day apart, claiming no total', async () => {
    const { reading, cost } = await codexTraders(fakeDeps({ body: fixture('codex-pair-stats-base') }), 'k', asked);
    expect(cost).toBe(10);
    expect(reading).toEqual({
      value: { buyers: 3607, sellers: 5472, start: 1794020400, end: 1794106801 },
      source: 'codex',
      observedAt: 1_793_000_000,
    });
  });

  it('sends the pool and network as variables and the key in the header only', async () => {
    let seen: { headers?: Readonly<Record<string, string>>; body?: string } | undefined;
    const deps = {
      now: () => 1,
      fetch: async (_url: string, options: { headers?: Readonly<Record<string, string>>; body?: string }) => {
        seen = options;
        return {
          status: 200,
          retryAfterS: undefined,
          body: new TextEncoder().encode(fixture('codex-pair-stats-base')),
        };
      },
    };
    await codexTraders(deps as never, 'secret-key', asked);
    expect(seen?.headers?.authorization).toBe('secret-key');
    expect(seen?.body).not.toContain('secret-key');
    expect(JSON.parse(seen?.body ?? '{}').variables).toEqual({
      pair: query.pool,
      network: 8453,
      timestamp: 1794106800,
    });
  });

  it('is unavailable for no stats, a failure, a wrong shape or a chain it does not serve', async () => {
    const none = JSON.stringify({ data: { getDetailedPairStats: null, usageData: null } });
    expect((await codexTraders(fakeDeps({ body: none }), 'k', asked)).reading).toEqual({
      unavailable: 'provider has no figures for the pool',
    });
    expect((await codexTraders(fakeDeps({ status: 500 }), 'k', asked)).reading).toEqual({ unavailable: 'status 500' });
    expect(
      (
        await codexTraders(
          fakeDeps({ body: '{"data":{"getDetailedPairStats":{"stats_day1":{"start":"x"}}}}' }),
          'k',
          asked,
        )
      ).reading,
    ).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
    expect((await codexTraders(fakeDeps({ body: '{}' }), 'k', { ...asked, chain: 'cosmos:hub' })).cost).toBe(0);
  });
});

describe('codexToken', () => {
  const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const MINT = 'DHxM6TfgiWJXLZd5B4UMXoCWQ7nRGfP8teFd3b4wpump';

  it('reads the recorded Base token, matching its address in either case, with the cost the answer reports', async () => {
    const { reading, cost } = await codexToken(fakeDeps({ body: fixture('codex-token-base') }), 'k', {
      chain: 'eip155:8453',
      address: BASE_USDC,
    });
    expect(cost).toBeCloseTo(4.0044);
    expect(reading).toMatchObject({
      value: { name: 'USDC', symbol: 'USDC', decimals: 6, createdAt: 1692383789 },
      source: 'codex',
    });
    expect(reading).toMatchObject({
      value: { imageUrl: expect.stringMatching(/^https:\/\/token-media\.defined\.fi\//) },
    });
    expect(reading).not.toHaveProperty('value.launchpad');
  });

  it('reads the launchpad and creation time of a recorded Solana token, the mint exactly', async () => {
    const { reading } = await codexToken(fakeDeps({ body: fixture('codex-token-solana') }), 'k', {
      chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      address: MINT,
    });
    expect(reading).toMatchObject({
      value: {
        symbol: 'XCADE',
        createdAt: 1792190467,
        launchpad: 'Pump.fun',
        description: 'Launched on discord.gg/uxento',
      },
    });
  });

  it('asks the provider through the key header and variables only, once', async () => {
    const { deps, sent } = turns(fixture('codex-token-base'));
    await codexToken(deps, 'secret-key', { chain: 'eip155:8453', address: BASE_USDC });
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('secret-key');
    expect(JSON.parse(sent[0] ?? '{}').variables).toEqual({ address: BASE_USDC, network: 8453 });
  });

  it('is unavailable, with a reason, for an unknown token, another token, an unserved chain and a bad shape', async () => {
    const ask = { chain: 'eip155:8453', address: BASE_USDC };
    expect((await codexToken(fakeDeps({ body: fixture('codex-token-unknown') }), 'k', ask)).reading).toEqual({
      unavailable: 'provider does not know the token',
    });
    expect(
      (
        await codexToken(fakeDeps({ body: fixture('codex-token-base') }), 'k', {
          ...ask,
          address: `0x${'1'.repeat(40)}`,
        })
      ).reading,
    ).toEqual({
      unavailable: 'provider answered another token',
    });
    const none = await codexToken(fakeDeps({ body: '{}' }), 'k', { chain: 'eip155:999999999999', address: BASE_USDC });
    expect(none).toEqual({ reading: { unavailable: 'chain is not one the provider serves' }, cost: 0 });
    expect((await codexToken(fakeDeps({ body: '{"data":{"token":{"name":1}}}' }), 'k', ask)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
  });
});
