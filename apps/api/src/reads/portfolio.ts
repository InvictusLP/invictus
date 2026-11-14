import type { Measured, PortfolioCalendar } from '@invictus/contracts';
import {
  CHAIN_SLUGS,
  type ChainSlug,
  chainIdOf,
  createRatio,
  divideRatios,
  formatRatio,
  multiplyRatios,
  parseRatio,
} from '@invictus/core';
import type { PrivateClient } from '../auth/db.ts';
import { AppError } from '../http/problem.ts';
import { addressText, fromBase58 } from './address.ts';
import { wireChain } from './chain.ts';
import { CARD_COLUMNS, CARD_JOINS, WINDOW_COLUMNS } from './discover.ts';
import type { Freshness } from './figure.ts';
import { type CardRow, poolSummary } from './pool-card.ts';

export type ResultRow = PortfolioCalendar['closed'][number];
type Pool = Extract<ResultRow['subject'], { kind: 'position' }>['pool'];

/** The pool as a position's row names it: its identity, tokens and fee, from the stored card. */
export async function poolRefs(
  client: PrivateClient,
  poolIds: readonly string[],
  fresh: Freshness,
): Promise<Map<string, Pool>> {
  if (poolIds.length === 0) return new Map();
  const { rows } = await client.query<CardRow>(
    `SELECT ${CARD_COLUMNS}, ${WINDOW_COLUMNS} FROM market.pool_cards c ${CARD_JOINS}
     LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = '1d'
     WHERE c.pool_id = ANY($1)`,
    [[...poolIds]],
  );
  const refs = new Map<string, Pool>();
  for (const row of rows) {
    const summary = poolSummary(row, fresh);
    if (summary)
      refs.set(row.pool_id, {
        identity: summary.identity,
        base: summary.base,
        quote: summary.quote,
        feePercent: summary.feePercent,
        spacing: summary.spacing,
      });
  }
  return refs;
}

/**
 * A position on the wire: its pool and its reference in the pool, `chain:protocol:variant:deployment:poolKey:ref`, no
 * part holding a colon. An EVM reference is the position token's number in decimal, a Solana one its account in base58.
 */
export const positionIdOf = (row: {
  caip2: string;
  protocol: string;
  variant: string;
  deployment: string;
  pool_ref: Buffer;
  position_ref: Buffer;
}): string =>
  [
    wireChain(row.caip2),
    row.protocol,
    row.variant,
    row.deployment,
    addressText(row.caip2, row.pool_ref),
    row.caip2.startsWith('solana:')
      ? addressText(row.caip2, row.position_ref)
      : BigInt(`0x${row.position_ref.toString('hex') || '0'}`).toString(),
  ].join(':');

/** A stored USD figure as a measured one: the value as written, or why it is not there. */
export const storedUsd = (value: string | null, at: number, reason: string): Measured<string> =>
  value === null ? { status: 'unavailable', reason } : { status: 'exact', value, observedAt: at };

/** `part` over `whole` in percent to four places toward zero; unavailable without a whole to compare to. */
export function percentOf(part: string | null, whole: string | null, at: number): Measured<string> {
  if (part === null || whole === null)
    return { status: 'unavailable', reason: 'a figure of the position is not valued' };
  const base = parseRatio(whole);
  if (base.numerator === 0n) return { status: 'unavailable', reason: 'no capital to compare to' };
  const ratio = multiplyRatios(divideRatios(parseRatio(part), base), createRatio(100n, 1n));
  return { status: 'exact', value: formatRatio(ratio, 4, 'toward-zero'), observedAt: at };
}

/** A closed holding with its pool and position, as `CLOSED` reads it. */
export type ClosedRow = {
  pool_id: string;
  caip2: string;
  protocol: string;
  variant: string;
  deployment: string;
  pool_ref: Buffer;
  position_ref: Buffer;
  opened: string;
  closed: string;
  capital: string | null;
  exit: string | null;
  fees: string | null;
  realized: string | null;
  gas: string | null;
  net: string | null;
  partial: boolean;
};

/** The columns and joins that read closed holdings; the caller adds its own WHERE, ORDER and LIMIT. */
export const CLOSED = `
SELECT p.pool_id::text AS pool_id, ch.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment, p.pool_ref,
  pos.position_ref, extract(epoch FROM h.opened_at)::bigint::text AS opened,
  extract(epoch FROM h.closed_at)::bigint::text AS closed, h.capital_usd::text AS capital, h.exit_usd::text AS exit,
  h.fees_usd::text AS fees, h.realized_usd::text AS realized, h.gas_usd::text AS gas, h.net_usd::text AS net, h.partial
FROM portfolio.holdings h
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
WHERE h.status = 'closed'`;

/** One closed holding as a result row of its position. A figure the ledger could not value is unavailable, never 0. */
export function closedResult(row: ClosedRow, pool: Pool): ResultRow {
  const closedAt = Number(row.closed);
  const usd = (value: string | null) => storedUsd(value, closedAt, 'the position is not valued yet');
  const id = positionIdOf(row);
  const net = row.net === null ? null : parseRatio(row.net);
  return {
    key: id,
    subject: {
      kind: 'position',
      id,
      pool,
      openedAt: Number(row.opened),
      closedAt,
      heldSeconds: closedAt - Number(row.opened),
    },
    capitalUsd: usd(row.capital),
    exitUsd: usd(row.exit),
    feesUsd: usd(row.fees),
    realizedUsd: usd(row.realized),
    gasUsd: usd(row.gas),
    netUsd: usd(row.net),
    feesPercent: percentOf(row.fees, row.capital, closedAt),
    netPercent: percentOf(row.net, row.capital, closedAt),
    closed: 1,
    wins: net !== null && net.numerator > 0n ? 1 : 0,
    partial: row.partial,
  };
}

/** What a wire position id names, as the stored rows hold it; undefined for text that is no position id. */
export type PositionRef = Readonly<{
  caip2: string;
  protocol: string;
  variant: string;
  deployment: string;
  poolRef: Buffer;
  positionRef: Buffer;
}>;

const EVM_POOL = /^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

/** The inverse of `positionIdOf`: six parts, an EVM token number in decimal or a Solana account in base58. */
export function parsePositionId(id: string): PositionRef | undefined {
  const parts = id.split(':');
  if (parts.length !== 6) return undefined;
  const [chain, protocol = '', variant = '', deployment = '', poolKey = '', ref = ''] = parts;
  if (!(CHAIN_SLUGS as readonly string[]).includes(chain ?? '')) return undefined;
  const slug = chain as ChainSlug;
  if (slug === 'solana') {
    const pool = fromBase58(poolKey);
    const position = fromBase58(ref);
    return pool && position
      ? { caip2: chainIdOf(slug), protocol, variant, deployment, poolRef: pool, positionRef: position }
      : undefined;
  }
  if (!EVM_POOL.test(poolKey) || !/^\d{1,78}$/.test(ref)) return undefined;
  const hex = BigInt(ref).toString(16);
  return {
    caip2: chainIdOf(slug),
    protocol,
    variant,
    deployment,
    poolRef: Buffer.from(poolKey.slice(2), 'hex'),
    positionRef: Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, 'hex'),
  };
}

const DAY_S = 86_400;

/** The UTC days of a period ending with today: `from` is the start of its first day, `to` the start of tomorrow. */
export function periodOf(days: number, nowSeconds: number): { from: Date; to: Date } {
  const to = (Math.floor(nowSeconds / DAY_S) + 1) * DAY_S;
  return { from: new Date((to - days * DAY_S) * 1000), to: new Date(to * 1000) };
}

/** The stored number of an enabled chain by its wire slug, null for every chain; an unknown chain is a 404. */
export async function chainNoOf(client: PrivateClient, chain: ChainSlug | undefined): Promise<number | null> {
  if (chain === undefined) return null;
  const { rows } = await client.query<{ chain_no: number }>(
    'SELECT chain_no FROM network.chains WHERE caip2 = $1 AND enabled',
    [chainIdOf(chain)],
  );
  if (rows[0] === undefined) throw new AppError(404, 'not_found', 'No such chain');
  return rows[0].chain_no;
}

/** `total` over `count` to six places toward zero; unavailable without a total or with nothing to average. */
export function averageOf(total: string | null, count: number, at: number): Measured<string> {
  if (total === null || count === 0)
    return { status: 'unavailable', reason: 'no valued position closed in the period' };
  const mean = divideRatios(parseRatio(total), createRatio(BigInt(count), 1n));
  return { status: 'exact', value: formatRatio(mean, 6, 'toward-zero'), observedAt: at };
}
