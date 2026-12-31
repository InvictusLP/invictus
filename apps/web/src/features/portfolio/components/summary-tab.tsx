'use client';

import type { AllocationSlice, PortfolioSummary } from '@invictus/schemas';
import { useMemo, useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { chainOf, protocolOf } from '@/components/identity/registry';
import { Change } from '@/components/states/change';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { ActionDialog, type ActionSpec } from '@/features/actions/components/action-dialog';
import { PendingPositions, pendingText } from '@/features/positions/components/pending-positions';
import { useMoney, useReturnFocus } from '@/hooks';
import { cn } from '@/lib/cn';
import { formatApr, formatResult, formatUsd } from '@/lib/format';
import { hasValue, isExact, shownNumber } from '@/lib/measured';
import { speedOf } from '@/lib/preference-values';
import { usePreferences } from '@/providers/preferences';
import { type Period, usePortfolioSummary } from '../hooks/use-portfolio';
import { Card, Figure, Figures, Meter, Region, ResultBar, ShareBar } from './card';
import { ReadoutDay } from './chart';
import { Heatmap } from './heatmap';
import { MeasuredResult, Usd, useHidden } from './values';
import { FindPool, ViewState } from './view-state';

const STATE = {
  'in-range': { label: 'In range', fill: 'bg-pos', dot: 'bg-pos' },
  'near-edge': { label: 'Near edge', fill: 'bg-caution', dot: 'bg-caution' },
  'out-of-range': { label: 'Out of range', fill: 'bg-neg', dot: 'bg-neg' },
} as const;

/** A count with its word; nothing while the count is not known. */
const plural = (count: number | null, one: string) =>
  count === null ? null : `${count} ${one}${count === 1 ? '' : 's'}`;
/** How many rows a region shows: the regions stand side by side, and are the same height when they hold as many. */
const ROWS = 4;

/**
 * The opening of the view: five figures as cards of one size (KPI cards on top, none larger than
 * another), the value of the portfolio first, then under them the days of the last 26 weeks as a heatmap beside
 * the state of the ranges.
 */
function Top({ data }: { data: PortfolioSummary }) {
  const money = useMoney();
  const preferences = usePreferences();
  const [claiming, setClaiming] = useState(false);
  useReturnFocus(claiming);
  const { mask } = useHidden();
  const { positions } = data.unclaimed;
  if (claiming && positions === null) setClaiming(false);
  const fees = isExact(data.unclaimedFeesUsd) ? (formatUsd(data.unclaimedFeesUsd.value, money) ?? '') : '';
  const claim: ActionSpec = {
    title: 'Claim fees',
    fields: () => [],
    rows: () => [
      { label: 'Positions', value: String(positions ?? '') },
      { label: 'Fees', value: fees },
    ],
    commit: () => `Claim ${fees}`,
    progress: () => 'Claiming fees',
    done: () => `Claimed ${fees} in fees`,
    // Every position with fees, which the backend lists from the account: the summary holds only their count.
    operation: () => ({
      kind: 'claim-fees',
      target: { scope: 'all' },
      exitAsset: preferences.exitAsset,
      speed: speedOf(preferences.priority),
    }),
  };
  const cells = useMemo(
    () => data.heat.map(({ day, valueUsd }) => ({ day, value: isExact(valueUsd) ? Number(valueUsd.value) : null })),
    [data.heat],
  );
  const gains = cells.filter((cell) => (cell.value ?? 0) > 0).length;
  const losses = cells.filter((cell) => (cell.value ?? 0) < 0).length;
  return (
    <>
      <PendingPositions count={data.pending} />
      <Figures columns="grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        {/* Written in full, it is too wide for half a phone in rupiah. Two columns wide, it also leaves no hole in the rows. */}
        <Figure
          label="Portfolio value"
          className="col-span-2 xl:col-span-1"
          under={
            <>
              {isExact(data.portfolioChangePercent) ? <Change percent={data.portfolioChangePercent.value} /> : null}
              <MeasuredResult value={data.portfolioTodayUsd} asOf={data.asOf} />
              <span className="text-fg-dim">24h</span>
            </>
          }
        >
          <Usd full value={data.portfolioValueUsd} asOf={data.asOf} />
        </Figure>
        <Figure
          label="Total PnL"
          under={isExact(data.totalReturnPercent) ? <Change percent={data.totalReturnPercent.value} /> : null}
        >
          <MeasuredResult value={data.totalPnlUsd} asOf={data.asOf} />
        </Figure>
        <Figure label="Liquidity" under={plural(data.activeRanges, 'range')}>
          <Usd value={data.activeLiquidityUsd} asOf={data.asOf} />
        </Figure>
        <Figure label="Wallets" count={data.wallets}>
          <Usd value={data.walletBalanceUsd} asOf={data.asOf} />
        </Figure>
        <Figure
          label="Unclaimed"
          under={plural(positions, 'position')}
          aside={
            // Red, as every claim of the terminal is; its preview still confirms what is claimed.
            // On a phone it moves under the figures, so it never crowds the name of this one.
            <span className="hidden md:inline-flex">
              <Button variant="commit" size="md" disabled={!positions || fees === ''} onClick={() => setClaiming(true)}>
                Claim
              </Button>
            </span>
          }
        >
          <Usd value={data.unclaimedFeesUsd} asOf={data.asOf} />
        </Figure>
      </Figures>
      {/* On a phone the claim is a button of its own under the figures. */}
      <Button
        variant="commit"
        size="touchFull"
        className="md:hidden"
        disabled={!positions || fees === ''}
        onClick={() => setClaiming(true)}
      >
        Claim fees
      </Button>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card label="Daily PnL" className="px-5 py-5 lg:col-span-2">
          <Heatmap
            label="Realized profit and loss of each day of the last 26 weeks"
            cells={cells}
            head={(index) => {
              const entry = index === null ? null : data.heat[index];
              return (
                <>
                  <span className="flex items-center gap-2.5">
                    <span className="font-medium text-white">Daily PnL</span>
                    {entry ? (
                      <>
                        <ReadoutDay day={entry.day} />
                        <span className="num font-medium text-white">
                          {!isExact(entry.valueUsd)
                            ? 'Not valued'
                            : Number(entry.valueUsd.value) === 0
                              ? 'No close'
                              : mask(formatResult(entry.valueUsd.value, money))}
                        </span>
                      </>
                    ) : null}
                  </span>
                  <span className="num text-fg-muted">
                    <span className="font-semibold text-bull">{gains}</span>
                    <span className="sr-only"> gain</span>
                    <span className="px-1.5 text-fg-faint">/</span>
                    <span className="font-semibold text-bear">{losses}</span>
                    <span className="sr-only"> loss</span> days
                  </span>
                </>
              );
            }}
          />
        </Card>
        <Health data={data} />
      </div>
      <ActionDialog spec={claim} open={claiming} onOpenChange={setClaiming} />
    </>
  );
}

/** The state of the ranges: a row for each state. */
/** A share in percent as text, or null when there is no whole to take it of. */
const shareText = (percent: string | null) => (percent === null ? null : formatApr(percent));
/** A share as the width of its bar: an unknown share draws no bar. */
const barOf = (percent: string | null) => (percent === null ? 0 : Number(percent));

function Health({ data }: { data: PortfolioSummary }) {
  const buckets = [
    { state: 'in-range', ...data.health.inRange },
    { state: 'near-edge', ...data.health.nearEdge },
    { state: 'out-of-range', ...data.health.outOfRange },
  ] as const;
  return (
    <Region title="Range health">
      <PendingPositions count={data.pending} />
      <ul className="flex flex-1 flex-col justify-around gap-4">
        {buckets.map((bucket) => (
          <Meter
            key={bucket.state}
            mark={<span aria-hidden className={cn('size-2 shrink-0 rounded-full', STATE[bucket.state].dot)} />}
            name={STATE[bucket.state].label}
            {...(bucket.positions === null ? {} : { count: bucket.positions })}
            value={<Usd value={bucket.valueUsd} asOf={data.asOf} />}
            share={shareText(bucket.percent)}
            quiet={bucket.positions === 0}
          >
            <ShareBar percent={barOf(bucket.percent)} fill={STATE[bucket.state].fill} />
          </Meter>
        ))}
      </ul>
    </Region>
  );
}

const ALLOCATIONS = [
  { value: 'chain', label: 'Chain' },
  { value: 'protocol', label: 'Protocol' },
  { value: 'token', label: 'Token' },
] as const;
type AllocationBy = (typeof ALLOCATIONS)[number]['value'];

/** The name and the logo of one part of the liquidity, by what the liquidity is cut by. */
const partOf = (by: AllocationBy, slice: AllocationSlice) => {
  const chain = by === 'chain' ? chainOf(slice.key) : undefined;
  const protocol = by === 'protocol' ? protocolOf(slice.key) : undefined;
  return {
    name: chain?.name ?? protocol?.name ?? slice.label,
    logo: chain?.logo ?? protocol?.logo ?? null,
    square: by === 'chain',
  };
};

/** The bars of the allocation, largest first: white, a step fainter for each smaller part; red is kept for actions. */
const ALLOCATION_FILL = ['bg-white', 'bg-white/70', 'bg-white/45', 'bg-white/28'] as const;

/** Where the liquidity is: a row for each of the largest four parts. */
function Allocation({ data }: { data: PortfolioSummary }) {
  const [by, setBy] = useState<AllocationBy>('chain');
  const slices = data.allocation[by];
  return (
    <Region
      title="Allocation"
      control={<Segmented aria-label="Allocation by" value={by} onValueChange={setBy} options={ALLOCATIONS} />}
    >
      {slices.length === 0 ? (
        <p className="text-fg-dim text-meta">{data.pending > 0 ? pendingText(data.pending) : 'No liquidity'}</p>
      ) : null}
      <ul className="flex flex-col gap-4">
        {slices.slice(0, ROWS).map((slice, rank) => {
          const part = partOf(by, slice);
          return (
            <Meter
              // biome-ignore lint/suspicious/noArrayIndexKey: a row is its rank, so another cut slides its bar to the new share.
              key={rank}
              mark={
                <span aria-hidden className="flex">
                  <Logo name={part.name} src={part.logo} shape={part.square ? 'square' : 'circle'} size={16} />
                </span>
              }
              name={part.name}
              value={<Usd value={slice.valueUsd} asOf={data.asOf} />}
              share={shareText(slice.percent)}
            >
              <ShareBar percent={barOf(slice.percent)} fill={ALLOCATION_FILL[rank] ?? 'bg-white/28'} />
            </Meter>
          );
        })}
      </ul>
    </Region>
  );
}

/** The pools the result of the period came from: a row for each of the largest four. */
function Pools({ data }: { data: PortfolioSummary }) {
  const pools = data.pools.slice(0, ROWS);
  const largest = Math.max(...pools.map((item) => Math.abs(shownNumber(item.netUsd) ?? 0)), 0);
  return (
    <Region title="PnL by pool">
      {pools.length === 0 ? <p className="text-fg-dim text-meta">No close</p> : null}
      <ul className="flex flex-col gap-4">
        {pools.map((item) => {
          const { identity } = item.pool;
          const chain = chainOf(identity.chain);
          return (
            <Meter
              key={[identity.chain, identity.protocol, identity.variant, identity.poolKey.value].join('/')}
              mark={<Logo name={chain?.name ?? identity.chain} src={chain?.logo ?? null} shape="square" size={16} />}
              name={
                <>
                  <span className="font-medium text-white">{item.pool.base.symbol}</span>
                  <span className="text-fg-dim"> / {item.pool.quote.symbol}</span>
                </>
              }
              count={item.closed}
              value={<MeasuredResult value={item.netUsd} asOf={data.asOf} />}
            >
              {hasValue(item.netUsd) ? <ResultBar value={Number(item.netUsd.value)} largest={largest} /> : null}
            </Meter>
          );
        })}
      </ul>
    </Region>
  );
}

/**
 * Summary, as one surface that fits a screen: the value of the portfolio beside the heatmap of its days; a strip
 * with its result and its parts; and three regions that read alike: the state of the ranges, where the liquidity
 * is, and the pools the result came from. One request for the period shown.
 */
/** An account with nothing to sum up: no liquidity and no history. Its card is not offered to share either. */
export const summaryEmpty = (data: PortfolioSummary) =>
  data.realized.length === 0 && data.activeRanges === 0 && data.pending === 0;

export function SummaryTab({ period }: { period: Period }) {
  const query = usePortfolioSummary(period);
  return (
    <ViewState query={query} view="portfolio" isEmpty={summaryEmpty} empty="No liquidity yet" action={<FindPool />}>
      {(data) => (
        <>
          <Top data={data} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Allocation data={data} />
            <Pools data={data} />
          </div>
        </>
      )}
    </ViewState>
  );
}
