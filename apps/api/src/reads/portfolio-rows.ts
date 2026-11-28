import type { PrivateClient } from '../auth/db.ts';
import { wireChain } from './chain.ts';
import type { Freshness } from './figure.ts';
import { CLOSED, type ClosedRow, closedResult, percentOf, poolRefs, type ResultRow, storedUsd } from './portfolio.ts';
import { tokenRef } from './token-page.ts';

type Group = 'token' | 'pair' | 'pool' | 'position';

export type RowsQuery = Readonly<{
  chainNo: number | null;
  from: Date;
  to: Date;
  group: Group;
  limit: number;
  offset: number;
  fresh: Freshness;
}>;

type Aggregate = {
  key: string;
  pool_id: string;
  closed: number;
  wins: number;
  last: string;
  capital: string | null;
  exit: string | null;
  fees: string | null;
  realized: string | null;
  gas: string | null;
  net: string | null;
  partial: boolean;
  chains: string[];
};

// The closed holdings of the period, keyed by the group. A pair is the pool's pair and a token is either of its two
// tokens (a position counts under each). A sum is given only when every holding of the group has the figure: one
// unvalued holding leaves the group's figure unvalued (NULL), never a partial sum shown as whole.
const KEY = {
  pool: 'c.pool_id',
  pair: 'c.pair_id',
  token: 'k.key',
} as const;

const FROM_CLOSED = `
WITH closed AS (
  SELECT h.id, p.pool_id, p.pair_id, p.token0_id, p.token1_id, p.chain_no, h.closed_at, h.capital_usd, h.exit_usd,
    h.fees_usd, h.realized_usd, h.gas_usd, h.net_usd, h.partial
  FROM portfolio.holdings h
  JOIN market.positions pos ON pos.position_id = h.position_id
  JOIN market.pools p ON p.pool_id = pos.pool_id
  WHERE h.status = 'closed' AND h.closed_at >= $1 AND h.closed_at < $2 AND ($3::smallint IS NULL OR p.chain_no = $3))`;

const whole = (column: string) =>
  `CASE WHEN count(c.${column}) = count(*) THEN sum(c.${column})::text END AS ${column.replace('_usd', '')}`;

const aggregateSql = (group: Exclude<Group, 'position'>) => `${FROM_CLOSED}
SELECT ${KEY[group]}::text AS key, min(c.pool_id)::text AS pool_id, count(*)::int AS closed,
  count(*) FILTER (WHERE c.net_usd > 0)::int AS wins, extract(epoch FROM max(c.closed_at))::bigint::text AS last,
  ${['capital_usd', 'exit_usd', 'fees_usd', 'realized_usd', 'gas_usd', 'net_usd'].map(whole).join(',\n  ')},
  bool_or(c.partial) AS partial,
  array_agg(DISTINCT ch.caip2) AS chains
FROM closed c ${group === 'token' ? 'CROSS JOIN LATERAL unnest(ARRAY[c.token0_id, c.token1_id]) AS k(key)' : ''}
JOIN network.chains ch ON ch.chain_no = c.chain_no AND ch.enabled
GROUP BY ${KEY[group]}
ORDER BY sum(c.net_usd) DESC NULLS LAST, ${KEY[group]}
LIMIT $4 OFFSET $5`;

const TOKENS = `
SELECT t.token_id::text AS id, ch.caip2, t.address, t.symbol, t.name, t.logo_url, t.decimals
FROM asset.tokens t JOIN network.chains ch ON ch.chain_no = t.chain_no
WHERE t.token_id = ANY($1)`;

/**
 * One page of the period's closed results, grouped. `limit + 1` rows are read so the caller knows whether another page
 * follows; a group whose pool or token has no valid reference (no symbol, name or decimals) is left out.
 */
export async function resultRows(client: PrivateClient, q: RowsQuery): Promise<{ rows: ResultRow[]; more: boolean }> {
  if (q.group === 'position') {
    const read = (
      await client.query<ClosedRow>(
        `${CLOSED} AND h.closed_at >= $1 AND h.closed_at < $2 AND ($3::smallint IS NULL OR p.chain_no = $3)
         ORDER BY h.net_usd DESC NULLS LAST, h.id LIMIT $4 OFFSET $5`,
        [q.from, q.to, q.chainNo, q.limit + 1, q.offset],
      )
    ).rows;
    const pools = await poolRefs(client, [...new Set(read.map((row) => row.pool_id))], q.fresh);
    return {
      rows: read.slice(0, q.limit).flatMap((row) => {
        const pool = pools.get(row.pool_id);
        return pool ? [closedResult(row, pool)] : [];
      }),
      more: read.length > q.limit,
    };
  }
  const { group } = q;
  const read = (await client.query<Aggregate>(aggregateSql(group), [q.from, q.to, q.chainNo, q.limit + 1, q.offset]))
    .rows;
  const page = read.slice(0, q.limit);
  const pools = await poolRefs(client, [...new Set(page.map((row) => row.pool_id))], q.fresh);
  const tokens =
    group === 'token'
      ? new Map(
          (
            await client.query<Parameters<typeof tokenRef>[0] & { id: string }>(TOKENS, [page.map((r) => r.key)])
          ).rows.map((row) => [row.id, tokenRef(row)] as const),
        )
      : new Map<string, ReturnType<typeof tokenRef>>();
  const rows = page.flatMap((row): ResultRow[] => {
    const pool = pools.get(row.pool_id);
    const last = Number(row.last);
    const subject = subjectOf(group, row, pool, tokens.get(row.key) ?? null);
    if (!subject) return [];
    const usd = (value: string | null) => storedUsd(value, last, 'a result of the group is not valued yet');
    return [
      {
        key: `${group}:${row.key}`,
        subject,
        capitalUsd: usd(row.capital),
        exitUsd: usd(row.exit),
        feesUsd: usd(row.fees),
        realizedUsd: usd(row.realized),
        gasUsd: usd(row.gas),
        netUsd: usd(row.net),
        feesPercent: percentOf(row.fees, row.capital, last),
        netPercent: percentOf(row.net, row.capital, last),
        closed: row.closed,
        wins: row.wins,
        partial: row.partial || [row.capital, row.exit, row.fees, row.realized, row.gas, row.net].includes(null),
      },
    ];
  });
  return { rows, more: read.length > q.limit };
}

type Subject = ResultRow['subject'];
function subjectOf(
  group: Exclude<Group, 'position'>,
  row: Aggregate,
  pool: Extract<Subject, { kind: 'pool' }>['pool'] | undefined,
  token: ReturnType<typeof tokenRef>,
): Subject | undefined {
  if (group === 'token') return token ? { kind: 'token', token } : undefined;
  if (!pool) return undefined;
  if (group === 'pool') return { kind: 'pool', pool };
  return { kind: 'pair', base: pool.base, quote: pool.quote, chains: row.chains.map(wireChain) };
}
