// `GET /v1/tokens`: the token registry of one chain, for the token picker of the swap. The
// chain's coin first, then its stable coins, then every other token of the chain's pools, the most liquid first. The
// mock draws a fresh address for every pool, so a token here is its symbol on the chain, at the address of its deepest
// pool (as `siblingsOf` reads it). Pure: the same market, scenario, query and `now` give the same answer.
import {
  type RegistryToken,
  type TokenList,
  type TokenPage,
  tokenListQuerySchema,
  tokenListSchema,
  tokenPageSchema,
} from '@invictus/contracts';
import type { ChainSlug } from '@invictus/core';
import { lastTrade, quoteUsd, usdPriceAt } from '../data/pool-market.ts';
import type { PoolDefinition } from '../data/pools.ts';
import { FUNDS, NATIVE_USD } from '../data/zap-quote.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';

const STABLE = new Set(['USDC', 'USDT', 'USDG']);
const TIER_ORDER = { native: 0, stable: 1, trusted: 2 } as const;

const same = (a: string, b: string) => (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Every token of the registry on `chain`, in the order the picker opens with. */
export const registryOf = (market: readonly PoolDefinition[], chain: ChainSlug, now: number): RegistryToken[] => {
  const funds = FUNDS[chain] ?? { native: 'ETH', wrapped: ['WETH'], stable: 'USDC' };
  const solana = chain === 'solana';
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
          ...token,
          tier: stable ? 'stable' : 'trusted',
          priceUsd: observed(stable ? 1 : usd),
        },
      });
    }
  }
  const native: RegistryToken = {
    chain,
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
    logo: null,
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
const registryToken = (tokens: readonly RegistryToken[], ref: string, market: readonly PoolDefinition[] = []) => {
  if (ref === 'native') return tokens.find((token) => token.address === null) ?? null;
  const listed = tokens.find((token) => token.address !== null && same(token.address, ref));
  if (listed) return listed;
  const native = tokens.find((token) => token.address === null);
  for (const pool of market) {
    if (pool.identity.chain !== tokens[0]?.chain) continue;
    for (const token of [pool.base, pool.quote]) {
      if (token.address === null || !same(token.address, ref)) continue;
      const chain = FUNDS[pool.identity.chain];
      if (native && (token.symbol === chain?.native || chain?.wrapped.includes(token.symbol))) return native;
      return tokens.find((entry) => entry.symbol === token.symbol) ?? null;
    }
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

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * One token by its address. A registry token is itself, verified. Any other well-formed address is a fixture of an
 * unverified token, so the warning and the acknowledgement can be tried: an address ending in `dead` is a honeypot,
 * one ending in `0000` has no security answer; both block a swap. Null when the address is not one of the chain's.
 */
export const lookupToken = (
  market: readonly PoolDefinition[],
  chain: ChainSlug,
  address: string,
  now: number,
): TokenPage | null => {
  const registry = registryOf(market, chain, now);
  const listed = registryToken(registry, address, market);
  const solana = chain === 'solana';
  if (listed) {
    const { tier, priceUsd, ...token } = listed;
    return {
      token,
      tier,
      security: { status: 'exact', value: { checks: [], ...TAXES, ...HOLDERS }, observedAt: now },
      priceUsd,
      ...declaredOf(now, true),
      asOf: now,
    };
  }
  if (!(solana ? SOLANA_ADDRESS : EVM_ADDRESS).test(address)) return null;
  const lower = address.toLowerCase();
  const risk = lower.endsWith('dead') ? 'danger' : 'none';
  return {
    token: { chain, address, symbol: 'UNLISTED', name: 'Unlisted token', logo: null, decimals: solana ? 6 : 18 },
    tier: null,
    security: lower.endsWith('0000')
      ? { status: 'unavailable', reason: 'The security feed has no answer for this token.' }
      : {
          status: 'exact',
          value: { checks: [{ check: 'honeypot', risk, source: 'simulation' }], ...TAXES, ...HOLDERS },
          observedAt: now,
        },
    priceUsd: { status: 'exact', value: '0.01', observedAt: now },
    ...declaredOf(now, false),
    asOf: now,
  };
};

const UNREAD = { source: null, value: { status: 'unavailable', reason: 'unread' } } as const;
const TAXES = { buyTaxPercent: UNREAD, sellTaxPercent: UNREAD } as const;
const HOLDERS = { holders: null, topHoldersPercent: null, lockedLiquidityPercent: null } as const;

/** What a third party declared about a token: a listed one has a description and a site, any other nothing. */
const declaredOf = (now: number, listed: boolean) => {
  const stamp = { source: 'geckoterminal', observedAt: now };
  return {
    description: listed ? { ...stamp, value: 'A token of the verified registry.' } : null,
    links: listed ? { ...stamp, value: [{ label: 'Website', url: 'https://example.com/' }] } : null,
    socials: null,
    tags: listed ? { ...stamp, value: ['registry'] } : null,
    creators: null,
    launchpad: null,
  };
};

/** Why a token may not be swapped even when acknowledged, or null: a `danger` check, or no security answer at all. */
export const swapBlockOf = (found: TokenPage): string | null => {
  if (found.security.status !== 'exact' && found.security.status !== 'stale')
    return `${found.token.symbol} has no security answer, so it cannot be swapped.`;
  return found.security.value.checks.some((check) => check.risk === 'danger')
    ? `${found.token.symbol} failed a security check, so it cannot be swapped.`
    : null;
};

export const tokenLookup = (
  market: readonly PoolDefinition[],
  scenario: Scenario,
  chain: ChainSlug,
  address: string,
  now: number,
): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The token could not be read.');
  const found = lookupToken(market, chain, address, now);
  if (!found) return error(404, 'not_found', 'No token is at this address.');
  return { status: 200, body: tokenPageSchema.parse(found) };
};
