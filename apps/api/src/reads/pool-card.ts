import { figureSourcesSchema, type Measured, type PoolSummary } from '@invictus/contracts';
import { createRatio, divideRatios, formatRatio, multiplyRatios, parseRatio, subtractRatios } from '@invictus/core';
import { addressText } from './address.ts';

type Maybe<T> = T | null;

/** One row of `CARD_COLUMNS` and `WINDOW_COLUMNS`; a figure is exact decimal text, null when missing. */
export type CardRow = {
  pool_id: string;
  caip2: string;
  protocol: string;
  variant: string;
  deployment: string;
  pool_model: 'contract' | 'singleton' | 'account';
  pool_ref: Buffer;
  fee_ppb: Maybe<string>;
  spacing: Maybe<number>;
  family: 'reserve' | 'tick' | 'bin' | 'ranged';
  has_hook: boolean;
  hook: Maybe<Buffer>;
  launchpad_slug: Maybe<string>;
  launchpad_name: Maybe<string>;
  tags: PoolSummary['tags'];
  pool_created_at: Maybe<string>;
  token_created_at: Maybe<string>;
  price_usd: Maybe<string>;
  market_cap_usd: Maybe<string>;
  fdv_usd: Maybe<string>;
  circulating_pct: Maybe<string>;
  tvl_usd: Maybe<string>;
  gaps: Record<string, string>;
  sources: { exclusions?: Maybe<string>; figures?: unknown };
  as_of: string;
  base_address: Maybe<Buffer>;
  base_symbol: Maybe<string>;
  base_name: Maybe<string>;
  base_logo: Maybe<string>;
  base_decimals: Maybe<number>;
  quote_address: Maybe<Buffer>;
  quote_symbol: Maybe<string>;
  quote_name: Maybe<string>;
  quote_logo: Maybe<string>;
  quote_decimals: Maybe<number>;
  price_change_pct: Maybe<string>;
  volume_usd: Maybe<string>;
  volume_prev_usd: Maybe<string>;
  fees_usd: Maybe<string>;
  fees_prev_usd: Maybe<string>;
  window_tvl_usd: Maybe<string>;
  tvl_prev_usd: Maybe<string>;
  fee_apr: Maybe<string>;
  fee_apr_prev: Maybe<string>;
  trend: Maybe<string[]>;
  window_as_of: Maybe<string>;
};

export type Freshness = { readonly now: number; readonly staleAfter: number };

const LOGO = /^[0-9a-f]{64}$/;
const PPB = 10_000_000n;

const missing = (reason: string): Measured<never> => ({ status: 'unavailable', reason });

/** A stored figure read at `at` (Unix seconds): exact while fresh, stale past the bound, absent with its reason. */
function figure<T>(value: Maybe<T>, at: Maybe<string>, reason: string, { now, staleAfter }: Freshness): Measured<T> {
  if (value === null || at === null) return missing(reason);
  const observedAt = Number(at);
  return { status: now - observedAt > staleAfter ? 'stale' : 'exact', value, observedAt };
}

/** `current` against `previous` in percent, to four places toward zero; no change is stated when there is no base. */
export function percentChange(current: Maybe<string>, previous: Maybe<string>): Maybe<string> {
  if (current === null || previous === null) return null;
  const base = parseRatio(previous);
  if (base.numerator === 0n) return null;
  const change = divideRatios(subtractRatios(parseRatio(current), base), base);
  return formatRatio(multiplyRatios(change, createRatio(100n, 1n)), 4, 'toward-zero');
}

/** The pool's identity, token references and fee in the shapes the contract names them. */
function poolIdentity(row: Pick<CardRow, 'caip2' | 'protocol' | 'variant' | 'deployment' | 'pool_model' | 'pool_ref'>) {
  const kind = row.pool_model === 'contract' ? 'address' : row.pool_model === 'singleton' ? 'id' : 'account';
  return {
    chain: row.caip2,
    protocol: row.protocol,
    variant: row.variant,
    deployment: row.deployment,
    poolKey: { kind, value: addressText(row.caip2, row.pool_ref) },
  } as const;
}

function token(row: CardRow, side: 'base' | 'quote'): PoolSummary['base'] | undefined {
  const symbol = row[`${side}_symbol`];
  const name = row[`${side}_name`];
  const decimals = row[`${side}_decimals`];
  if (!symbol || !name || decimals === null) return undefined;
  const address = row[`${side}_address`];
  const logo = row[`${side}_logo`];
  return {
    chain: row.caip2,
    address: address ? addressText(row.caip2, address) : null,
    symbol,
    name,
    logo: logo && LOGO.test(logo) ? logo : null,
    decimals,
  };
}

/**
 * A list row from a stored card and window. Every figure is as old as its row and `unavailable` with the stored reason
 * when it is missing; the supply-based figures stay unavailable until the token's exclusions were reviewed. A pool
 * whose tokens lack a symbol, name or decimals has no valid row and is left out (undefined).
 */
export function poolSummary(row: CardRow, fresh: Freshness): PoolSummary | undefined {
  const base = token(row, 'base');
  const quote = token(row, 'quote');
  if (!base || !quote) return undefined;
  const card = (value: Maybe<string>, field: string) =>
    figure(value, row.as_of, row.gaps[field] ?? 'not computed yet', fresh);
  const windowed = (value: Maybe<string>, reason = 'no figure for this timeframe') =>
    figure(value, row.window_as_of, reason, fresh);
  const reviewed = row.sources.exclusions != null;
  const supply = (value: Maybe<string>, field: string) =>
    reviewed ? card(value, field) : missing('circulating supply is not reviewed yet');
  const change = (current: Maybe<string>, previous: Maybe<string>) =>
    windowed(percentChange(current, previous), 'no earlier figure to compare');
  const figures = figureSourcesSchema.safeParse(row.sources.figures);
  const createdAt = (at: Maybe<string>, reason: string) =>
    figure(at === null ? null : Number(at), row.as_of, reason, fresh);
  return {
    identity: poolIdentity(row),
    base,
    quote,
    feePercent:
      row.fee_ppb === null
        ? missing('the fee is not stored')
        : figure(formatRatio(createRatio(BigInt(row.fee_ppb), PPB), 7, 'toward-zero'), row.as_of, '', fresh),
    spacing:
      row.spacing === null || (row.family !== 'tick' && row.family !== 'bin')
        ? null
        : { kind: row.family === 'tick' ? 'tick-spacing' : 'bin-step', value: row.spacing },
    launchpad: row.launchpad_slug && row.launchpad_name ? { id: row.launchpad_slug, name: row.launchpad_name } : null,
    hook: row.hook ? { address: addressText(row.caip2, row.hook) } : null,
    tags: row.tags,
    createdAt: createdAt(row.pool_created_at, 'the creation time is not known'),
    tokenCreatedAt: createdAt(row.token_created_at, 'the creation time is not known'),
    priceUsd: card(row.price_usd, 'price_usd'),
    priceChangePercent: windowed(row.price_change_pct),
    marketCapUsd: supply(row.market_cap_usd, 'market_cap_usd'),
    marketCapChangePercent: missing('not stored'),
    fdvUsd: card(row.fdv_usd, 'fdv_usd'),
    circulatingPercent: supply(row.circulating_pct, 'circulating_pct'),
    tvlUsd: card(row.tvl_usd, 'tvl_usd'),
    tvlChangePercent: change(row.window_tvl_usd, row.tvl_prev_usd),
    volumeUsd: windowed(row.volume_usd),
    volumeChangePercent: change(row.volume_usd, row.volume_prev_usd),
    feesUsd: windowed(row.fees_usd),
    feesChangePercent: change(row.fees_usd, row.fees_prev_usd),
    feeAprPercent: windowed(row.fee_apr),
    feeAprChangePercent: change(row.fee_apr, row.fee_apr_prev),
    trend:
      row.trend && row.trend.length >= 2
        ? figure(row.trend, row.window_as_of, '', fresh)
        : missing('no price trend for this timeframe'),
    sources: {
      supply: {
        method: row.caip2.startsWith('solana:') ? 'spl-mint-supply' : 'erc20-total-supply',
        exclusions: row.sources.exclusions ?? null,
      },
      figures: figures.success ? figures.data : {},
    },
  };
}
