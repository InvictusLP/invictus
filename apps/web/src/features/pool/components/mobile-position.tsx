'use client';

import type { OpenPosition } from '@invictus/schemas';
import { ArrowDownToLine, ArrowUpRight, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { PANEL } from '@/components/ui/panel';
import { StatusPill } from '@/components/ui/status-pill';
import type { ActionSpec } from '@/features/actions/components/action-dialog';
import { useBusy } from '@/features/actions/hooks/use-operations';
import { Money, Usd, useHidden } from '@/features/portfolio/components/values';
import {
  PositionAge,
  PositionFees,
  PositionRange,
  PositionShape,
  PositionValue,
} from '@/features/positions/components/position-row.tsx';
import { useRefreshHoldings } from '@/features/positions/hooks/use-refresh-holdings';
import { claimSpec, closeSpec, rebalanceSpec } from '@/features/positions/model/actions.ts';
import { amountsOf, hasFees, isFullRange, unclaimedUsdOf } from '@/features/positions/model/read';
import { formatTokenAmount, shortAddress } from '@/lib/format';
import { usePreferences } from '@/providers/preferences';
import { loadAdd } from './trade-forms';

const WORD = { 'in-range': 'In range', 'near-edge': 'Near edge', 'out-of-range': 'Out of range' } as const;
const TONE = { 'in-range': 'pos', 'near-edge': 'caution', 'out-of-range': 'neg' } as const;

function State({ position }: { position: OpenPosition }) {
  return (
    // A full range is always in range, and says so as the others do.
    <StatusPill tone={TONE[position.state]}>{WORD[position.state]}</StatusPill>
  );
}

export function MobilePosition({
  position,
  asOf,
  onManage,
}: {
  position: OpenPosition;
  asOf: number;
  onManage: () => void;
}) {
  const busy = useBusy({ type: 'position', id: position.id });
  return (
    <button
      type="button"
      aria-label={`Manage position ${position.id}`}
      onClick={onManage}
      className={`${PANEL} flex w-full flex-col gap-4 p-4 text-left transition-colors duration-200 ease-ui hover:bg-raised focus-visible:outline-2 focus-visible:outline-light`}
    >
      <span className="flex items-center justify-between gap-3">
        <State position={position} />
        <span className="flex items-center gap-1.5 text-fg-dim text-meta">
          <PositionAge position={position} asOf={asOf} />
          <span aria-hidden>·</span>
          <span className="num">{shortAddress(position.id)}</span>
          <ChevronRight aria-hidden className="size-4" />
        </span>
      </span>
      <span className="grid grid-cols-2 gap-4">
        <span className="flex min-w-0 flex-col gap-1">
          <span className="text-fg-dim text-meta">Position value</span>
          <PositionValue position={position} />
        </span>
        <span className="flex min-w-0 flex-col gap-1 text-right">
          <span className="text-fg-dim text-meta">Unclaimed fees</span>
          <PositionFees position={position} />
        </span>
      </span>
      <PositionRange position={position} />
      {/* The shape of the liquidity over the pool's, as the positions list shows it. */}
      <span className="flex items-center justify-between gap-3">
        <span className="text-fg-dim text-meta">Shape</span>
        <PositionShape position={position} className="w-36 items-end" />
      </span>
      {busy ? (
        <span role="status" className="text-fg-soft text-meta">
          {busy.progress}
        </span>
      ) : null}
    </button>
  );
}

/** The position, then named actions; every action uses the existing preview and operation rules. */
export function MobilePositionDetail({
  position,
  asOf,
  onReview,
  onAdd,
}: {
  position: OpenPosition;
  asOf: number;
  onReview: (spec: ActionSpec) => void;
  /** Opens the add of this position, which is quoted by the pool before it is shown. */
  onAdd: () => void;
}) {
  const preferences = usePreferences();
  const refresh = useRefreshHoldings();
  const amounts = amountsOf(position);
  const unclaimedUsd = unclaimedUsdOf(position);
  const { mask } = useHidden();
  const busy = useBusy({ type: 'position', id: position.id });
  const actions = [
    {
      label: 'Add liquidity',
      note: 'Increase this position, quoted by the pool',
      icon: Plus,
      open: onAdd,
    },
    {
      label: 'Claim fees',
      note: 'Collect earned tokens',
      icon: ArrowDownToLine,
      open: () => onReview(claimSpec([position], preferences, refresh)),
    },
    {
      label: 'Rebalance',
      note: 'Move the price range',
      icon: RefreshCw,
      open: () => onReview(rebalanceSpec([position], preferences, refresh)),
    },
    {
      label: 'Close position',
      note: 'Withdraw liquidity and fees',
      icon: ArrowUpRight,
      open: () => onReview(closeSpec([position], preferences, refresh)),
    },
  ];
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4">
      <div className="flex items-center justify-between gap-3">
        <State position={position} />
        <span className="num text-fg-dim text-meta">{shortAddress(position.id)}</span>
      </div>
      <div className="mt-5 flex flex-col gap-1">
        <span className="text-fg-dim text-meta">Position value</span>
        <span className="num font-semibold text-hero text-white">
          <Usd value={position.valueUsd} asOf={asOf} />
        </span>
        <span className="mt-2 text-fg-soft text-meta">
          {position.pool.base.symbol} / {position.pool.quote.symbol}
        </span>
      </div>
      <div className="mt-6">
        <PositionRange position={position} />
      </div>
      <dl className="mt-4 flex flex-col gap-3 border-line border-t py-4 text-body">
        <div className="flex justify-between gap-4">
          <dt className="text-fg-dim">{position.pool.base.symbol}</dt>
          <dd className="num text-white">{mask(formatTokenAmount(amounts.base))}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-fg-dim">{position.pool.quote.symbol}</dt>
          <dd className="num text-white">{mask(formatTokenAmount(amounts.quote))}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-fg-dim">Unclaimed fees</dt>
          <dd>
            {unclaimedUsd === null ? <span className="num text-fg-dim">Not read</span> : <Money value={unclaimedUsd} />}
          </dd>
        </div>
      </dl>
      {busy ? (
        <p role="status" className="mb-3 text-fg-soft text-meta">
          {busy.progress}
        </p>
      ) : null}
      <div className="flex flex-col divide-y divide-line overflow-hidden rounded-panel bg-well inset-ring inset-ring-line">
        {actions
          .filter(({ label }) => label !== 'Rebalance' || !isFullRange(position))
          .map(({ label, note, icon: Icon, open }) => (
            <button
              type="button"
              key={label}
              aria-label={label}
              disabled={Boolean(busy) || (label === 'Claim fees' && !hasFees(position))}
              onFocus={open === onAdd ? loadAdd : undefined}
              onPointerEnter={open === onAdd ? loadAdd : undefined}
              onClick={open}
              className="flex min-h-18 w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-200 ease-ui hover:bg-fill-2 disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-fill-2">
                <Icon aria-hidden />
              </span>
              <span className="flex flex-1 flex-col gap-1">
                <span className="font-medium text-white">{label}</span>
                <span className="font-normal text-fg-dim text-meta">{note}</span>
              </span>
              <ChevronRight aria-hidden className="text-fg-muted" />
            </button>
          ))}
      </div>
    </div>
  );
}
