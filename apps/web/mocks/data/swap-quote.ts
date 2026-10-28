// What a swap of one of a pool's two tokens for the other would give (the Swap tab of the workstation, owner,
// 2026-10-15): the pool's last price, an impact by the size against the pool, the swap fee of the token's category at
// the mock user's tier (ADR-0186), the slippage of the category unless the user set their own (ADR-0189), and the
// network of one transaction (and an approval on an EVM chain). A pure function of the pool, the time and the query;
// every figure leaves as a decimal string.
import { type SwapQuote, type SwapQuoteQuery, ZAP_LIMIT_USD } from '@/internal/schemas/public';
import { categoryOf, slippageOf, swapFeePercentOf } from './fees.ts';
import { fixed, lastTrade, type PoolTraits, poolPriceAt, quoteUsd, usdPriceAt } from './pool-market.ts';
import type { PoolDefinition } from './pools.ts';
import { routeOf } from './routes.ts';
import { FUNDS, GAS_USD, NATIVE_USD, SPEED, type ZapQuoteProblem } from './zap-quote.ts';

/** ADR-0189: a quote is signed within 20 seconds, or made again. */
const QUOTE_SECONDS = 20;
const ROUTE_GAP = 0.0006;
const STABLE = new Set(['USDC', 'USDT', 'USDG']);

const money = (value: number) => fixed(Math.max(0, value), 2);
const bad = (message: string): { problem: ZapQuoteProblem } => ({
  problem: { status: 400, code: 'bad_request', message },
});

/** A token of the registry as a swap of two of them reads it: its symbol and its price in US dollars. */
export type SwapToken = { symbol: string; usd: number };

/**
 * The quote, or the problem with the query. Pure: the same pool, time and query give the same answer. `pair` is the
 * two registry tokens of `query.pay` and `query.receive`, read by the caller; without it the swap is the pool's own.
 */
export const swapQuote = (
  pool: PoolDefinition,
  now: number,
  traits: PoolTraits,
  query: SwapQuoteQuery,
  pair?: { pay: SwapToken; receive: SwapToken },
): { quote: SwapQuote } | { problem: ZapQuoteProblem } => {
  if (traits.drained)
    return {
      problem: {
        status: 409,
        code: 'swap_unavailable',
        message: 'The pool holds no liquidity, so nothing can be swapped in it.',
      },
    };
  const traded = lastTrade(pool, now);
  const price = Number(poolPriceAt(pool, traded));
  const baseUsd = Number(usdPriceAt(pool, traded));
  const quoteTokenUsd = Number(quoteUsd(pool));
  const amount = Number(query.amount);
  if (!(amount > 0)) return bad('Type an amount to sell.');
  const funds = FUNDS[pool.identity.chain] ?? { native: 'ETH', wrapped: ['WETH'], stable: 'USDC' };
  // The quote side: the pool's quote token, or the native or stable coin routed through it.
  const counter =
    query.counter === 'native'
      ? {
          symbol: funds.native,
          // The native coin is worth its wrapped form, when the pool holds that, so the two sides agree.
          usd: funds.wrapped.includes(pool.quote.symbol)
            ? quoteTokenUsd
            : funds.wrapped.includes(pool.base.symbol)
              ? baseUsd
              : (NATIVE_USD[funds.native] ?? 1),
        }
      : query.counter === 'stable'
        ? { symbol: funds.stable, usd: 1 }
        : { symbol: pool.quote.symbol, usd: quoteTokenUsd };
  const selling = pair ? pair.pay : query.sell === 'base' ? pool.base : counter;
  const buying = pair ? pair.receive : query.sell === 'base' ? counter : pool.base;
  const sellUsd = pair ? pair.pay.usd : query.sell === 'base' ? baseUsd : counter.usd;
  const buyUsd = pair ? pair.receive.usd : query.sell === 'base' ? counter.usd : baseUsd;
  if (pair && selling.symbol === buying.symbol) return bad('Pick two different tokens.');
  const usd = amount * sellUsd;
  if (usd < ZAP_LIMIT_USD.min || usd > ZAP_LIMIT_USD.max) return bad('A swap is worth from $1 to $1,000,000 at once.');

  const plain = (symbol: string) => funds.wrapped.includes(symbol) || STABLE.has(symbol);
  const category = categoryOf(pool, now, plain(selling.symbol) && plain(buying.symbol));
  const rate = swapFeePercentOf(category);
  const tvl = Number(pool.tvlCents) / 100;
  const impact = Math.min(99, (usd / Math.max(tvl / 2, 1)) * 100);
  const outUsd = usd * (1 - impact / 100 - rate / 100);
  const received = buyUsd > 0 ? outUsd / buyUsd : 0;
  const slippage = slippageOf(query.slippage, category);
  const solana = pool.identity.chain.startsWith('solana:');
  const route = routeOf(pool, selling.symbol, buying.symbol, received);
  const routes = route.compared.length;
  const transactions = solana || selling.symbol === funds.native ? 1 : 2;
  const networkUsd = (GAS_USD[pool.identity.chain] ?? 0.05) * transactions * SPEED[query.speed];
  // The price of the swap in quote per base, whichever way it goes; of two registry tokens, paid per received.
  const paid = pair || query.sell !== 'base' ? amount / Math.max(received, 1e-30) : received / amount;

  const warnings: string[] = [];
  const poolPrice = pair ? buyUsd / Math.max(sellUsd, 1e-30) : (price * quoteTokenUsd) / counter.usd;
  if (impact >= 1) warnings.push(`The swap moves the price ${impact.toFixed(2)}%: a smaller amount moves it less.`);
  if (Math.abs(paid / poolPrice - 1) * 100 >= 5)
    warnings.push('The swap gives at least 5% less than the pool price: check the amount before sending.');

  return {
    quote: {
      pays: { symbol: selling.symbol, amount: fixed(amount, 8), valueUsd: money(usd) },
      receives: { symbol: buying.symbol, amount: fixed(received, 8), valueUsd: money(outUsd) },
      minimum: fixed(received * (1 - slippage.percent / 100), 8),
      price: fixed(paid, 12),
      priceImpactPercent: fixed(impact, 2),
      routes,
      savedUsd: money(usd * ROUTE_GAP * (routes - 1)),
      route,
      slippagePercent: String(slippage.percent),
      slippageAuto: slippage.auto,
      category,
      fees: {
        networkUsd: { status: 'exact', value: fixed(networkUsd, 4), observedAt: now },
        swapFeePercent: fixed(rate, 3),
        swapFeeUsd: money((usd * rate) / 100),
        // In the input token when it is native or stable, otherwise in the output token.
        swapFeeSymbol: plain(selling.symbol) ? selling.symbol : buying.symbol,
      },
      warnings,
      expiresAt: now + QUOTE_SECONDS,
      asOf: now,
    },
  };
};
