// `GET /v1/tokens`: the token registry of one chain (DRAFT, owner, 2026-10-23), for the token picker of the swap. The
// chain's coin first, then its stable coins, then every other token of the chain's pools, the most liquid first. The
// mock draws a fresh address for every pool, so a token here is its symbol on the chain, at the address of its deepest
// pool (as `siblingsOf` reads it). Pure: the same market, scenario, query and `now` give the same answer.
import { type RegistryToken, type TokenList, tokenListQuerySchema, tokenListSchema } from '@/internal/schemas/public';
import { lastTrade, quoteUsd, usdPriceAt } from '../data/pool-market.ts';
import type { PoolDefinition } from '../data/pools.ts';
import { FUNDS, NATIVE_USD } from '../data/zap-quote.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';

const STABLE = new Set(['USDC', 'USDT', 'USDG']);
const TIER_ORDER = { native: 0, stable: 1, trusted: 2 } as const;

const same = (a: string, b: string) => (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Every token of the registry on `chain`, in the order the picker opens with. */
export const registryOf = (market: readonly PoolDefinition[], chain: string, now: number): RegistryToken[] => {
  const funds = FUNDS[chain] ?? { native: 'ETH', wrapped: ['WETH'], stable: 'USDC' };
  const solana = chain.startsWith('solana:');
  const found = new Map<string, { token: RegistryToken; depth: number }>();
  const observed = (value: number) => ({
    status: 'exact' as const,
    value: value.toFixed(12).replace(/\.?0+$/, ''),
    observedAt: now,
  });
  for (const pool of market) {
    if (pool.identity.chain !== chain) continue;
    const depth = Number(pool.tvlCents);
    const sides = [
      { token: pool.base, usd: Number(usdPriceAt(pool, lastTrade(pool, now))) },
      { token: pool.quote, usd: Number(quoteUsd(pool)) },
    ];
    for (const { token, usd } of sides) {
      // The chain's coin is listed once, as itself; its wrapped form is the same coin to a swap.
      if (token.symbol === funds.native || funds.wrapped.includes(token.symbol)) continue;
      const known = found.get(token.symbol);
      if (known && known.depth >= depth) continue;
      const stable = STABLE.has(token.symbol);
      found.set(token.symbol, {
        depth,
        token: {
          symbol: token.symbol,
          name: token.name,
          address: token.address,
          logoUrl: token.logoUrl,
          decimals: stable ? 6 : solana ? 9 : 18,
          tier: stable ? 'stable' : 'trusted',
          priceUsd: observed(stable ? 1 : usd),
        },
      });
    }
  }
  const native: RegistryToken = {
    symbol: funds.native,
    name:
      funds.native === 'SOL'
        ? 'Solana'
        : funds.native === 'BNB'
          ? 'BNB'
          : funds.native === 'HYPE'
            ? 'Hyperliquid'
            : 'Ether',
    address: null,
    logoUrl: null,
    decimals: solana ? 9 : 18,
    tier: STABLE.has(funds.native) ? 'stable' : 'native',
    priceUsd: observed(NATIVE_USD[funds.native] ?? 1),
  };
  const rest = [...found.values()].sort(
    (a, b) =>
      TIER_ORDER[a.token.tier] - TIER_ORDER[b.token.tier] ||
      b.depth - a.depth ||
      a.token.symbol.localeCompare(b.token.symbol),
  );
  return [native, ...rest.map((entry) => entry.token)];
};

/**
 * The registry token a swap names: its address, or `native` for the chain's coin; null when it is not listed. The mock
 * draws an address per pool, so an address of any pool's token on the chain names that token too, by its symbol, and a
 * wrapped coin names the chain's coin.
 */
export const registryToken = (
  tokens: readonly RegistryToken[],
  ref: string,
  market: readonly PoolDefinition[] = [],
) => {
  if (ref === 'native') return tokens.find((token) => token.address === null) ?? null;
  const listed = tokens.find((token) => token.address !== null && same(token.address, ref));
  if (listed) return listed;
  const native = tokens.find((token) => token.address === null);
  for (const pool of market)
    for (const token of [pool.base, pool.quote]) {
      if (token.address === null || !same(token.address, ref)) continue;
      const chain = FUNDS[pool.identity.chain];
      if (native && (token.symbol === chain?.native || chain?.wrapped.includes(token.symbol))) return native;
      return tokens.find((entry) => entry.symbol === token.symbol) ?? null;
    }
  return null;
};

/** How well a token matches a text, lower is better; null when it does not. */
const rank = (token: RegistryToken, text: string): number | null => {
  if (token.address !== null && same(token.address, text)) return 0;
  const symbol = token.symbol.toLowerCase();
  const name = token.name.toLowerCase();
  const lower = text.toLowerCase();
  if (symbol === lower) return 1;
  if (symbol.startsWith(lower)) return 2;
  if (name.startsWith(lower)) return 3;
  return symbol.includes(lower) || name.includes(lower) ? 4 : null;
};

export const tokenList = (
  market: readonly PoolDefinition[],
  scenario: Scenario,
  params: URLSearchParams,
  now: number,
): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The token list could not be read.');
  if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
  const parsed = tokenListQuerySchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return error(400, 'bad_request', 'A token list is a chain, an optional text and a limit.');
  const { chain, q, limit } = parsed.data;
  const text = q.trim();
  const all = scenario === 'empty' ? [] : registryOf(market, chain, now);
  const tokens =
    text === ''
      ? all
      : all
          .flatMap((token, index) => {
            const found = rank(token, text);
            return found === null ? [] : [{ token, found, index }];
          })
          .sort((a, b) => a.found - b.found || a.index - b.index)
          .map((hit) => hit.token);
  const body: TokenList = { chain, tokens: tokens.slice(0, limit), asOf: now };
  return { status: 200, body: tokenListSchema.parse(body), ...(scenario === 'slow' ? { delayMs: 2500 } : {}) };
};
