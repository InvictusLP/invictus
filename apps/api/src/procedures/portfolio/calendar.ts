import { chainIdOf } from '@invictus/core';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { CLOSED, type ClosedRow, closedResult, poolRefs, storedUsd } from '../../reads/portfolio.ts';

type DayRow = {
  day: string;
  realized: string | null;
  fees: string | null;
  volume: string | null;
  closed: number;
  partial: boolean;
};

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const RESULTS_PER_MONTH = 200;

// The days of the month the rollup holds, for all chains or one. A rollup row is in the account's own rows by RLS.
const DAYS = `
SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS realized, fees_usd::text AS fees,
  volume_usd::text AS volume, closed, partial
FROM portfolio.days
WHERE chain_no IS NOT DISTINCT FROM $1::smallint AND day >= $2::date AND day < ($2::date + interval '1 month')
ORDER BY day`;
const FIRST =
  "SELECT to_char(min(day), 'YYYY-MM') AS month FROM portfolio.days WHERE chain_no IS NOT DISTINCT FROM $1::smallint";
const AS_OF = `
SELECT extract(epoch FROM as_of)::bigint::text AS at FROM portfolio.totals WHERE chain_no IS NOT DISTINCT FROM $1::smallint`;
const SUMS = `
SELECT sum(realized_usd)::text AS realized, sum(fees_usd)::text AS fees, sum(volume_usd)::text AS volume,
  count(*) FILTER (WHERE realized_usd > 0)::int AS profit_days, count(*) FILTER (WHERE realized_usd < 0)::int AS loss_days,
  bool_or(realized_usd IS NULL OR fees_usd IS NULL OR volume_usd IS NULL OR partial) AS unvalued
FROM portfolio.days
WHERE chain_no IS NOT DISTINCT FROM $1::smallint AND day >= $2::date AND day < ($2::date + interval '1 month')`;

/**
 * The results by UTC day of one month (this one without a month), for every chain or one. The rollup is read as stored:
 * a day with an amount that could not be valued is unavailable with that reason, never zero, and so is the month's total
 * over it. Without the rollup's own time (no totals row yet) nothing is claimed as measured.
 */
export const getPortfolioCalendar = handler('getPortfolioCalendar', async ({ settings, clock }, { query }, call) => {
  const now = Math.floor(clock.now() / 1000);
  const today = new Date(now * 1000).toISOString().slice(0, 10);
  const month = query.month ?? today.slice(0, 7);
  if (!MONTH.test(month)) throw new AppError(400, 'invalid_month', 'The month is YYYY-MM');
  const { staleAfterSeconds } = settings()['api.market'];
  return call.db(call.principal(), async (client) => {
    const chain =
      query.chain === undefined
        ? null
        : (
            await client.query<{ chain_no: number }>(
              'SELECT chain_no FROM network.chains WHERE caip2 = $1 AND enabled',
              [chainIdOf(query.chain)],
            )
          ).rows[0]?.chain_no;
    if (chain === undefined) throw new AppError(404, 'not_found', 'No such chain');
    const start = `${month}-01`;
    const days = (await client.query<DayRow>(DAYS, [chain, start])).rows;
    const sums = (
      await client.query<{
        realized: string | null;
        fees: string | null;
        volume: string | null;
        profit_days: number;
        loss_days: number;
        unvalued: boolean | null;
      }>(SUMS, [chain, start])
    ).rows[0];
    const asOf = (await client.query<{ at: string }>(AS_OF, [chain])).rows[0]?.at;
    const first = (await client.query<{ month: string | null }>(FIRST, [chain])).rows[0]?.month ?? null;
    const closedRows = (
      await client.query<ClosedRow>(
        `${CLOSED} AND h.closed_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
           AND h.closed_at < (($1::date + interval '1 month') AT TIME ZONE 'UTC')
           AND ($2::smallint IS NULL OR p.chain_no = $2)
         ORDER BY h.closed_at DESC, h.id DESC LIMIT ${RESULTS_PER_MONTH}`,
        [start, chain],
      )
    ).rows;
    const pools = await poolRefs(client, [...new Set(closedRows.map((row) => row.pool_id))], {
      now,
      staleAfter: staleAfterSeconds,
    });
    const at = asOf === undefined ? undefined : Number(asOf);
    const noRollup = 'the rollup is not built yet';
    const dayFigure = (row: DayRow) =>
      at === undefined || row.realized === null || row.fees === null || row.volume === null || row.partial
        ? ({
            status: 'unavailable',
            reason: at === undefined ? noRollup : 'an amount of the day could not be valued',
          } as const)
        : ({
            status: 'exact',
            value: { realizedUsd: row.realized, feesUsd: row.fees, volumeUsd: row.volume, closed: row.closed },
            observedAt: at,
          } as const);
    const total = (value: string | null | undefined) =>
      at === undefined || !sums || sums.unvalued || value == null
        ? storedUsd(
            null,
            0,
            at === undefined
              ? noRollup
              : days.length === 0
                ? 'no day of the month has a result'
                : 'a day of the month could not be valued',
          )
        : storedUsd(value, at, '');
    return {
      month,
      today,
      days: days.map((row) => ({ day: row.day, result: dayFigure(row) })),
      totals: {
        realizedUsd: total(sums?.realized),
        feesUsd: total(sums?.fees),
        volumeUsd: total(sums?.volume),
        profitDays: sums?.profit_days ?? 0,
        lossDays: sums?.loss_days ?? 0,
      },
      closed: closedRows.flatMap((row) => {
        const pool = pools.get(row.pool_id);
        return pool ? [closedResult(row, pool)] : [];
      }),
      firstMonth: first,
      asOf: now,
    };
  });
});
