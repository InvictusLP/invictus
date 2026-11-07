import { decimal, SECURITY_CHECKS, SECURITY_SOURCES, type TokenPage } from '@invictus/contracts';
import { createRatio, formatRatio } from '@invictus/core';
import { findingsSchema } from '@invictus/providers';
import { addressText } from './address.ts';
import { wireChain } from './chain.ts';
import { type Freshness, figure, missing, priceFigure } from './figure.ts';

type Maybe<T> = T | null;
type Security = Extract<TokenPage['security'], { value: unknown }>['value'];
type Source = (typeof SECURITY_SOURCES)[number];

/** The token and its price, as `asset.tokens`, `asset.groups` and `asset.prices` store them. */
export type TokenRow = {
  caip2: string;
  address: Maybe<Buffer>;
  symbol: Maybe<string>;
  name: Maybe<string>;
  logo_url: Maybe<string>;
  decimals: Maybe<number>;
  standard: string;
  trust_tier: string;
  group_class: Maybe<string>;
  price: Maybe<string>;
  state: Maybe<string>;
  reason: Maybe<string>;
  at: Maybe<string>;
};

/** What `market.pool_risks` says about a pool's locked liquidity, checked at `at` (Unix seconds). */
export type LockedLiquidity = { source: Source; percent: string; at: number };

/** One checker's row of `asset.risks`, with its check time in Unix seconds. */
export type RiskRow = {
  source: string;
  buy_tax_bps: Maybe<number>;
  sell_tax_bps: Maybe<number>;
  findings: unknown;
  at: string;
};

const LOGO = /^[0-9a-f]{64}$/;
const sources: readonly string[] = SECURITY_SOURCES;
const checks: readonly string[] = SECURITY_CHECKS;
const SEVERITY = { none: 0, caution: 1, danger: 2 } as const;

/** The token as the wire names it, or undefined when it lacks a symbol, a name or decimals. */
export function tokenRef(
  row: Pick<TokenRow, 'caip2' | 'address' | 'symbol' | 'name' | 'logo_url' | 'decimals'>,
): Maybe<TokenPage['token']> {
  if (!row.symbol || !row.name || row.decimals === null) return null;
  return {
    chain: wireChain(row.caip2),
    address: row.address ? addressText(row.caip2, row.address) : null,
    symbol: row.symbol,
    name: row.name,
    logo: row.logo_url && LOGO.test(row.logo_url) ? row.logo_url : null,
    decimals: row.decimals,
  };
}

const percentOf = (bps: number) => formatRatio(createRatio(BigInt(bps), 100n), 2, 'toward-zero');

/**
 * What the checkers' rows say together. A check no row answered is left out, never passed; two rows that answer one
 * check keep the worse risk. A tax comes from the first row that read it, with that row's source, and is `unavailable`
 * (`unread`) otherwise; so are the holder figures. A row whose source or findings are not known, or that says it has
 * no answer, is ignored, and so is a holder percentage that is not a decimal (its row's checks still count). The rows
 * arrive ordered by source, so which reading wins a tie never depends on the plan. The figure is as old as the oldest
 * reading it rests on, so one old check makes the whole figure `stale`.
 */
function security(
  rows: readonly RiskRow[],
  locked: Maybe<LockedLiquidity>,
  fresh: Freshness,
): Maybe<{ value: Security; at: number }> {
  const answered: { source: Source; row: RiskRow; findings: ReturnType<typeof findingsSchema.parse> }[] = [];
  for (const row of rows) {
    const parsed = findingsSchema.safeParse(row.findings);
    if (sources.includes(row.source) && parsed.success && parsed.data.unavailable === undefined)
      answered.push({ source: row.source as Source, row, findings: parsed.data });
  }
  if (answered.length === 0 && locked === null) return null;
  const worst = new Map<string, { risk: keyof typeof SEVERITY; source: Source }>();
  for (const { source, findings } of answered)
    for (const { check, risk } of findings.checks) {
      const seen = worst.get(check);
      if (checks.includes(check) && (!seen || SEVERITY[risk] > SEVERITY[seen.risk])) worst.set(check, { risk, source });
    }
  const tax = (field: 'buy_tax_bps' | 'sell_tax_bps') => {
    const hit = answered.find(({ row }) => row[field] !== null);
    return hit
      ? { source: hit.source, value: figure(percentOf(hit.row[field] as number), hit.row.at, 'unread', fresh) }
      : { source: null, value: { status: 'unavailable' as const, reason: 'unread' } };
  };
  const holder = <T>(pick: (findings: (typeof answered)[number]['findings']) => T | undefined) => {
    const hit = answered.find(({ findings }) => pick(findings) !== undefined);
    return hit ? { source: hit.source, value: pick(hit.findings) as T } : null;
  };
  return {
    value: {
      checks: [...worst]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([check, { risk, source }]) => ({
          check: check as (typeof SECURITY_CHECKS)[number],
          risk,
          source,
        })),
      buyTaxPercent: tax('buy_tax_bps'),
      sellTaxPercent: tax('sell_tax_bps'),
      holders: holder((findings) => findings.holders),
      topHoldersPercent: holder((findings) =>
        findings.topHoldersPercent !== undefined && decimal.safeParse(findings.topHoldersPercent).success
          ? findings.topHoldersPercent
          : undefined,
      ),
      lockedLiquidityPercent: locked ? { source: locked.source, value: locked.percent } : null,
    },
    at: Math.min(...answered.map(({ row }) => Number(row.at)), ...(locked ? [locked.at] : [])),
  };
}

/** Why there is no security figure: what a checker said about having none, else that none has answered. */
function noAnswer(rows: readonly RiskRow[]): string {
  for (const { findings } of rows) {
    const parsed = findingsSchema.safeParse(findings);
    if (parsed.success && parsed.data.unavailable !== undefined) return parsed.data.unavailable;
  }
  return 'no security checker has answered yet';
}

/** A token's security as the checkers stored it, with a pool's locked liquidity when it is a pool's; see `security`. */
export function securityFigure(
  rows: readonly RiskRow[],
  locked: Maybe<LockedLiquidity>,
  fresh: Freshness,
): TokenPage['security'] {
  const read = security(rows, locked, fresh);
  return read ? figure(read.value, String(read.at), '', fresh) : missing(noAnswer(rows));
}

/**
 * The token page from its stored rows. The tier is the registry's (null off it); security is `unavailable` until a
 * checker has answered; what third parties declare about a token has no stored source and time yet, so it is null.
 * `undefined` for a token without a symbol, a name or decimals, which has no valid page.
 */
export function tokenPage(
  row: TokenRow,
  risks: readonly RiskRow[],
  fresh: Freshness,
  securityStaleAfter: number,
): TokenPage | undefined {
  const token = tokenRef(row);
  if (!token) return undefined;
  return {
    token,
    tier:
      row.standard === 'native'
        ? 'native'
        : row.trust_tier !== 'trusted'
          ? null
          : row.group_class === 'stable'
            ? 'stable'
            : 'trusted',
    security: securityFigure(risks, null, { now: fresh.now, staleAfter: securityStaleAfter }),
    priceUsd: priceFigure(row, fresh),
    description: null,
    links: null,
    socials: null,
    tags: null,
    creators: null,
    launchpad: null,
    asOf: fresh.now,
  };
}
