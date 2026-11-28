import type { SwapQuoteQuery } from '@invictus/contracts';
import { amountOut, meteora, quoteSwap, raydium } from '@invictus/protocols';
import { meteoraDammSwaps, raydiumClmmSwaps, raydiumCpmm } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { NoQuote, type SwapQuoteRow, swapQuote } from './swap-quote.ts';

const Q96 = 1n << 96n;
const NOW = 1_000_000;
const POINTS = [
  { tick: -60_000, net: '1000000000000000000' },
  { tick: 60_000, net: '-1000000000000000000' },
];
const row: SwapQuoteRow = {
  family: 'tick',
  curve: null,
  caip2: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  fee_ppb: '3000000',
  sqrt_price: Q96.toString(),
  tick: 0,
  liquidity: '1000000000000000000',
  reserve0: null,
  reserve1: null,
  state_block: null,
  extra: {},
  state_at: String(NOW - 2),
  base_is_token0: true,
  depth_state: 'exact',
  depth_reason: null,
  grid: 'ticks',
  points: POINTS,
  base_address: Buffer.alloc(20, 1),
  base_symbol: 'AAA',
  base_name: 'Token A',
  base_logo: null,
  base_decimals: 18,
  base_trust: 'trusted',
  base_category: 'mid',
  base_price: '2',
  base_price_state: 'exact',
  base_price_reason: null,
  base_price_at: String(NOW - 1),
  quote_address: Buffer.alloc(20, 2),
  quote_symbol: 'BBB',
  quote_name: 'Token B',
  quote_logo: null,
  quote_decimals: 18,
  quote_trust: 'unknown',
  quote_price: null,
  quote_price_state: null,
  quote_price_reason: 'no price yet',
  quote_price_at: null,
};
const query: SwapQuoteQuery = {
  sell: 'base',
  counter: 'quote',
  amount: '1000000000000000',
  slippage: 'auto',
  speed: 'standard',
} as const;
const settings = {
  fresh: { now: NOW, staleAfter: 60 },
  places: 8,
  autoSlippagePercent: { pegged: '0.1', high: '0.5', mid: '1', low: '2', micro: '5', fresh: '5' },
  ttlSeconds: 5,
};
const quote = (over: Partial<SwapQuoteRow> = {}, q: Partial<SwapQuoteQuery> = {}) =>
  swapQuote({ ...row, ...over }, { ...query, ...q }, ['pool'], settings);

describe('swapQuote', () => {
  it('gives the pool math to the wei, at the category slippage', () => {
    const oracle = quoteSwap(
      { sqrtPrice: Q96, tick: 0, liquidity: 10n ** 18n },
      POINTS.map((p) => ({ tick: p.tick, liquidityNet: BigInt(p.net) })),
      3000,
      true,
      10n ** 15n,
      4295128740n,
    );
    const answer = quote();
    expect(answer.receives.units).toBe(oracle.amountOut.toString());
    expect(answer.pays.units).toBe('1000000000000000');
    expect(answer.minimum).toBe(((oracle.amountOut * 99n) / 100n).toString());
    expect(answer).toMatchObject({ slippagePercent: '1', slippageAuto: true, category: 'mid', routes: 1 });
    expect(answer.unverified).toEqual(['receives']);
    expect(answer.expiresAt).toBe(NOW + 5);
    expect(answer.asOf).toBe(NOW - 2);
  });

  it('values what has a price and leaves the rest unavailable with a reason', () => {
    const answer = quote();
    expect(answer.pays.valueUsd).toMatchObject({ status: 'exact', value: '0.00200000' });
    expect(answer.receives.valueUsd).toMatchObject({ status: 'unavailable', reason: 'no price yet' });
    expect(answer.fees.networkUsd.status).toBe('unavailable');
    expect(answer.fees.swapFeePercent).toBe('0.3000');
  });

  it('keeps an explicit slippage and sells the quote side the other way round', () => {
    const answer = quote({ base_is_token0: false }, { sell: 'quote', slippage: '0.5' });
    expect(answer).toMatchObject({ slippagePercent: '0.5', slippageAuto: false });
    expect(answer.pays.token.symbol).toBe('BBB');
    expect(BigInt(answer.minimum)).toBeLessThan(BigInt(answer.receives.units));
  });

  it('measures impact in the seller price orientation in both directions', () => {
    // At price 1 with liquidity 1e18, 0.1 tokens less the 0.3% fee moves the
    // seller's price to 1 / 1.0997² in either direction.
    for (const sell of ['base', 'quote'] as const) {
      expect(quote({}, { sell, amount: '100000000000000000' }).priceImpactPercent).toEqual({
        status: 'exact',
        value: '17.3102',
        observedAt: NOW - 2,
      });
    }
  });

  it('classifies empty liquidity as a data error and a tiny input as a request error', () => {
    expect(() => quote({ points: [], liquidity: '0' })).toThrow(
      expect.objectContaining({ kind: 'data', message: expect.stringContaining('liquidity') }),
    );
    expect(() => quote({}, { amount: '1' })).toThrow(
      expect.objectContaining({ kind: 'request', message: expect.stringContaining('too small') }),
    );
  });

  it('refuses what it cannot vouch for', () => {
    const request = (q: Partial<SwapQuoteQuery>) => () => quote({}, q);
    expect(request({ pay: 'native' })).toThrow(NoQuote);
    expect(request({ counter: 'native' })).toThrow(NoQuote);
    expect(request({ amount: '0' })).toThrow('above zero');
    expect(request({ amount: '1' })).toThrow('too small');
    expect(() => quote({ family: 'bin' })).toThrow('no tick grid');
    expect(() =>
      quote({ caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', protocol: 'meteora', variant: 'dlmm' }),
    ).toThrow('Solana pools');
    expect(() => quote({ base_category: null })).toThrow('category');
    expect(() => quote({ state_at: null })).toThrow('state');
    expect(() => quote({ depth_state: 'unavailable', depth_reason: 'too-many-points' })).toThrow('too-many-points');
    expect(() => quote({ fee_ppb: '3000500' })).toThrow('fee');
    expect(() => quote({}, { amount: (10n ** 30n).toString() })).toThrow('liquidity');
    expect(() => swapQuote(row, query, ['jupiter'], settings)).toThrow('pool source');
  });

  describe('a constant-product pool', () => {
    const reserve = {
      family: 'reserve',
      depth_state: null,
      grid: null,
      points: null,
      sqrt_price: null,
      tick: null,
      liquidity: null,
    };
    const pool = { ...reserve, reserve0: (10n ** 21n).toString(), reserve1: (4n * 10n ** 21n).toString() };

    it("gives the pair's own getAmountOut to the wei, selling either token", () => {
      expect(quote(pool, { amount: '1000000000000000000' }).receives.units).toBe(
        amountOut(10n ** 18n, 10n ** 21n, 4n * 10n ** 21n, 3_000_000n).toString(),
      );
      const reversed = quote(pool, { sell: 'quote', amount: '1000000000000000000' });
      expect(reversed.receives.units).toBe(amountOut(10n ** 18n, 4n * 10n ** 21n, 10n ** 21n, 3_000_000n).toString());
      expect(reversed.pays.token.symbol).toBe('BBB');
    });

    it('swaps against token1 first when the pool price base is token1', () => {
      const answer = quote({ ...pool, base_is_token0: false }, { amount: '1000000000000000000' });
      expect(answer.receives.units).toBe(amountOut(10n ** 18n, 4n * 10n ** 21n, 10n ** 21n, 3_000_000n).toString());
    });

    it('measures the impact as the spot price moving once the input less the fee is in', () => {
      // Equal reserves, an input of the whole reserve: the spot price goes from 1 to about 0.2508.
      const even = { ...reserve, reserve0: (10n ** 21n).toString(), reserve1: (10n ** 21n).toString() };
      expect(quote(even, { amount: (10n ** 21n).toString() }).priceImpactPercent).toMatchObject({
        status: 'exact',
        value: '74.9248',
      });
      expect(quote(pool, { amount: (10n ** 18n).toString() }).priceImpactPercent).toMatchObject({ value: '0.1991' });
    });

    it('refuses a pool on the stable curve rather than quote it as constant product', () => {
      expect(() => quote({ ...pool, curve: 'stable' })).toThrow('stable-curve pool is not quoted');
    });

    it('refuses missing or empty reserves and an input too small to pay out', () => {
      expect(() => quote(reserve)).toThrow('reserves are not stored');
      expect(() => quote({ ...reserve, reserve0: '0', reserve1: '5' })).toThrow('no reserve');
      expect(() => quote(pool, { sell: 'quote', amount: '1' })).toThrow('too small');
    });
  });
});

describe('swapQuote of a Raydium constant-product pool', () => {
  const owner = raydiumCpmm.pool.owner;
  const pool = raydium.decodeCpmmPool(raydiumCpmm.pool, owner);
  const config = raydium.decodeCpmmConfig(raydiumCpmm.config, raydiumCpmm.config.owner);
  const vault0 = raydium.tokenAccountAmount(
    raydiumCpmm.vault0,
    owner === '' ? '' : pool.ok ? pool.value.token0Program : '',
  );
  const vault1 = raydium.tokenAccountAmount(raydiumCpmm.vault1, pool.ok ? pool.value.token1Program : '');
  if (!pool.ok || !config.ok || vault0 === undefined || vault1 === undefined)
    throw new Error('fixture does not decode');
  const p = pool.value;
  const c = config.value;
  const later = { ...settings, fresh: { now: Number(p.openTime) + 1_000_000, staleAfter: 60 } };
  const solana: SwapQuoteRow = {
    ...row,
    family: 'reserve',
    caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    protocol: 'raydium',
    variant: 'cpmm',
    base_address: Buffer.alloc(32, 1),
    quote_address: Buffer.alloc(32, 2),
    base_decimals: 9,
    quote_decimals: 6,
    fee_ppb: (c.tradeFeeRate * 1000n).toString(),
    sqrt_price: null,
    tick: null,
    liquidity: null,
    depth_state: null,
    reserve0: (vault0 - p.protocolFees0 - p.fundFees0 - p.creatorFees0).toString(),
    reserve1: (vault1 - p.protocolFees1 - p.fundFees1 - p.creatorFees1).toString(),
    state_at: String(Number(p.openTime) + 1_000_000 - 2),
    extra: {
      status: p.status,
      openTime: p.openTime.toString(),
      token0Program: p.token0Program,
      token1Program: p.token1Program,
      creatorFeeRate: c.creatorFeeRate.toString(),
      enableCreatorFee: p.enableCreatorFee,
      creatorFeeOn: p.creatorFeeOn,
    },
  };

  it.each([true, false])("gives the program's output to the unit (token 0 in: %s)", (zeroForOne) => {
    const amount = zeroForOne ? 1_000_000_000n : 50_000_000n;
    const oracle = raydium.quoteBaseInput({
      pool: p,
      config: c,
      vault0,
      vault1,
      amountIn: amount,
      zeroForOne,
      now: p.openTime + 1_000_000n,
    });
    if (!oracle.ok) throw new Error(oracle.reason);
    const answer = swapQuote(
      solana,
      { ...query, sell: zeroForOne ? 'base' : 'quote', amount: amount.toString() },
      ['pool'],
      later,
    );
    expect(answer.receives.units).toBe(oracle.quote.amountOut.toString());
    expect(answer.pays.units).toBe(amount.toString());
  });

  it('refuses a pool whose fee settings were not stored, a closed pool and another Solana protocol', () => {
    const ask =
      (over: Partial<SwapQuoteRow>, at = later) =>
      () =>
        swapQuote({ ...solana, ...over }, { ...query, amount: '1000000' }, ['pool'], at);
    expect(ask({ extra: {} })).toThrow('fee settings');
    expect(ask({ fee_ppb: null })).toThrow('fee settings');
    expect(ask({ reserve0: null })).toThrow('state');
    expect(ask({}, { ...later, fresh: { now: Number(p.openTime) - 10, staleAfter: 60 } })).toThrow('inactive');
    expect(ask({ protocol: 'meteora', variant: 'dlmm' })).toThrow('Solana pools');
  });
});

describe('swapQuote of a Meteora DAMM v2 pool', () => {
  const rowOf = (swap: (typeof meteoraDammSwaps.swaps)[number]) => {
    const decoded = meteora.decodeDammPool(swap.pool, swap.pool.owner);
    if (!decoded.ok) throw new Error('fixture does not decode');
    const p = decoded.pool;
    const damm: SwapQuoteRow = {
      ...row,
      family: 'tick',
      caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      protocol: 'meteora',
      variant: 'damm-v2',
      base_address: Buffer.alloc(32, 1),
      quote_address: Buffer.alloc(32, 2),
      base_decimals: 9,
      quote_decimals: 6,
      fee_ppb: p.fee.cliffFeeNumerator.toString(),
      sqrt_price: (p.sqrtPrice << 32n).toString(),
      tick: null,
      liquidity: p.liquidity.toString(),
      depth_state: null,
      state_block: String(swap.slot),
      state_at: String(Number(swap.blockTime) - 2),
      extra: {
        sqrtMinPrice: p.sqrtMinPrice.toString(),
        sqrtMaxPrice: p.sqrtMaxPrice.toString(),
        activationPoint: p.activationPoint.toString(),
        activationType: p.activationType,
        poolStatus: p.poolStatus,
        tokenAFlag: p.tokenAFlag,
        tokenBFlag: p.tokenBFlag,
        collectFeeMode: p.collectFeeMode,
        feeVersion: p.feeVersion,
        dynamicFee: p.fee.dynamicFee,
        numberOfPeriod: p.fee.numberOfPeriod,
        protocolFeePercent: p.fee.protocolFeePercent,
      },
    };
    return { damm, at: Number(swap.blockTime) };
  };

  it.each(meteoraDammSwaps.swaps.map((s) => [s.signature.slice(0, 8), s] as const))(
    "gives the program's output of the real swap %s (golden: the vault paid it, less the referral fee)",
    (_name, swap) => {
      const { damm, at } = rowOf(swap);
      const answer = swapQuote(
        damm,
        { ...query, sell: swap.aToB ? 'base' : 'quote', amount: swap.amountIn.toString() },
        ['pool'],
        { ...settings, fresh: { now: at, staleAfter: 60 } },
      );
      const decoded = meteora.decodeDammPool(swap.pool, swap.pool.owner);
      if (!decoded.ok) throw new Error('fixture does not decode');
      const oracle = meteora.quoteDammExactIn({
        pool: decoded.pool,
        amountIn: swap.amountIn,
        aToB: swap.aToB,
        hasReferral: swap.hasReferral,
        currentPoint: decoded.pool.activationType === 0 ? swap.slot : swap.blockTime,
      });
      if (!oracle.ok) throw new Error(oracle.reason);
      expect(answer.receives.units).toBe(oracle.quote.amountOut.toString());
      expect(BigInt(answer.receives.units) + oracle.quote.referralFee).toBe(swap.vaultOut);
    },
  );

  it('refuses a pool whose settings were not stored and one with a dynamic fee', () => {
    const [swap] = meteoraDammSwaps.swaps;
    if (!swap) throw new Error('no fixture');
    const { damm, at } = rowOf(swap);
    const ask = (over: Partial<SwapQuoteRow>) => () =>
      swapQuote({ ...damm, ...over }, { ...query, amount: '10000' }, ['pool'], {
        ...settings,
        fresh: { now: at, staleAfter: 60 },
      });
    expect(ask({ extra: {} })).toThrow('fee settings');
    expect(ask({ extra: { ...(damm.extra as object), dynamicFee: true } })).toThrow('unsupported');
  });
});

describe('swapQuote of a Raydium concentrated pool', () => {
  const { program } = raydiumClmmSwaps;
  const config = raydium.decodeClmmConfig(raydiumClmmSwaps.config, program);
  if (!config.ok) throw new Error('fixture does not decode');
  const rowOf = (swap: (typeof raydiumClmmSwaps.swaps)[number]) => {
    const decoded = raydium.decodeClmmPool(swap.pool, program);
    if (!decoded.ok) throw new Error('fixture does not decode');
    const p = decoded.pool;
    const points = swap.tickArrays
      .flatMap((account) => {
        const array = raydium.decodeTickArray(account, program, p.tickSpacing);
        if (!array.ok) throw new Error('fixture does not decode');
        return array.tickArray.ticks;
      })
      .sort((a, b) => a.tick - b.tick)
      .map((t) => ({ tick: t.tick, net: t.liquidityNet.toString() }));
    const clmm: SwapQuoteRow = {
      ...row,
      family: 'tick',
      caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      protocol: 'raydium',
      variant: 'clmm',
      base_address: Buffer.alloc(32, 1),
      quote_address: Buffer.alloc(32, 2),
      base_decimals: 9,
      quote_decimals: 6,
      fee_ppb: (BigInt(config.config.tradeFeeRate) * 1000n).toString(),
      sqrt_price: (p.sqrtPriceX64 << 32n).toString(),
      tick: p.tickCurrent,
      liquidity: p.liquidity.toString(),
      grid: 'ticks',
      depth_state: 'exact',
      points,
      state_at: String(Number(p.openTime) + 1_000_000 - 2),
      extra: {
        status: p.status,
        openTime: p.openTime.toString(),
        feeOn: p.feeOn,
        hasDynamicFee: p.hasDynamicFee,
        tickSpacing: p.tickSpacing,
      },
    };
    return { clmm, at: Number(p.openTime) + 1_000_000 };
  };

  it.each(raydiumClmmSwaps.swaps.map((s) => [s.signature.slice(0, 8), s] as const))(
    'gives the amount out of the real swap %s to the unit (golden)',
    (_name, swap) => {
      const { clmm, at } = rowOf(swap);
      const answer = swapQuote(
        clmm,
        { ...query, sell: swap.zeroForOne ? 'base' : 'quote', amount: swap.amountIn.toString() },
        ['pool'],
        { ...settings, fresh: { now: at, staleAfter: 60 } },
      );
      expect(answer.receives.units).toBe(swap.amountOut.toString());
    },
  );

  it('refuses a pool whose settings were not stored, one with a dynamic fee and a closed one', () => {
    const [swap] = raydiumClmmSwaps.swaps;
    if (!swap) throw new Error('no fixture');
    const { clmm, at } = rowOf(swap);
    const ask =
      (over: Partial<SwapQuoteRow>, now = at) =>
      () =>
        swapQuote({ ...clmm, ...over }, { ...query, amount: '1000' }, ['pool'], {
          ...settings,
          fresh: { now, staleAfter: 60 },
        });
    expect(ask({ extra: {} })).toThrow('fee settings');
    expect(ask({ extra: { ...(clmm.extra as object), hasDynamicFee: true } })).toThrow('unsupported');
    expect(ask({}, 1)).toThrow('inactive');
    expect(ask({ depth_state: 'unavailable', depth_reason: 'too-many-arrays' })).toThrow('too-many-arrays');
  });
});
