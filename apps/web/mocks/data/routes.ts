// The route of a mock swap and the sources it was compared with (owner, 2026-10-23: the route is shown, with its fee
// scheme). The sources are those Invictus plans to ask (`invictus-research/2026-10-swap-ranking`); their own fees are
// those measured in `2026-10-swap-fee-sampling`: 0x 0.15%, LI.FI 0.25%, Relay about 0.145%, the others none. The
// fee-free ones won almost every comparison there (KyberSwap on EVM, Jupiter on Solana), and the second best was
// 0.09–0.16% worse: the mock keeps those shapes. Pure: the same pool, legs and amount give the same route.
import type { SwapRoute, SwapSource } from '@/internal/schemas/public';
import { fixed } from './pool-market.ts';
import type { PoolDefinition } from './pools.ts';
import { toBaseUnits } from './units.ts';

const OWN_FEE: Record<SwapSource, number> = {
  jupiter: 0,
  kyberswap: 0,
  uniswap: 0,
  '0x': 0.15,
  lifi: 0.25,
  velora: 0,
  relay: 0.145,
};

/** The sources asked on a chain, the usual winner first. */
const sourcesOf = (chain: string): readonly SwapSource[] =>
  chain.startsWith('solana:')
    ? ['jupiter', 'lifi', 'relay']
    : chain === 'eip155:999'
      ? ['kyberswap', '0x', 'lifi', 'relay']
      : ['kyberswap', 'uniswap', '0x', 'velora', 'lifi', 'relay'];

/** The pool a hop through the chain's coin or stable coin goes through, when it is not the pool itself. */
const MAIN_POOL: Record<string, { protocol: string; variant: string }> = {
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': { protocol: 'raydium', variant: 'clmm' },
  'eip155:56': { protocol: 'pancake', variant: 'v3' },
  'eip155:999': { protocol: 'ramses', variant: 'v3' },
  'eip155:8453': { protocol: 'aerodrome', variant: 'slipstream' },
};

/** A number from 0 to 1 that depends only on the text. */
const unit = (text: string) => {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash >>> 0) % 10_000) / 10_000;
};

/**
 * The route from `from` to `to` through the pool, and through the chain's main pool where one side is not the pool's
 * own token; then every source, best first, with what each would give of `received`, in base units at `decimals`.
 */
export const routeOf = (
  pool: PoolDefinition,
  from: string,
  to: string,
  received: number,
  decimals: number,
): SwapRoute => {
  const chain = pool.identity.chain;
  const own = { protocol: pool.identity.protocol, variant: pool.identity.variant };
  const main = MAIN_POOL[chain] ?? { protocol: 'uniswap', variant: 'v3' };
  const inPool = (symbol: string) => symbol === pool.base.symbol || symbol === pool.quote.symbol;
  const hops: SwapRoute['hops'] = [];
  const share = '100';
  // Through the pool when both sides are its own; otherwise through the chain's main pool to or from the pool's quote
  // token, and through the pool itself only to reach or leave its base token.
  const base = pool.base.symbol;
  const quote = pool.quote.symbol;
  if (inPool(from) && inPool(to)) hops.push({ ...own, from, to, sharePercent: share });
  else if (to === quote || from === quote) hops.push({ ...main, from, to, sharePercent: share });
  else if (to === base)
    hops.push({ ...main, from, to: quote, sharePercent: share }, { ...own, from: quote, to, sharePercent: share });
  else if (from === base)
    hops.push({ ...own, from, to: quote, sharePercent: share }, { ...main, from: quote, to, sharePercent: share });
  else hops.push({ ...main, from, to, sharePercent: share });

  const seed = `${pool.identity.poolKey.value}/${from}/${to}`;
  const sources = sourcesOf(chain);
  const compared = sources.map((source, index) => {
    // One source in five has no route for an unusual pair; the winner always has one.
    const missing = index > 0 && unit(`${seed}/${source}/miss`) < 0.2;
    const gap = index === 0 ? 0 : 0.0009 + 0.0007 * (index - 1) + unit(`${seed}/${source}`) * 0.0004;
    return {
      source,
      receives: missing ? null : toBaseUnits(received * (1 - gap), decimals),
      feePercent: fixed(OWN_FEE[source], 3),
    };
  });
  return { source: sources[0] ?? 'kyberswap', hops, compared };
};
