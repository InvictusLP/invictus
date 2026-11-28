import { handler } from '../../http/bind.ts';
import { averageOf, chainNoOf, percentOf, periodOf, storedUsd } from '../../reads/portfolio.ts';
import { resultRows } from '../../reads/portfolio-rows.ts';
import { PERIOD_DAYS, ROWS_PER_PAGE } from './history.ts';

const CLOSES_SHOWN = 200;

// Totals of the period's closed holdings: a sum is given only when every holding has the figure.
const TOTALS = `
SELECT count(*)::int AS closed, count(*) FILTER (WHERE h.net_usd > 0)::int AS wins,
  CASE WHEN count(h.capital_usd) = count(*) THEN sum(h.capital_usd)::text END AS capital,
  CASE WHEN count(h.fees_usd) = count(*) THEN sum(h.fees_usd)::text END AS fees,
  CASE WHEN count(h.realized_usd) = count(*) THEN sum(h.realized_usd)::text END AS realized,
  CASE WHEN count(h.net_usd) = count(*) THEN sum(h.net_usd)::text END AS net,
  count(DISTINCT pos.position_id)::int AS positions, count(DISTINCT p.pool_id)::int AS pools,
  count(DISTINCT p.pair_id)::int AS pairs,
  (SELECT count(DISTINCT t) FROM unnest(array_agg(p.token0_id) || array_agg(p.token1_id)) t)::int AS tokens
FROM portfolio.holdings h
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id
WHERE h.status = 'closed' AND h.closed_at >= $1 AND h.closed_at < $2 AND ($3::smallint IS NULL OR p.chain_no = $3)`;
const OPENED = `
SELECT count(*)::int AS n FROM portfolio.holdings h
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id
WHERE h.opened_at >= $1 AND h.opened_at < $2 AND ($3::smallint IS NULL OR p.chain_no = $3)`;
const VOLUME = `
SELECT CASE WHEN count(*) > 0 AND count(volume_usd) = count(*) THEN sum(volume_usd)::text END AS volume
FROM portfolio.days WHERE chain_no IS NOT DISTINCT FROM $3::smallint AND day >= $1::timestamptz::date AND day < $2::timestamptz::date`;
const DAYS = `
SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS realized, profit_usd::text AS profit,
  loss_usd::text AS loss, closed, partial,
  CASE WHEN count(realized_usd) OVER (ORDER BY day) = row_number() OVER (ORDER BY day)
    THEN sum(realized_usd) OVER (ORDER BY day)::text END AS cumulative
FROM portfolio.days
WHERE chain_no IS NOT DISTINCT FROM $3::smallint AND day >= $1::timestamptz::date AND day < $2::timestamptz::date
ORDER BY day`;
const CLOSES = `
SELECT extract(epoch FROM h.closed_at - h.opened_at)::bigint AS held, h.capital_usd::text AS capital,
  h.net_usd::text AS net, extract(epoch FROM h.closed_at)::bigint AS at
FROM portfolio.holdings h
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id
WHERE h.status = 'closed' AND h.closed_at >= $1 AND h.closed_at < $2 AND ($3::smallint IS NULL OR p.chain_no = $3)
ORDER BY h.closed_at DESC, h.id DESC LIMIT ${CLOSES_SHOWN}`;
const AS_OF = `
SELECT extract(epoch FROM as_of)::bigint::text AS at FROM portfolio.totals WHERE chain_no IS NOT DISTINCT FROM $1::smallint`;

// The best and the worst valued day of the period, compared exactly in SQL (never as floats).
const EXTREME = (order: 'DESC' | 'ASC') => `
SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS value FROM portfolio.days
WHERE chain_no IS NOT DISTINCT FROM $3::smallint AND day >= $1::timestamptz::date AND day < $2::timestamptz::date
  AND realized_usd IS NOT NULL AND NOT partial
ORDER BY realized_usd ${order}, day LIMIT 1`;

type Day = {
  day: string;
  realized: string | null;
  profit: string | null;
  loss: string | null;
  closed: number;
  partial: boolean;
  cumulative: string | null;
};
type Totals = {
  closed: number;
  wins: number;
  capital: string | null;
  fees: string | null;
  realized: string | null;
  net: string | null;
  positions: number;
  pools: number;
  pairs: number;
  tokens: number;
};

/**
 * The results of a period (7, 14 or 30 UTC days, 30 without one), for every chain or one: totals of the closed
 * positions, the days from the rollup with a running total, the best and worst day, and the first page of results
 * grouped as asked. A figure that any closed position of the period could not value is unavailable, never a partial
 * sum; figures from the rollup carry its time, and are unavailable until it is built.
 */
export const getPortfolioPerformance = handler(
  'getPortfolioPerformance',
  async ({ settings, clock }, { query }, call) => {
    const now = Math.floor(clock.now() / 1000);
    const period = query.period ?? '30d';
    const group = query.group ?? 'position';
    const { from, to } = periodOf(PERIOD_DAYS[period], now);
    const { staleAfterSeconds } = settings()['api.market'];
    return call.db(call.principal(), async (client) => {
      const chain = await chainNoOf(client, query.chain);
      const args = [from, to, chain];
      const totals = (await client.query<Totals>(TOTALS, args)).rows[0] as Totals;
      const opened = Number((await client.query<{ n: number }>(OPENED, args)).rows[0]?.n);
      const volume = (await client.query<{ volume: string | null }>(VOLUME, args)).rows[0]?.volume ?? null;
      const days = (await client.query<Day>(DAYS, args)).rows;
      const closes = (
        await client.query<{ held: string; capital: string | null; net: string | null; at: string }>(CLOSES, args)
      ).rows;
      const best = (await client.query<{ day: string; value: string }>(EXTREME('DESC'), args)).rows[0];
      const worst = (await client.query<{ day: string; value: string }>(EXTREME('ASC'), args)).rows[0];
      const asOf = (await client.query<{ at: string }>(AS_OF, [chain])).rows[0]?.at;
      const page = await resultRows(client, {
        chainNo: chain,
        from,
        to,
        group,
        limit: ROWS_PER_PAGE,
        offset: 0,
        fresh: { now, staleAfter: staleAfterSeconds },
      });
      const at = asOf === undefined ? undefined : Number(asOf);
      const noRollup = 'the rollup is not built yet';
      const results = (value: string | null) =>
        storedUsd(
          value,
          now,
          totals.closed === 0 ? 'no position closed in the period' : 'a closed position is not valued yet',
        );
      const rollup = (value: string | null) =>
        at === undefined
          ? storedUsd(null, 0, noRollup)
          : storedUsd(value, at, 'a day of the period could not be valued');
      const winRate = percentOf(String(totals.wins), totals.closed === 0 ? null : String(totals.closed), now);
      return {
        period,
        group,
        netPnlUsd: results(totals.net),
        roiPercent: percentOf(totals.net, totals.capital, now),
        feesEarnedUsd: results(totals.fees),
        totalVolumeUsd: rollup(volume),
        winRate:
          winRate.status === 'exact'
            ? ({
                status: 'exact',
                value: { percent: winRate.value, wins: totals.wins, closed: totals.closed },
                observedAt: now,
              } as const)
            : ({ status: 'unavailable', reason: 'no position closed in the period' } as const),
        closedPositions: totals.closed,
        openedPositions: opened,
        expectedValueUsd: averageOf(totals.net, totals.closed, now),
        days: days.map((row) => ({
          day: row.day,
          result:
            at === undefined ||
            row.realized === null ||
            row.profit === null ||
            row.loss === null ||
            row.cumulative === null ||
            row.partial
              ? ({
                  status: 'unavailable',
                  reason: at === undefined ? noRollup : 'an amount of the day could not be valued',
                } as const)
              : ({
                  status: 'exact',
                  value: {
                    realizedUsd: row.realized,
                    profitUsd: row.profit,
                    lossUsd: row.loss,
                    cumulativeUsd: row.cumulative,
                    closed: row.closed,
                  },
                  observedAt: at,
                } as const),
        })),
        bestDay: best ? { day: best.day, valueUsd: best.value } : null,
        worstDay: worst ? { day: worst.day, valueUsd: worst.value } : null,
        closes: closes.map((row) => ({
          heldSeconds: Number(row.held),
          capitalUsd: storedUsd(row.capital, Number(row.at), 'the position is not valued yet'),
          netUsd: storedUsd(row.net, Number(row.at), 'the position is not valued yet'),
          netPercent: percentOf(row.net, row.capital, Number(row.at)),
        })),
        counts: { token: totals.tokens, pair: totals.pairs, pool: totals.pools, position: totals.positions },
        rows: page.rows,
        nextCursor: page.more ? String(ROWS_PER_PAGE) : null,
        total: {
          capitalUsd: results(totals.capital),
          feesUsd: results(totals.fees),
          realizedUsd: results(totals.realized),
          netUsd: results(totals.net),
          closed: totals.closed,
          wins: totals.wins,
        },
        asOf: now,
      };
    });
  },
);
