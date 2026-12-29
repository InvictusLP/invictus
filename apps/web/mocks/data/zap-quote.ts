// What a deposit into one pool of the mock market would do, as the deposit of the
// `rebuild` branch: two token amounts, paid as they are or from the chain's native or stable coin, fitted to the range
// by a swap when auto-balance is on. A pure function of the pool, the time and the query. Floating-point numbers are
// used only inside the generator; a token amount leaves as base units of its token, every other figure as a decimal
// string, as elsewhere in the mock.
import type { TokenAmount, TokenRef } from '@invictus/schemas';
import { BIN_WARNING, ZAP_LIMIT_USD, type ZapQuote, type ZapQuoteQuery } from '@invictus/schemas';
import { categoryOf, platformFeeOf, slippageOf } from './fees.ts';
import { fixed, lastTrade, type PoolTraits, poolPriceAt, quoteUsd, usdPriceAt } from './pool-market.ts';
import type { PoolDefinition } from './pools.ts';
import { routeOf } from './routes.ts';
import { toBaseUnits } from './units.ts';

/** The chain's native coin and the forms of it a pool may hold, and the stable coin a deposit may be paid with. */
export const FUNDS: Record<string, { native: string; wrapped: readonly string[]; stable: string }> = {
  solana: { native: 'SOL', wrapped: ['SOL', 'WSOL'], stable: 'USDC' },
  ethereum: { native: 'ETH', wrapped: ['ETH', 'WETH'], stable: 'USDC' },
  base: { native: 'ETH', wrapped: ['ETH', 'WETH'], stable: 'USDC' },
  robinhood: { native: 'ETH', wrapped: ['ETH', 'WETH'], stable: 'USDG' },
  bsc: { native: 'BNB', wrapped: ['BNB', 'WBNB'], stable: 'USDC' },
  hyperevm: { native: 'HYPE', wrapped: ['HYPE', 'WHYPE'], stable: 'USDC' },
  arc: { native: 'USDC', wrapped: ['USDC'], stable: 'USDC' },
};
const STABLE = new Set(['USDC', 'USDT', 'USDG']);
/** The native coins in US dollars, fixed figures of the mock market: each is its wrapped form's price in
 * `pool-market.ts` (`QUOTE_USD_CENTS`), so a swap's two sides agree. */
export const NATIVE_USD: Record<string, number> = { SOL: 184.2, ETH: 4126.55, BNB: 712.3, HYPE: 48.71, USDC: 1 };
/** What one transaction costs on each chain at the standard speed, in US dollars. */
export const GAS_USD: Record<string, number> = {
  solana: 0.0009,
  ethereum: 0.6,
  base: 0.012,
  robinhood: 0.01,
  bsc: 0.04,
  hyperevm: 0.008,
  arc: 0.01,
};
export const SPEED: Record<ZapQuoteQuery['speed'], number> = { standard: 1, fast: 1.3, turbo: 1.8 };

/** A quote is signed within 20 seconds, or made again. */
const QUOTE_SECONDS = 20;
/** How much worse each router after the best one fills, as a part of what is swapped. */
const ROUTE_GAP = 0.0006;
/** How far the amounts may stray from the split of the range when auto-balance is off. */
const FIT_TOLERANCE = 0.02;

export type ZapQuoteProblem = { status: 400 | 409; code: string; message: string };

const money = (value: number) => fixed(Math.max(0, value), 2);
/** A figure the mock read now. */
export const exactAt = (value: string, now: number) => ({ status: 'exact' as const, value, observedAt: now });
/** Base units read as a number of tokens, for the generator's arithmetic only. */
export const tokensOf = (units: string, decimals: number) => Number(units) / 10 ** decimals;
/** An amount of `token` drawn as a number of tokens, with its worth in US dollars. */
export const tokenAmountOf = (token: TokenRef, tokens: number, usd: string, now: number): TokenAmount => ({
  token,
  units: toBaseUnits(tokens, token.decimals),
  valueUsd: exactAt(usd, now),
});
const bad = (message: string): { problem: ZapQuoteProblem } => ({
  problem: { status: 400, code: 'bad_request', message },
});

/**
 * The part of a deposit's value that is the base token. A range below the price holds only the quote token, one above
 * it only the base. Full range is half and half. A tick range follows the liquidity formula: per unit of liquidity it
 * holds `1/√P − 1/√H` base and `√P − √L` quote. A bin range holds base in the bins above the price and quote in those
 * below, weighted by its strategy.
 */
const baseShareOf = (
  grid: 'ticks' | 'bins' | 'none',
  price: number,
  range: { low: number; high: number } | null,
  strategy: ZapQuoteQuery['strategy'],
  binStep: number,
  weights: number[] | null = null,
) => {
  if (!range || grid === 'none') return 0.5;
  if (range.high <= price) return 0;
  if (range.low >= price) return 1;
  if (grid === 'ticks') {
    const base = (1 / Math.sqrt(price) - 1 / Math.sqrt(range.high)) * price;
    const quote = Math.sqrt(price) - Math.sqrt(range.low);
    return base / (base + quote);
  }
  const step = Math.log(1 + binStep);
  // The user's own shape: each bin its weight, the bin at the price split where the price stands in it.
  if (weights) {
    let base = 0;
    let all = 0;
    weights.forEach((weight, bin) => {
      const low = range.low * (1 + binStep) ** bin;
      const high = low * (1 + binStep);
      const part = high <= price ? 0 : low >= price ? 1 : Math.log(high / price) / Math.log(high / low);
      all += weight;
      base += weight * part;
    });
    return all > 0 ? base / all : 0.5;
  }
  const below = Math.log(price / range.low) / step;
  const above = Math.log(range.high / price) / step;
  const total = below + above;
  // A bin's weight by how far it is from the middle of the range, from 0 at the middle to 1 at an end.
  const weight = (at: number) => {
    const far = Math.abs(at - total / 2) / (total / 2 || 1);
    return strategy === 'spot' ? 1 : strategy === 'curve' ? 1 - 0.8 * far : 0.2 + 0.8 * far;
  };
  let base = 0;
  let all = 0;
  for (let bin = 0; bin < Math.ceil(total); bin += 1) {
    const share = weight(bin + 0.5);
    all += share;
    if (bin + 0.5 > below) base += share;
  }
  return all > 0 ? base / all : 0.5;
};

/** The quote, or the problem with the query. Pure: the same pool, time and query give the same answer. */
export const zapQuote = (
  pool: PoolDefinition,
  now: number,
  traits: PoolTraits,
  query: ZapQuoteQuery,
  tokenOf: (symbol: string) => TokenRef,
): { quote: ZapQuote } | { problem: ZapQuoteProblem } => {
  if (traits.drained)
    return {
      problem: {
        status: 409,
        code: 'deposit_unavailable',
        message: 'The pool holds no liquidity, so it has no price to deposit at.',
      },
    };
  const traded = lastTrade(pool, now);
  const price = Number(poolPriceAt(pool, traded));
  const baseUsd = Number(usdPriceAt(pool, traded));
  const quoteTokenUsd = Number(quoteUsd(pool));
  const grid = pool.spacing === null ? 'none' : pool.spacing.kind === 'bin-step' ? 'bins' : 'ticks';
  const binStep = pool.spacing?.kind === 'bin-step' ? pool.spacing.value / 10_000 : 0;

  if (query.range === 'full' && grid === 'bins')
    return bad('A bin pool cannot hold every price: a deposit there takes a range.');
  let range: { low: number; high: number } | null = null;
  if (query.range === 'custom') {
    if (grid === 'none') return bad('This pool spreads liquidity over every price: full range only.');
    const low = Number(query.low);
    const high = Number(query.high);
    if (!(query.low && query.high && low > 0 && low < high))
      return bad('A range is two prices above zero, its minimum below its maximum.');
    range = { low, high };
  }
  const bins = grid === 'bins' && range ? Math.ceil(Math.log(range.high / range.low) / Math.log(1 + binStep)) : null;
  // A bin pool's position holds the active bin (as Meteora DLMM places one): a range on one side starts at it.
  if (grid === 'bins' && range && !(range.low <= price && range.high > price))
    return bad('A position of a bin pool holds the bin of the price: move the nearer edge of the range to it.');
  if (bins !== null && bins > BIN_WARNING.most)
    return bad(`A deposit here spans at most ${BIN_WARNING.most} bins; this range is ${bins}.`);

  const typedBase = tokensOf(query.amountBase, pool.base.decimals);
  const typedQuote = tokensOf(query.amountQuote, pool.quote.decimals);
  const total = typedBase * baseUsd + typedQuote * quoteTokenUsd;
  if (!(total > 0)) return bad('Type an amount of either token.');
  if (total < ZAP_LIMIT_USD.min || total > ZAP_LIMIT_USD.max)
    return bad('A deposit is worth from $1 to $1,000,000 at once.');

  const weights = query.weights ? query.weights.split(',').map(Number) : null;
  if (grid === 'bins' && query.strategy === 'custom' && !weights)
    return bad('A custom shape sends the weight of each bin of the range.');
  if (weights && !weights.some((weight) => weight > 0)) return bad('A shape puts some of the deposit in a bin.');
  const share = baseShareOf(grid, price, range, query.strategy, binStep, grid === 'bins' ? weights : null);
  const wantBase = total * share;
  const wantQuote = total - wantBase;
  const funds = FUNDS[pool.identity.chain] ?? { native: 'ETH', wrapped: ['WETH'], stable: 'USDC' };
  const isNativeLike = (symbol: string) => funds.wrapped.includes(symbol);
  const plain = (symbol: string) => isNativeLike(symbol) || STABLE.has(symbol);
  const category = categoryOf(pool, now, plain(pool.base.symbol) && plain(pool.quote.symbol));
  const tvl = Number(pool.tvlCents) / 100;
  const impact = (usd: number) => Math.min(99, (usd / Math.max(tvl / 2, 1)) * 100);
  const solana = pool.identity.chain === 'solana';
  const token = (symbol: string, usd: number, priceUsd: number) =>
    tokenAmountOf(tokenOf(symbol), priceUsd > 0 ? usd / priceUsd : 0, money(usd), now);

  // What leaves the wallet, and the legs that fit it to the range.
  type Leg = { from: string; to: string; usd: number };
  const legs: Leg[] = [];
  let pays: ZapQuote['pays'];
  let wrap = false;
  if (query.fund === 'tokens') {
    pays = [
      ...(typedQuote > 0 ? [token(pool.quote.symbol, typedQuote * quoteTokenUsd, quoteTokenUsd)] : []),
      ...(typedBase > 0 ? [token(pool.base.symbol, typedBase * baseUsd, baseUsd)] : []),
    ] as ZapQuote['pays'];
    const surplus = typedBase * baseUsd - wantBase;
    if (query.balance === 'off') {
      if (Math.abs(surplus) > total * FIT_TOLERANCE)
        return bad(
          `A deposit pays each token as typed, so the amounts must fit the range: ${Math.round(share * 100)}% ${pool.base.symbol} and ${Math.round((1 - share) * 100)}% ${pool.quote.symbol} by value.`,
        );
    } else if (surplus > total * 0.0005) legs.push({ from: pool.base.symbol, to: pool.quote.symbol, usd: surplus });
    else if (surplus < -total * 0.0005) legs.push({ from: pool.quote.symbol, to: pool.base.symbol, usd: -surplus });
  } else {
    const coin = query.fund === 'native' ? funds.native : funds.stable;
    const coinUsd = query.fund === 'native' ? (NATIVE_USD[funds.native] ?? 1) : 1;
    pays = [token(coin, total, coinUsd)];
    // The coin is a side of the pool when the pool holds it or its wrapped form: that side is paid without a swap.
    const sideOf = (symbol: string) => symbol === coin || (query.fund === 'native' && isNativeLike(symbol));
    // The pool holds the wrapped form of the native coin: it is wrapped before the deposit.
    wrap =
      query.fund === 'native' &&
      [pool.quote.symbol, pool.base.symbol].some((symbol) => isNativeLike(symbol) && symbol !== funds.native);
    if (!sideOf(pool.quote.symbol) && wantQuote > 0) legs.push({ from: coin, to: pool.quote.symbol, usd: wantQuote });
    if (!sideOf(pool.base.symbol) && wantBase > 0) legs.push({ from: coin, to: pool.base.symbol, usd: wantBase });
  }

  const swappedUsd = legs.reduce((sum, leg) => sum + leg.usd, 0);
  const worstImpact = legs.reduce((most, leg) => Math.max(most, impact(leg.usd)), 0);
  // The route of the first leg, the one the card shows; a second leg goes the same way to the other token.
  const firstLeg = legs[0];
  const route = firstLeg
    ? routeOf(
        pool,
        firstLeg.from,
        firstLeg.to,
        (firstLeg.usd * (1 - impact(firstLeg.usd) / 100)) /
          (firstLeg.to === pool.base.symbol ? baseUsd : firstLeg.to === pool.quote.symbol ? quoteTokenUsd : 1),
        tokenOf(firstLeg.to).decimals,
      )
    : null;
  const routes = route ? route.compared.length : solana ? 2 : 3;
  // A zap's own swap pays no swap fee, so only its price impact is lost on the way.
  const lost = (symbol: string) =>
    legs.filter((leg) => leg.to === symbol).reduce((sum, leg) => sum + (leg.usd * impact(leg.usd)) / 100, 0);
  const baseIn = Math.max(0, wantBase - lost(pool.base.symbol));
  const quoteIn = Math.max(0, wantQuote - lost(pool.quote.symbol));
  const priceOf = (symbol: string) =>
    symbol === pool.base.symbol ? baseUsd : symbol === pool.quote.symbol ? quoteTokenUsd : (NATIVE_USD[symbol] ?? 1);
  const first = legs[0];
  const swap =
    first === undefined
      ? null
      : route === null
        ? null
        : {
            route,
            from: token(first.from, swappedUsd, priceOf(first.from)),
            to: legs.map((leg) => token(leg.to, leg.usd * (1 - impact(leg.usd) / 100), priceOf(leg.to))) as [
              ReturnType<typeof token>,
              ...ReturnType<typeof token>[],
            ],
            priceImpactPercent: exactAt(fixed(worstImpact, 2), now),
            routes,
            savedUsd: exactAt(money(swappedUsd * ROUTE_GAP * (routes - 1)), now),
          };
  const slippage = slippageOf(query.slippage, category);
  // Taken from the zap's swap when it swaps, otherwise by a fee step of its own.
  const platform = platformFeeOf(total, now);
  const takenBy = legs.length > 0 ? ('swap' as const) : ('fee-step' as const);
  const shape = !range
    ? 'Full range'
    : grid === 'bins'
      ? `${{ spot: 'Spot', curve: 'Curve', 'bid-ask': 'Bid-ask', custom: 'Custom shape' }[query.strategy]} over ${bins} bins`
      : range.high <= price || range.low >= price
        ? 'One-sided range'
        : 'Concentrated range';

  // The network: one transaction on Solana; on an EVM chain the wrap, an approval and a call per swap, an approval
  // of each token paid that is not the native coin, the deposit, and the fee step when no swap carries the fee.
  const approvals = pays.filter((paid) => paid.token.address !== null).length;
  const feeStep = takenBy === 'fee-step' ? 1 : 0;
  const transactions = solana ? 1 : Math.min(8, (wrap ? 1 : 0) + legs.length * 2 + approvals + 1 + feeStep);
  const networkUsd = (GAS_USD[pool.identity.chain] ?? 0.05) * transactions * SPEED[query.speed];

  const missing = { status: 'unavailable' as const, reason: 'No execution plan or platform fee schedule yet' };
  const warnings: string[] = [];
  if (worstImpact >= 1)
    warnings.push(`The swap moves the price ${worstImpact.toFixed(2)}%: a smaller amount moves it less.`);
  if (total > tvl * 0.05)
    warnings.push('This deposit is more than 5% of the pool: its share of the fees changes them.');
  if (range && range.high / range.low < 1.04)
    warnings.push('A range this narrow leaves the price often, and earns nothing while it is outside.');
  if (range && (range.high <= price || range.low >= price))
    warnings.push('The range is on one side of the price: it holds one token and earns once the price enters it.');

  return {
    quote: {
      pays,
      deposit: {
        base: token(pool.base.symbol, baseIn, baseUsd),
        quote: token(pool.quote.symbol, quoteIn, quoteTokenUsd),
        shape,
      },
      wrap,
      swap,
      minimum: {
        base: toBaseUnits((baseIn * (1 - slippage.percent / 100)) / baseUsd, pool.base.decimals),
        quote: toBaseUnits((quoteIn * (1 - slippage.percent / 100)) / quoteTokenUsd, pool.quote.decimals),
      },
      slippagePercent: String(slippage.percent),
      slippageAuto: slippage.auto,
      category,
      bins,
      fees: !solana
        ? {
            networkUsd: missing,
            transactions: missing,
            platformFeePercent: missing,
            platformFeeUsd: missing,
            platformDiscountUsd: missing,
            platformOpenUsd: missing,
            discountEndsAt: null,
            takenBy: missing,
          }
        : {
            networkUsd: exactAt(fixed(networkUsd, 4), now),
            transactions,
            platformFeePercent: fixed(platform.percent, 2),
            platformFeeUsd: exactAt(money(platform.fee), now),
            platformDiscountUsd: exactAt(money(platform.discount), now),
            platformOpenUsd: exactAt(money(platform.charged), now),
            discountEndsAt: platform.endsAt,
            takenBy,
          },
      warnings: warnings.slice(0, 5),
      expiresAt: now + QUOTE_SECONDS,
      asOf: now,
    },
  };
};
