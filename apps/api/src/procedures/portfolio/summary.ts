import {
  addRatios,
  chainIdOf,
  compareRatios,
  createRatio,
  divideRatios,
  formatRatio,
  multiplyRatios,
  parseRatio,
} from '@invictus/core';
import type { Measured, PortfolioSummary } from '@invictus/schemas';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { wireChain } from '../../reads/chain.ts';
import { missing } from '../../reads/figure.ts';
import { checkedPositions, HOLDING_WALLET } from '../../reads/open-positions.ts';
import { storedUsd } from '../../reads/portfolio.ts';

type Period = PortfolioSummary['period'];
type Bucket = 'in' | 'near' | 'out';

const HEAT_DAYS = 182;
const SLICES = 8;
const DAY_MS = 86_400_000;
const PENDING = "a position can't be confirmed yet";

type GroupRow = {
  chain: string;
  protocol: string;
  bucket: Bucket;
  positions: number;
  value: string | null;
  unvalued: number;
  stale: number;
  oldest: string;
};

// The open valuations grouped by chain, protocol and range state, summed in SQL so no per-position row travels. A
// group's value is a sum only while no position in it is unvalued (`unvalued` counts them).
const GROUPS = `
SELECT ch.caip2 AS chain, pr.slug AS protocol,
  CASE WHEN NOT va.in_range THEN 'out'
       WHEN least(va.pool_tick - p.range_lower, p.range_upper - va.pool_tick) * 100
            <= (p.range_upper - p.range_lower) * $2::int THEN 'near'
       ELSE 'in' END AS bucket,
  count(*)::int AS positions, sum(va.value_usd)::text AS value,
  count(*) FILTER (WHERE va.value_state = 'unavailable')::int AS unvalued,
  count(*) FILTER (WHERE va.value_state = 'stale')::int AS stale,
  extract(epoch FROM min(va.as_of))::bigint::text AS oldest
FROM portfolio.holdings h
JOIN portfolio.valuations va ON va.holding_id = h.id
JOIN market.positions p ON p.position_id = h.position_id
JOIN market.pools pl ON pl.pool_id = p.pool_id
JOIN network.chains ch ON ch.chain_no = pl.chain_no
JOIN dex.variants v ON v.variant_id = pl.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
${HOLDING_WALLET}
WHERE h.status = 'open' AND ($1::smallint IS NULL OR pl.chain_no = $1)
GROUP BY ch.caip2, pr.slug, bucket`;

const DAYS = `
SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS realized, partial
FROM portfolio.days
WHERE chain_no IS NOT DISTINCT FROM $1::smallint AND day > $2::date AND day <= $3::date
ORDER BY day`;

const TOTALS = `
SELECT realized_usd::text AS realized, partial, extract(epoch FROM as_of)::bigint::text AS at
FROM portfolio.totals WHERE chain_no IS NOT DISTINCT FROM $1::smallint`;

type DayRow = { day: string; realized: string | null; partial: boolean };

const percentOf = (part: string, whole: string, at: number): Measured<string> => {
  const base = parseRatio(whole);
  if (base.numerator <= 0n) return missing('no value to compare to');
  const share = multiplyRatios(divideRatios(parseRatio(part), base), createRatio(100n, 1n));
  return { status: 'exact', value: formatRatio(share, 4, 'toward-zero'), observedAt: at };
};

/** Decimal texts added exactly, shown to the six places USD figures keep, trailing zeros trimmed. */
const sum = (values: readonly string[]): string =>
  formatRatio(
    values.reduce((total, value) => addRatios(total, parseRatio(value)), createRatio(0n, 1n)),
    6,
    'toward-zero',
  )
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');

/**
 * The summary of the stored rollups for every chain or one: the open positions' value and health from the worker's
 * valuation, the realized results by UTC day from `portfolio.days`, and the realized total. A figure that is not stored
 * (wallet balances, unclaimed fees, a change over time, token allocation, per-pool results) is unavailable with its
 * reason, never 0.
 */
export const getPortfolioSummary = handler('getPortfolioSummary', async ({ settings, clock }, { query }, call) => {
  const now = Math.floor(clock.now() / 1000);
  const period: Period = query.period ?? '7d';
  const length = Number.parseInt(period, 10);
  const today = new Date(now * 1000).toISOString().slice(0, 10);
  const since = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);
  const { nearEdgePercent } = settings()['api.portfolio'];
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
    const { rows, pending } = await checkedPositions<GroupRow>(
      client,
      GROUPS,
      [chain, nearEdgePercent],
      '$1::smallint IS NULL OR p.chain_no = $1',
    );
    // One position that is not confirmed leaves no figure of the open ones whole, a count included.
    const whole = pending === 0;
    const groups = whole ? rows : [];
    const days = (await client.query<DayRow>(DAYS, [chain, since(HEAT_DAYS), today])).rows;
    const totals = (await client.query<{ realized: string | null; partial: boolean; at: string }>(TOTALS, [chain]))
      .rows[0];

    const wallets =
      (
        await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM wallet.wallets WHERE removed_at IS NULL AND kind <> 'watch'",
        )
      ).rows[0]?.n ?? 0;

    const staleAfter = settings()['api.market'].staleAfterSeconds;
    // A figure over groups: the measured value, and its text when there is one, for the shares.
    type Sum = { usd: Measured<string>; text: string | null };
    const sumOf = (rows: readonly GroupRow[]): Sum => {
      if (!whole) return { usd: missing(PENDING), text: null };
      if (rows.length === 0) return { usd: missing('no open position has been valued yet'), text: null };
      const at = Math.min(...rows.map((row) => Number(row.oldest)));
      if (rows.some((row) => row.unvalued > 0 || row.value === null))
        return { usd: missing('a position could not be valued'), text: null };
      const text = sum(rows.map((row) => row.value as string));
      const aged = rows.some((row) => row.stale > 0) || now - at > staleAfter;
      return { usd: { status: aged ? 'stale' : 'exact', value: text, observedAt: at }, text };
    };
    const total = sumOf(groups);
    const shareOf = (part: Sum): string | null => {
      if (part.text === null || total.text === null) return null;
      const percent = percentOf(part.text, total.text, now);
      return percent.status === 'exact' ? percent.value : null;
    };
    const bucket = (key: Bucket) => {
      const rows = groups.filter((row) => row.bucket === key);
      // No position in a state is a measured zero of it, not a missing figure.
      const part: Sum = rows.length === 0 && whole ? { usd: storedUsd('0', now, ''), text: '0' } : sumOf(rows);
      const positions = whole ? rows.reduce((n, row) => n + row.positions, 0) : null;
      return { positions, valueUsd: part.usd, percent: shareOf(part) };
    };
    const slices = (keyOf: (row: GroupRow) => string) => {
      const byKey = new Map<string, GroupRow[]>();
      for (const row of groups) byKey.set(keyOf(row), [...(byKey.get(keyOf(row)) ?? []), row]);
      return [...byKey]
        .map(([key, rows]) => ({ key, part: sumOf(rows) }))
        .sort(
          (a, b) =>
            (a.part.text && b.part.text
              ? compareRatios(parseRatio(b.part.text), parseRatio(a.part.text))
              : Number(b.part.text !== null) - Number(a.part.text !== null)) || a.key.localeCompare(b.key),
        )
        .slice(0, SLICES)
        .map(({ key, part }) => ({ key, label: key, valueUsd: part.usd, percent: shareOf(part) }));
    };

    const rollupAt = totals ? Number(totals.at) : undefined;
    const dayUsd = (row: DayRow): Measured<string> =>
      rollupAt === undefined || row.realized === null || row.partial
        ? missing(rollupAt === undefined ? 'the rollup is not built yet' : 'an amount of the day could not be valued')
        : { status: 'exact', value: row.realized, observedAt: rollupAt };
    const inPeriod = days.filter((row) => row.day > since(length));
    const valued = inPeriod.filter((row) => rollupAt !== undefined && row.realized !== null && !row.partial);
    const best = valued.reduce<DayRow | undefined>(
      (top, row) =>
        top === undefined || compareRatios(parseRatio(row.realized as string), parseRatio(top.realized as string)) > 0
          ? row
          : top,
      undefined,
    );
    const realizedUsd: Measured<string> =
      rollupAt === undefined || inPeriod.length === 0 || valued.length !== inPeriod.length
        ? missing(
            inPeriod.length === 0 ? 'no day of the period has a result' : 'a day of the period could not be valued',
          )
        : { status: 'exact', value: sum(valued.map((row) => row.realized as string)), observedAt: rollupAt };
    const live = groups.length === 0 ? now : Math.min(...groups.map((row) => Number(row.oldest)));
    const notStored = (what: string) => missing(`${what} is not stored yet`);
    const ofOpen = (what: string) => (!whole ? missing(PENDING) : notStored(what));
    const active = whole ? groups.reduce((n, row) => (row.bucket === 'out' ? n : n + row.positions), 0) : null;

    return {
      period,
      portfolioValueUsd: notStored('the wallet balance part of the value'),
      portfolioChangePercent: notStored('the value history'),
      portfolioTodayUsd: notStored('the value history'),
      activeLiquidityUsd: total.usd,
      activeLiquidityChangePercent: notStored('the value history'),
      activeRanges: active,
      pending,
      totalPnlUsd: ofOpen('the profit and loss of open positions'),
      totalReturnPercent: ofOpen('the profit and loss of open positions'),
      realizedAllTimeUsd:
        totals === undefined
          ? missing('the rollup is not built yet')
          : totals.partial || totals.realized === null
            ? missing('a result could not be valued')
            : { status: 'exact', value: totals.realized, observedAt: Number(totals.at) },
      walletBalanceUsd: notStored('the wallet balance'),
      wallets,
      realized: inPeriod.map((row) => ({ day: row.day, valueUsd: dayUsd(row) })),
      realizedUsd,
      profitDays: valued.filter((row) => parseRatio(row.realized as string).numerator > 0n).length,
      lossDays: valued.filter((row) => parseRatio(row.realized as string).numerator < 0n).length,
      bestDay: best ? { day: best.day, valueUsd: best.realized as string } : null,
      heat: days.map((row) => ({ day: row.day, valueUsd: dayUsd(row) })),
      unclaimedFeesUsd: ofOpen('the unclaimed fees'),
      unclaimed: { positions: whole ? 0 : null, largest: null },
      health: { inRange: bucket('in'), nearEdge: bucket('near'), outOfRange: bucket('out') },
      allocation: {
        chain: slices((row) => wireChain(row.chain)),
        protocol: slices((row) => row.protocol),
        token: [],
      },
      pools: [],
      asOf: Math.max(live, rollupAt ?? 0),
    } satisfies PortfolioSummary;
  });
});
