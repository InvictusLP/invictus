'use client';

import type { Measured } from '@invictus/contracts';
import {
  type PoolDetail,
  type PoolStats,
  STATS_WINDOWS,
  type StatsWindow,
  type TokenSecurity,
} from '@invictus/contracts';
import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { Change } from '@/components/states/change';
import { ErrorState } from '@/components/states/error-state';
import { MeasuredValue } from '@/components/states/measured-value';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { formatAgePair, formatChange, formatCount, formatUsd } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { hasValue, isExact } from '@/lib/measured';
import { SecurityCard } from './security-card';
import { SplitBar, StatRow, StatValue } from './stat-row';

type StatsQuery = {
  data: PoolStats | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
};

const TRUST = {
  trusted: { label: 'Trusted', tone: 'pos' },
  community_verified: { label: 'Verified', tone: 'pos' },
  unknown: { label: 'Unverified', tone: 'neutral' },
  suspect: { label: 'Suspect', tone: 'neg' },
} as const;

/** A dollar figure with its sign, for a flow that can go either way. */
const signedUsd = (value: string) => {
  const text = formatUsd(value.replace('-', ''));
  if (text === null) return null;
  return value.startsWith('-') ? `-${text}` : Number(value) > 0 ? `+${text}` : text;
};
const count = (value: number) => formatCount(String(value));

/** How far a value with a state can be relied on: a ratio is no surer than the weaker of its two parts. */
const WEAKNESS = { exact: 0, provisional: 1, stale: 2 } as const;

/** A ratio of two measured figures, or why there is none: neither part is ever taken as zero. */
const ratioOf = (top: Measured<string>, bottom: Measured<string>): Measured<string> => {
  if (!hasValue(top)) return top;
  if (!hasValue(bottom)) return bottom;
  if (Number(bottom.value) <= 0) return { status: 'unavailable', reason: 'No liquidity sits near the price.' };
  const weaker = WEAKNESS[top.status] >= WEAKNESS[bottom.status] ? top : bottom;
  const value = String(Number(top.value) / Number(bottom.value));
  const observedAt = Math.min(top.observedAt, bottom.observedAt);
  return weaker.status === 'provisional'
    ? { status: 'provisional', value, observedAt, source: weaker.source }
    : { status: weaker.status, value, observedAt };
};

/** A figure of the security feed as a measured value: unknown where the feed or the figure is missing. */
const holdersOf = (
  security: PoolDetail['security'],
  pick: (value: TokenSecurity) => TokenSecurity['holders'] | TokenSecurity['topHoldersPercent'],
): Measured<string> => {
  if (security.status === 'disputed') return { status: 'unavailable', reason: 'The security sources disagree.' };
  if (!hasValue(security)) return security;
  const figure = pick(security.value);
  if (figure === null) return { status: 'unavailable', reason: 'This figure was not provided.' };
  const { observedAt } = security;
  return security.status === 'provisional'
    ? { status: 'provisional', value: String(figure.value), observedAt, source: figure.source }
    : { status: security.status, value: String(figure.value), observedAt };
};

/** A figure and, beside it, its change over the last day in green or red; a change that is missing is left out. */
function WithChange({
  value,
  change,
  format = formatUsd,
  asOf,
}: {
  value: Measured<string>;
  change: Measured<string>;
  format?: (value: string) => string | null;
  asOf: number;
}) {
  return (
    <span className="flex items-center gap-2">
      <StatValue>
        <MeasuredValue value={value} format={format} asOf={asOf} />
      </StatValue>
      {hasValue(change) ? (
        <span className="num text-meta">
          <Change percent={change.value} />
        </span>
      ) : null}
    </span>
  );
}

/** Rows while the figures are read, in their places. */
function Rows({ count: rows }: { count: number }) {
  return (
    <div aria-busy="true" className="flex flex-col divide-y divide-line-soft">
      <span role="status" className="sr-only">
        Loading the figures
      </span>
      {Array.from({ length: rows }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed loading placeholders have no identity or reordering.
        <div key={index} className="flex h-11 items-center justify-between px-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-20" />
        </div>
      ))}
    </div>
  );
}

function Failed({ stats }: { stats: StatsQuery }) {
  return (
    <div className="flex min-h-60 flex-col">
      <ErrorState
        title="The pool's figures could not be loaded"
        error={stats.error}
        onRetry={() => void stats.refetch()}
      />
    </div>
  );
}

/** A figure with its name above it, one of three across, plain as the rows. */
function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="truncate text-fg-dim text-meta">{label}</span>
      <span className="num truncate font-medium text-white">{children}</span>
    </div>
  );
}

/**
 * The Token tab (the `rebuild` branch's token tab, made plainer): the base token, which window, and how that window
 * traded: its swaps, volume and net flow, and the buys against the sells.
 */
export function TokenTab({ detail, stats }: { detail: PoolDetail; stats: StatsQuery }) {
  const { pool } = detail;
  const [window, setWindow] = useState<StatsWindow>('24h');
  const trust = TRUST[detail.trust.base];
  const chosen = stats.data?.windows.find((entry) => entry.window === window);
  const asOf = stats.data?.asOf ?? detail.asOf;
  const now = Math.floor(Date.now() / 1000);
  return (
    <div className="flex flex-col pb-3">
      <div className="flex items-center gap-3 px-4 pt-4">
        <Logo name={pool.base.symbol} src={logoSrc(pool.base.logo)} size={32} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-semibold text-pair text-white">{pool.base.symbol}</span>
          {/* Its address is with the pool's contracts in Overview; here, how long the token has been around. */}
          <span className="num text-fg-dim text-meta">
            <MeasuredValue
              value={pool.tokenCreatedAt}
              format={(at) => `Created ${formatAgePair(Math.max(now - at, 0))} ago`}
              asOf={detail.asOf}
            />
          </span>
        </div>
        <span className={cn('text-meta', trust.tone === 'neg' ? 'text-neg' : 'text-fg-soft')}>{trust.label}</span>
      </div>

      <ToggleGroup.Root
        type="single"
        value={window}
        onValueChange={(next) => next && setWindow(next as StatsWindow)}
        aria-label="Window"
        className="mx-4 mt-4 grid grid-cols-4 gap-1 rounded-frame bg-well p-1 inset-ring inset-ring-line"
      >
        {STATS_WINDOWS.map((key) => {
          const entry = stats.data?.windows.find((item) => item.window === key);
          const change = isExact(entry?.priceChangePercent) ? formatChange(entry.priceChangePercent.value) : null;
          return (
            <ToggleGroup.Item
              key={key}
              value={key}
              className="flex h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-seg text-fg-dim transition-colors duration-200 ease-ui hover:text-fg data-[state=on]:bg-pos/10 data-[state=on]:text-white"
            >
              <span className="num text-caps uppercase">{key}</span>
              <span
                className={cn(
                  'num font-medium text-meta',
                  change === null
                    ? 'text-fg-faint'
                    : change.startsWith('+')
                      ? 'text-bull'
                      : change.startsWith('-')
                        ? 'text-bear'
                        : 'text-fg-soft',
                )}
              >
                {stats.isPending ? '…' : (change ?? '—')}
              </span>
            </ToggleGroup.Item>
          );
        })}
      </ToggleGroup.Root>

      {stats.isError && !stats.data ? (
        <Failed stats={stats} />
      ) : !chosen ? (
        <div className="mt-3">
          <Rows count={3} />
        </div>
      ) : (
        <>
          <div className="mx-4 mt-3 grid grid-cols-3 gap-2">
            <Tile label="Swaps">
              <MeasuredValue value={chosen.swaps} format={(swaps) => count(swaps.total)} asOf={asOf} />
            </Tile>
            <Tile label="Volume">
              <MeasuredValue value={chosen.volumeUsd} format={formatUsd} asOf={asOf} />
            </Tile>
            <Tile label="Net flow">
              <span
                className={cn(
                  isExact(chosen.netFlowUsd) && chosen.netFlowUsd.value.startsWith('-')
                    ? 'text-bear'
                    : isExact(chosen.netFlowUsd) && Number(chosen.netFlowUsd.value) > 0
                      ? 'text-bull'
                      : undefined,
                )}
              >
                <MeasuredValue value={chosen.netFlowUsd} format={signedUsd} asOf={asOf} />
              </span>
            </Tile>
          </div>
          <div className="mx-4 mt-4 flex flex-col gap-2">
            {isExact(chosen.swaps) && chosen.swaps.value.total > 0 ? (
              <>
                <div className="num flex items-center justify-between gap-2 text-meta">
                  <span>
                    <span className="font-medium text-bull">Buys</span>{' '}
                    <span className="text-white">{count(chosen.swaps.value.buys)}</span>{' '}
                    <span className="text-fg-dim">
                      {Math.round((chosen.swaps.value.buys / chosen.swaps.value.total) * 100)}%
                    </span>
                  </span>
                  <span>
                    <span className="text-fg-dim">
                      {100 - Math.round((chosen.swaps.value.buys / chosen.swaps.value.total) * 100)}%
                    </span>{' '}
                    <span className="text-white">{count(chosen.swaps.value.total - chosen.swaps.value.buys)}</span>{' '}
                    <span className="font-medium text-bear">Sells</span>
                  </span>
                </div>
                <SplitBar
                  first={chosen.swaps.value.buys / chosen.swaps.value.total}
                  label={`${count(chosen.swaps.value.buys)} buys and ${count(chosen.swaps.value.total - chosen.swaps.value.buys)} sells in ${window}`}
                  tones={['fill-bull', 'fill-bear']}
                />
              </>
            ) : (
              <p className="text-center text-fg-dim text-meta">
                {isExact(chosen.swaps) ? `No swaps in the last ${window}` : 'The swaps are not measured'}
              </p>
            )}
          </div>
        </>
      )}

      {/* The market cap is in the pool card above; here, what stands behind it. */}
      <div className="mt-2 flex flex-col divide-y divide-line-soft">
        <StatRow label="FDV" hint="The price times the total supply, minted or not">
          <StatValue>
            <MeasuredValue value={pool.fdvUsd} format={formatUsd} asOf={detail.asOf} />
          </StatValue>
        </StatRow>
        <StatRow label="Circulating" hint="The part of the total supply that is in circulation">
          <StatValue>
            <MeasuredValue value={pool.circulatingPercent} format={(value) => `${value}%`} asOf={detail.asOf} />
          </StatValue>
        </StatRow>
        {/* The holders come from the security feed, read with the pool. */}
        <StatRow label="Holders" hint="Addresses that hold the token">
          <StatValue>
            <MeasuredValue
              value={holdersOf(detail.security, (value) => value.holders)}
              format={(value) => count(Number(value))}
              asOf={detail.asOf}
            />
          </StatValue>
        </StatRow>
        <StatRow label="Top 10 holders" hint="The part of the supply the ten largest holders hold">
          <StatValue>
            <MeasuredValue
              value={holdersOf(detail.security, (value) => value.topHoldersPercent)}
              format={(value) => `${value}%`}
              asOf={detail.asOf}
            />
          </StatValue>
        </StatRow>
      </div>
      <SecurityCard security={detail.security} />
    </div>
  );
}

/** A change over the last day on its own, for a figure whose value the pool card already shows. */
function ChangeValue({ change }: { change: Measured<string> }) {
  return hasValue(change) ? (
    <span className="num text-meta">
      <Change percent={change.value} />
    </span>
  ) : (
    <span className="num text-fg-dim">—</span>
  );
}

/**
 * The Metrics tab (few figures, the ones an LP decides by, each from data already read; nothing the pool card above
 * already shows). First what sizes a range: how far the price swings and how long the pool has been around. Then the
 * liquidity that earns now and which way the whole is going. Last what the liquidity earned in the last day and how
 * hard it worked, with which way the volume and the yield went.
 */
export function MetricsTab({ detail, stats }: { detail: PoolDetail; stats: StatsQuery }) {
  const { pool } = detail;
  if (stats.isError && !stats.data) return <Failed stats={stats} />;
  const data = stats.data;
  const asOf = data?.asOf ?? detail.asOf;
  const now = Math.floor(Date.now() / 1000);
  const percent = (value: string) => `${(Number(value) * 100).toFixed(2)}%`;
  const times = (value: string) => `${Number(value).toFixed(2)}×`;
  if (!data) return <Rows count={6} />;
  return (
    <div className="flex flex-col pb-3">
      <div className="flex flex-col divide-y divide-line-soft">
        <StatRow
          label="Volatility 24h"
          hint="How far the hourly price spread over the last day. A range narrower than this is often left"
        >
          <StatValue>
            <MeasuredValue value={data.volatilityPercent} format={(value) => `${value}%`} asOf={asOf} />
          </StatValue>
        </StatRow>
        <StatRow label="Pool age">
          <StatValue>
            <MeasuredValue
              value={pool.createdAt}
              format={(at) => formatAgePair(Math.max(now - at, 0))}
              asOf={detail.asOf}
            />
          </StatValue>
        </StatRow>
        <StatRow label="Active TVL" hint="The liquidity within 2% of the price: the part that earns a swap's fee now">
          <StatValue>
            <MeasuredValue value={data.activeTvlUsd} format={formatUsd} asOf={asOf} />
          </StatValue>
        </StatRow>
        <StatRow label="TVL change 24h" hint="How the pool's liquidity moved over the last day">
          <ChangeValue change={pool.tvlChangePercent} />
        </StatRow>
        <StatRow label="Fees 24h" hint="What the providers earned in the last day, against the day before">
          <WithChange value={pool.feesUsd} change={pool.feesChangePercent} asOf={detail.asOf} />
        </StatRow>
        <StatRow label="Fees / active TVL" hint="The fees of the last day over the active liquidity">
          <StatValue>
            <MeasuredValue value={ratioOf(pool.feesUsd, data.activeTvlUsd)} format={percent} asOf={asOf} />
          </StatValue>
        </StatRow>
        <StatRow label="Volume / active TVL" hint="How many times the active liquidity traded in the last day">
          <StatValue>
            <MeasuredValue value={ratioOf(pool.volumeUsd, data.activeTvlUsd)} format={times} asOf={asOf} />
          </StatValue>
        </StatRow>
        <StatRow label="Volume change 24h" hint="The volume of the last day against the day before">
          <ChangeValue change={pool.volumeChangePercent} />
        </StatRow>
        <StatRow label="APR change 24h" hint="The fee APR of the last day against the day before. Past, not promised">
          <ChangeValue change={pool.feeAprChangePercent} />
        </StatRow>
      </div>
    </div>
  );
}

export type { StatsQuery };
