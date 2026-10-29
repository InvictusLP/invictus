'use client';

import { LoaderCircle } from 'lucide-react';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { type CSSProperties, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { useChainScope } from '@/features/shell';
import { useMoney } from '@/hooks';
import type { PortfolioPerformance } from '@/internal/schemas/private';
import { cn } from '@/lib/cn';
import { formatApr, formatChange, formatDay, formatUsd } from '@/lib/format';
import { exactValue, isExact, shownNumber } from '@/lib/measured';
import { type Period, usePortfolioHistory, usePortfolioPerformance } from '../hooks/use-portfolio';
import { Card, CardHead, Figure, Figures, Meter, Region, ShareBar } from './card';
import { Chart, ReadoutDay, ReadoutItem } from './chart';
import { ResultTable } from './result-table';
import { MeasuredResult, Result, Usd, useHidden } from './values';
import { FindPool, ViewState } from './view-state';

// The history is cut by token, by pool or by position. A pair is not offered: a pool says the same and more.
export const GROUPS = ['token', 'pool', 'position'] as const;
const GROUP_LABEL = { token: 'Token', pool: 'Pool', position: 'Position' } as const;

/** The figures of the period as cards of one size (owner, 2026-10-15), the realized result first. */
function Top({ data }: { data: PortfolioPerformance }) {
  const roi = isExact(data.roiPercent) ? formatChange(data.roiPercent.value) : null;
  const none = <span className="text-fg-dim">—</span>;
  return (
    <Figures columns="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
      <Figure label="Realized PnL" under={roi ? `${roi} return` : null}>
        <MeasuredResult value={data.netPnlUsd} asOf={data.asOf} />
      </Figure>
      <Figure label="Fees">
        <Usd value={data.feesEarnedUsd} asOf={data.asOf} />
      </Figure>
      <Figure label="Volume">
        <Usd value={data.totalVolumeUsd} asOf={data.asOf} />
      </Figure>
      <Figure label="Expected value" under="Per position">
        <MeasuredResult value={data.expectedValueUsd} asOf={data.asOf} />
      </Figure>
      <Figure label="Best day" under={data.bestDay ? formatDay(data.bestDay.day) : null}>
        {data.bestDay ? <Result value={data.bestDay.valueUsd} /> : none}
      </Figure>
      <Figure label="Worst day" under={data.worstDay ? formatDay(data.worstDay.day) : null}>
        {data.worstDay ? <Result value={data.worstDay.valueUsd} /> : none}
      </Figure>
    </Figures>
  );
}

const MODES = [
  { value: 'daily', label: 'Daily' },
  { value: 'cumulative', label: 'Cumulative' },
] as const;

/** The realized result of the period as a chart: each day by itself as bars, or added up as a line. */
function Results({ data }: { data: PortfolioPerformance }) {
  const money = useMoney();
  const { hidden } = useHidden();
  const [mode, setMode] = useState<(typeof MODES)[number]['value']>('daily');
  const days = useMemo(() => data.days.map((entry) => entry.day), [data.days]);
  const figures = useMemo(() => data.days.map(({ result }) => exactValue(result)), [data.days]);
  const daily = mode === 'daily';
  return (
    <Card label="Realized PnL chart">
      <CardHead title="Realized PnL">
        <Segmented aria-label="Chart of" value={mode} onValueChange={setMode} options={MODES} />
      </CardHead>
      <div className="px-5 pt-1 pb-5">
        <Chart
          tall
          kind={daily ? 'bars' : 'area'}
          label={
            daily
              ? 'Realized gains and losses of each day, with the result of the day'
              : 'Cumulative realized profit and loss by day'
          }
          days={days}
          // Daily, each day as two bars side by side: what the positions that ended up made, and what those that ended
          // down lost.
          values={figures.map((day) => (day ? Number(daily ? day.profitUsd : day.cumulativeUsd) : null))}
          {...(daily ? { downs: figures.map((day) => (day ? Number(day.lossUsd) : null)) } : {})}
          marks={figures.map((day) => (day?.closed ?? 0) > 0)}
          // With balances hidden the marks keep their shape and the axis loses its figures.
          axis={(value) => (hidden ? '' : (formatUsd(value.toFixed(0), money) ?? ''))}
          readout={(index) => {
            // With no day pointed at, a daily chart names its three marks, so the legend is always there.
            if (index === null)
              return daily ? (
                <>
                  <ReadoutItem swatch="bg-bull" label="Profit" />
                  <ReadoutItem swatch="bg-bear" label="Loss" />
                </>
              ) : null;
            const day = figures[index];
            const missing = <span className="text-fg-dim">Not valued</span>;
            return (
              <>
                <ReadoutDay day={days[index]} />
                {daily ? (
                  <>
                    <ReadoutItem swatch="bg-bull" label="Profit">
                      {day ? <Result value={day.profitUsd} /> : missing}
                    </ReadoutItem>
                    <ReadoutItem swatch="bg-bear" label="Loss">
                      {day ? <Result value={day.lossUsd} /> : missing}
                    </ReadoutItem>
                    <ReadoutItem label="Net">{day ? <Result value={day.realizedUsd} /> : missing}</ReadoutItem>
                  </>
                ) : (
                  <>
                    <ReadoutItem label="Day">{day ? <Result value={day.realizedUsd} /> : missing}</ReadoutItem>
                    <ReadoutItem label="Total">{day ? <Result value={day.cumulativeUsd} /> : missing}</ReadoutItem>
                  </>
                )}
              </>
            );
          }}
        />
      </div>
    </Card>
  );
}

/** The win rate, and a row each for the positions won, lost and opened in the period. */
function Wins({ data }: { data: PortfolioPerformance }) {
  const won = exactValue(data.winRate);
  const closed = won?.closed ?? 0;
  const part = (count: number) => (closed === 0 ? 0 : (count / closed) * 100);
  const figure = (count: number | undefined) => <span className="num font-medium text-white">{count ?? '—'}</span>;
  return (
    <Region
      title="Win rate"
      lead={<span className="num font-medium text-white">{won ? formatApr(won.percent) : '—'}</span>}
      caption={won ? `${won.wins} of ${won.closed}` : 'None closed'}
    >
      <ul className="flex flex-col gap-4">
        <Meter mark={<span aria-hidden className="size-2 rounded-full bg-bull" />} name="Won" value={figure(won?.wins)}>
          <ShareBar percent={part(won?.wins ?? 0)} fill="bg-bull" />
        </Meter>
        <Meter
          mark={<span aria-hidden className="size-2 rounded-full bg-bear" />}
          name="Lost"
          value={figure(won ? won.closed - won.wins : undefined)}
        >
          <ShareBar percent={part(closed - (won?.wins ?? 0))} fill="bg-bear" />
        </Meter>
        <Meter
          mark={<span aria-hidden className="size-2 rounded-full bg-fill-5" />}
          name="Opened"
          value={figure(data.openedPositions)}
        >
          <ShareBar percent={0} />
        </Meter>
      </ul>
    </Region>
  );
}

/** How many bands the returns are sorted into. An even number, so zero is the line between two of them. */
const BANDS = 16;

/**
 * The returns of the closed positions: how many ended in each band of return, the bands below zero in the colour
 * of a loss. It shows whether the result came from many small gains or a few large ones.
 */
function Returns({ data }: { data: PortfolioPerformance }) {
  // Only the returns that are known are sorted into bands: one not known is left out, never counted as zero.
  const returns = data.closes.flatMap((close) => {
    const value = shownNumber(close.netPercent);
    return value === null ? [] : [value];
  });
  // The axis is as wide either way as the largest return, so zero is in its middle.
  const reach = Math.max(...returns.map(Math.abs), 1);
  const counts = new Array<number>(BANDS).fill(0);
  for (const value of returns) {
    const band = Math.min(BANDS - 1, Math.max(0, Math.floor(((value + reach) / (reach * 2)) * BANDS)));
    counts[band] = (counts[band] ?? 0) + 1;
  }
  const most = Math.max(...counts, 1);
  const roi = isExact(data.roiPercent) ? formatChange(data.roiPercent.value) : null;
  return (
    <Region
      title="Returns"
      lead={<span className="num font-medium text-white">{roi ?? '—'}</span>}
      caption="On deposits"
    >
      <div className="flex flex-1 flex-col justify-end gap-2">
        <div
          role="img"
          aria-label="How many closed positions ended in each band of return"
          className="flex h-24 w-full items-end"
        >
          {counts.map((count, band) => {
            const tall = Math.max((count / most) * 100, count === 0 ? 1.5 : 5);
            // A band no position ended in is a faint foot, so the axis reads as one row.
            const fill = count === 0 ? 'bg-fill-4' : band < BANDS / 2 ? 'bg-bear' : 'bg-bull';
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a band is its place on the axis; kept, a new period grows or shrinks it.
              <span key={band} className="flex h-full flex-1 items-end justify-center">
                <span
                  className={cn('grow-h w-3/5 rounded-t-tag', fill)}
                  style={{ '--h': `${tall}%` } as CSSProperties}
                />
              </span>
            );
          })}
        </div>
        <div className="num flex justify-between text-caps text-fg-dim">
          <span>{formatChange((-reach).toFixed(2))}</span>
          <span>0%</span>
          <span>{formatChange(reach.toFixed(2))}</span>
        </div>
      </div>
    </Region>
  );
}

/**
 * The history of the period a page at a time: the first page came with the performance, and each "Load more" adds the
 * page after it under the rows already read. A failed page leaves those rows and offers the same page again.
 */
function History({ data, period }: { data: PortfolioPerformance; period: Period }) {
  const [asked, setAsked] = useState(false);
  const pages = usePortfolioHistory(period, data.group, data.nextCursor, asked);
  // Pages read before are still held: coming back to a grouping shows them again, and goes on after them.
  const more = asked || pages.data !== undefined;
  const rows = useMemo(() => {
    // A row the list moved across a page boundary between two requests is shown once.
    const seen = new Set<string>();
    return [...data.rows, ...(pages.data?.pages.flatMap((page) => page.rows) ?? [])].filter(
      (row) => !seen.has(row.key) && seen.add(row.key),
    );
  }, [data.rows, pages.data]);
  const left = more ? (pages.data ? pages.hasNextPage : true) : data.nextCursor !== null;
  const busy = pages.isFetching;
  const failed = pages.isError && !busy;
  const load = () => {
    setAsked(true);
    if (!more) return;
    if (!pages.data) void pages.refetch();
    else void pages.fetchNextPage();
  };
  return (
    <>
      <ResultTable group={data.group} rows={rows} total={data.total} asOf={data.asOf} />
      {left ? (
        <div className="flex flex-wrap items-center justify-center gap-3 px-5 py-4">
          <span className="num text-fg-dim text-meta">
            {rows.length} of {data.counts[data.group]}
          </span>
          <Button variant="chip" size="md" disabled={busy} aria-busy={busy} onClick={load}>
            {busy ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : null}
            {busy ? 'Loading' : failed ? 'Try again' : 'Load more'}
          </Button>
          {failed ? (
            <span role="alert" className="content-enter text-meta text-neg">
              The next rows could not be loaded
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/**
 * Performance, as floating cards: the realized result of the period with the figures behind it; that result as a
 * chart across the page, day by day or added up; the win rate beside the returns of the closed positions; and the
 * history grouped by token, pool or position. One request for the period and the grouping shown.
 */
/** A period with no result in it. Its card is not offered to share either. */
export const performanceEmpty = (data: PortfolioPerformance) => data.days.length === 0;

export function PerformanceTab({ period }: { period: Period }) {
  const [group, setGroup] = useQueryState('group', parseAsStringLiteral(GROUPS).withDefault('position'));
  const query = usePortfolioPerformance(period, group);
  const chain = useChainScope().param ?? 'all';
  return (
    <ViewState
      query={query}
      name="The performance"
      skeleton="performance"
      isEmpty={performanceEmpty}
      empty={
        <span className="flex flex-col items-center gap-4">
          No result yet. Once a position is closed, its result shows here.
          <FindPool />
        </span>
      }
    >
      {(data) => (
        <>
          <Top data={data} />
          <Results data={data} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Wins data={data} />
            <Returns data={data} />
          </div>
          <Card label="History">
            <CardHead title="History">
              <Segmented
                aria-label="Group history by"
                value={group}
                onValueChange={setGroup}
                options={GROUPS.map((value) => ({
                  value,
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      {GROUP_LABEL[value]}
                      <span className="text-fg-muted">{data.counts[value]}</span>
                    </span>
                  ),
                }))}
              />
            </CardHead>
            {/* The rows on screen belong to the grouping they were asked for, which may not be the chosen one yet. */}
            <div className={cn('transition-opacity duration-200 ease-ui', query.isPlaceholderData && 'opacity-60')}>
              {/* Another period, grouping or chain starts again from its own first page. */}
              <History key={`${data.period}:${data.group}:${chain}`} data={data} period={period} />
            </div>
          </Card>
        </>
      )}
    </ViewState>
  );
}
