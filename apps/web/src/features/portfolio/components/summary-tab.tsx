'use client';

import { useMemo, useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { chainOf, protocolOf } from '@/components/identity/registry';
import { Change } from '@/components/states/change';
import { Roll } from '@/components/states/roll';
import { Button } from '@/components/ui/button';
import { PANEL } from '@/components/ui/panel';
import { Segmented } from '@/components/ui/segmented';
import { ActionDialog, type ActionSpec } from '@/features/actions';
import { useMoney } from '@/hooks';
import type { AllocationSlice, PortfolioSummary } from '@/internal/schemas/private';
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

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
/** How many rows a region shows: the regions stand side by side, and are the same height when they hold as many. */
const ROWS = 4;

/**
 * The opening of the view: five figures as cards of one size (owner, 2026-10-15: KPI cards on top, none larger than
 * another), the value of the portfolio first, then under them the days of the last 26 weeks as a heatmap beside
 * the state of the ranges.
 */
function Top({ data }: { data: PortfolioSummary }) {
  const money = useMoney();
  const preferences = usePreferences();
  const [claiming, setClaiming] = useState(false);
  const { mask } = useHidden();
  const { positions } = data.unclaimed;
  const fees = isExact(data.unclaimedFeesUsd) ? (formatUsd(data.unclaimedFeesUsd.value, money) ?? '') : '';
  const claim: ActionSpec = {
    title: 'Claim fees',
    fields: () => [],
    rows: () => [
      { label: 'Positions', value: String(positions) },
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
      <Figures columns="grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        {/* Written in full, it is too wide for half a phone in rupiah: there it takes the whole row. */}
        <Figure
          label="Portfolio value"
          className="col-span-2 md:col-span-1"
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
        <Figure label="Wallets" under={plural(data.wallets, 'wallet')}>
          <Usd value={data.walletBalanceUsd} asOf={data.asOf} />
        </Figure>
        <Figure
          label="Unclaimed"
          under={plural(positions, 'position')}
          aside={
            // Red, as every claim of the terminal is (owner, 2026-10-15); its preview still confirms what is claimed.
            // On a phone it moves to a card of its own, the sixth, so it never crowds the name of this one.
            <span className="hidden md:inline-flex">
              <Button
                variant="commit"
                size="md"
                disabled={positions === 0 || fees === ''}
                onClick={() => setClaiming(true)}
              >
                Claim
              </Button>
            </span>
          }
        >
          <Usd value={data.unclaimedFeesUsd} asOf={data.asOf} />
        </Figure>
        {/* On a phone the claim is a row of its own under the figures (owner, 2026-10-15). */}
        <div className={cn('col-span-2 flex min-w-0 items-center justify-between gap-3 px-4 py-4 md:hidden', PANEL)}>
          <span className="text-fg-soft">Claim fees</span>
          <Button
            variant="commit"
            size="md"
            disabled={positions === 0 || fees === ''}
            onClick={() => setClaiming(true)}
          >
            Claim
          </Button>
        </div>
      </Figures>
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
                    <span className="px-1.5 text-fg-faint">/</span>
                    <span className="font-semibold text-bear">{losses}</span> days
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

/** The state of the ranges: the share of the liquidity in range, and a row for each state. */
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
    <Region
      title="Range health"
      lead={<span className="num font-medium text-white">{shareText(data.health.inRange.percent) ?? '—'}</span>}
      caption="In range"
    >
      <ul className="flex flex-col gap-4">
        {buckets.map((bucket) => (
          <Meter
            key={bucket.state}
            mark={<span aria-hidden className={cn('size-2 shrink-0 rounded-full', STATE[bucket.state].dot)} />}
            name={STATE[bucket.state].label}
            count={bucket.positions}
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

/** Where the liquidity is: the largest part, and a row for each of the largest four. */
function Allocation({ data }: { data: PortfolioSummary }) {
  const [by, setBy] = useState<AllocationBy>('chain');
  const slices = data.allocation[by];
  const [largest] = slices;
  return (
    <Region
      title="Allocation"
      control={<Segmented aria-label="Allocation by" value={by} onValueChange={setBy} options={ALLOCATIONS} />}
      lead={
        <span className="num font-medium text-white">
          {largest?.percent ? <Roll text={formatApr(largest.percent) ?? '—'} amount={largest.percent} /> : '—'}
        </span>
      }
      caption={largest ? partOf(by, largest).name : 'No liquidity'}
    >
      <ul className="flex flex-col gap-4">
        {slices.slice(0, ROWS).map((slice, rank) => {
          const part = partOf(by, slice);
          return (
            <Meter
              // biome-ignore lint/suspicious/noArrayIndexKey: a row is its rank, so another cut slides its bar to the new share.
              key={rank}
              mark={<Logo name={part.name} src={part.logo} shape={part.square ? 'square' : 'circle'} size={16} />}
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

/** The pools the result of the period came from: the best of them, and a row for each of the largest four. */
function Pools({ data }: { data: PortfolioSummary }) {
  const pools = data.pools.slice(0, ROWS);
  const largest = Math.max(...pools.map((item) => Math.abs(shownNumber(item.netUsd) ?? 0)), 0);
  // The best of the pools whose result is known; one that is not known is never ranked.
  const best = data.pools.reduce<(typeof data.pools)[number] | null>((top, item) => {
    const net = shownNumber(item.netUsd);
    return net !== null && (top === null || net > (shownNumber(top.netUsd) ?? Number.NEGATIVE_INFINITY)) ? item : top;
  }, null);
  return (
    <Region
      title="PnL by pool"
      lead={best ? <MeasuredResult value={best.netUsd} asOf={data.asOf} /> : <span className="text-fg-dim">—</span>}
      caption={best ? `${best.pool.base.symbol} / ${best.pool.quote.symbol}` : 'No close'}
    >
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
export const summaryEmpty = (data: PortfolioSummary) => data.realized.length === 0 && data.activeRanges === 0;

export function SummaryTab({ period }: { period: Period }) {
  const query = usePortfolioSummary(period);
  return (
    <ViewState
      query={query}
      name="The portfolio"
      isEmpty={summaryEmpty}
      empty={
        <span className="flex flex-col items-center gap-4">
          No liquidity and no history yet. Open a position from Discover and it will show here.
          <FindPool />
        </span>
      }
    >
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
