'use client';

import type { OpenPosition } from '@invictus/schemas';
import { ArrowDownToLine, LoaderCircle, LogOut, Plus, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { Logo } from '@/components/identity/logo';
import { protocolOf, versionLabel } from '@/components/identity/registry';
import { Change } from '@/components/states/change';
import { Roll } from '@/components/states/roll';
import { Button } from '@/components/ui/button';
import { StatusPill } from '@/components/ui/status-pill';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import { useBusy } from '@/features/actions/hooks/use-operations';
import { SubjectAlerts } from '@/features/alerts';
import { loadAdd } from '@/features/pool/components/trade-forms';
import { Subject } from '@/features/portfolio/components/card';
import { Money, useHidden } from '@/features/portfolio/components/values';
import { cn } from '@/lib/cn';
import { formatAgePair, formatApr, formatFee, formatMoment, formatPrice, formatUsd } from '@/lib/format';
import { exactValue, isExact, shownNumber } from '@/lib/measured';
import { poolRoute } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { rangeText } from '../model/actions';
import { liquidityOf, shapeOf } from '../model/liquidity';
import { amountsOf, hasFees, isFullRange, priceOf, unclaimedOf, unclaimedUsdOf } from '../model/read';

export type RowAction = 'claim' | 'close' | 'rebalance' | 'add';

/** The columns of the list, shared by its head and its rows so they line up (`position-columns` in globals.css). */
export const COLUMNS = 'grid position-columns items-center gap-x-6';

const STATE_WORD = { 'in-range': 'In range', 'near-edge': 'Near edge', 'out-of-range': 'Out of range' } as const;
const STATE_TONE = { 'in-range': 'pos', 'near-edge': 'caution', 'out-of-range': 'neg' } as const;

const price = (value: number) => formatPrice(String(value)) ?? '—';

/** The base token's part of a value, or null while the price or a positive total is not known. */
const baseShareOf = (base: string, price: number | null, total: number | null) =>
  price === null || total === null || total <= 0 ? null : (Number(base) * price) / total;

/** A cell whose figures are not known yet: a dash with the reason, never a zero. */
function NotKnown({ what }: { what: string }) {
  return (
    <Tooltip content={what}>
      <span className="num text-fg-dim" role="img" aria-label={`Not known: ${what}`}>
        —
      </span>
    </Tooltip>
  );
}
/** How tall the position's fullest bar stands in the Shape column, of its 24, so the pool's depth shows above. */
const MINE = 18;
/** A range taking less than this part of the field has its edge prices read outward, where there is room. */
const NARROW = 0.75;
/** The room an edge price needs beside the end of the field to read outward, as a part of the field. */
const EDGE_ROOM = 0.15;
const SHAPE_WORD = {
  spot: 'Spot',
  curve: 'Curve',
  'bid-ask': 'Bid-ask',
  custom: 'Custom',
  uniform: 'Uniform',
  full: 'Full range',
} as const;
/** A token amount in short form (`4.659M`, `0.0036`): what a cell has room for. The exact amount is in the preview. */
const tokens = (value: string) =>
  Number(value).toLocaleString('en-US', { notation: 'compact', maximumSignificantDigits: 4 });

/**
 * The position's liquidity as a field of thin bars of one height, after the reference and the bins
 * of Meteora (DESIGN.md 7, Positions). Each bar of the range is a bin, a slice of a tick range, or a part of a full
 * range (`liquidityOf`). A bar is green for the part held in the quote token, at its foot, and light for the part
 * held in the base token, so the bars below the price are green, those above it light, and the bar the price is in
 * holds both; as the price moves, the split moves with it. The price is a dashed line: white in the range, amber
 * near an edge.
 *
 * When the price leaves the range, the field grows towards it: the stretch between the range and the price is
 * filled with muted bars that are not the user's, at the scale of the range, and the price stands in it as a red
 * dashed line with how far it is past the edge over it. The user's bars dim, since a range the price is not in
 * earns nothing, and show the one token the position now holds.
 */
export function PositionRange({ position }: { position: OpenPosition }) {
  const liquidity = liquidityOf(position);
  if (liquidity === null) return <NotKnown what="The range or the price is not known yet." />;
  const { bars, at, start, end, outside, distance, full } = liquidity;
  const slot = 100 / bars.length;
  // The gap is a quarter of a slot, so few bins read as wide bars and many as a fine comb.
  const gap = Math.min(slot * 0.28, 0.7);
  const x = `${at * 100}%`;
  const state = position.state;
  const mark = outside ? 'stroke-neg' : state === 'near-edge' ? 'stroke-caution' : 'stroke-white';
  const edge = (value: OpenPosition['rangeLow'], fallback: string) => {
    if (value === null) return fallback;
    const at = shownNumber(value);
    return at === null ? '—' : price(at);
  };
  const now = priceOf(position);
  const nowText = now === null ? 'not known' : price(now);
  const word = full ? 'Full range' : STATE_WORD[state];
  // The edges' prices read inward from them; on a range that leaves part of the field to the price, outward where
  // there is room, so the two do not meet.
  const narrow = end - start < NARROW;
  const lowAnchor = narrow && start > EDGE_ROOM ? 'end' : 'start';
  const highAnchor = narrow && end < 1 - EDGE_ROOM ? 'start' : 'end';
  // How far past the edge, signed by the side: `−2.3%`, `+12%`, and `<0.1%` just past it.
  const away =
    distance === null
      ? ''
      : distance < 0.1
        ? '<0.1%'
        : `${outside === 'below' ? '−' : '+'}${distance < 10 ? distance.toFixed(1) : Math.round(distance)}%`;
  return (
    <Tooltip content={`${word}${away ? ` by ${away}` : ''} · ${nowText}`}>
      <svg
        role="img"
        aria-label={`${word}${away ? ` by ${away}` : ''}: price ${nowText}, range ${rangeText(position)}`}
        className="block h-12 w-full overflow-visible"
      >
        <svg aria-hidden viewBox="0 0 100 28" preserveAspectRatio="none" height="28" className="overflow-visible">
          {bars.map((bar, index) => {
            const left = index * slot + gap / 2;
            const size = slot - gap;
            if (!bar.inside)
              // A bar beside the range, which the user has no liquidity in.
              return (
                <rect
                  // biome-ignore lint/suspicious/noArrayIndexKey: a bar is identified by its fixed slot in the price grid.
                  key={index}
                  x={left}
                  y="0"
                  width={size}
                  height="28"
                  className="fill-fill-4"
                />
              );
            return (
              // A bar is its place in the field.
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed price-grid slots are geometric identities.
              <g key={index}>
                {bar.quote < 1 ? (
                  <rect
                    x={left}
                    y="0"
                    width={size}
                    height={28 * (1 - bar.quote)}
                    className={outside ? 'fill-mix-base/50' : 'fill-mix-base'}
                  />
                ) : null}
                {bar.quote > 0 ? (
                  <rect
                    x={left}
                    y={28 * (1 - bar.quote)}
                    width={size}
                    height={28 * bar.quote}
                    className={outside ? 'fill-mix-quote/45' : 'fill-mix-quote/85'}
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
        <rect x="0" y="28.5" width="100%" height="1" className="fill-fill-5" />
        <line
          y1="-2"
          y2="30"
          strokeWidth="1.5"
          strokeDasharray="2.5 2"
          className={cn('glide-at', mark)}
          style={{ '--at': x } as CSSProperties}
        />
        {outside ? (
          <text
            x={x}
            y="-6"
            textAnchor={outside === 'below' ? 'start' : 'end'}
            className="num fill-neg font-medium text-meta"
          >
            {away}
          </text>
        ) : null}
        <text x={`${start * 100}%`} y="46" textAnchor={lowAnchor} className="num fill-fg-dim text-meta">
          {edge(position.rangeLow, '0')}
        </text>
        <text x={`${end * 100}%`} y="46" textAnchor={highAnchor} className="num fill-fg-dim text-meta">
          {edge(position.rangeHigh, '∞')}
        </text>
      </svg>
    </Tooltip>
  );
}

/**
 * How the position's liquidity is spread over its range (a column of its own beside the range): its
 * own bars in front, as tall as each holds of its fullest up to three quarters of the field, the pool's depth faint
 * behind them and above them, and the name of the
 * shape: a bin pool's strategy, Uniform on a tick pool, Full range on a pool with no price grid. A bar below the price
 * is the quote token, one above it the base token, as on the range.
 */
export function PositionShape({ position, className }: { position: OpenPosition; className?: string }) {
  const shape = shapeOf(position);
  if (shape === null) return <NotKnown what="The pool's liquidity or the price is not known yet." />;
  const { bars, kind } = shape;
  const word = SHAPE_WORD[kind];
  const slot = 100 / Math.max(bars.length, 1);
  const gap = Math.min(slot * 0.28, 0.7);
  const dim = position.state === 'out-of-range';
  return (
    <span className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {bars.length > 0 ? (
        <svg
          role="img"
          aria-label={`${word} shape over the pool's liquidity`}
          viewBox="0 0 100 24"
          preserveAspectRatio="none"
          className="block h-6 w-full"
        >
          {bars.map((bar, index) => {
            const left = index * slot + gap / 2;
            const size = slot - gap;
            const height = Math.max(MINE * bar.mine, 1);
            const depth = Math.max(24 * bar.pool, 1);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a bar is identified by its fixed slot in the range.
              <g key={index}>
                <rect x={left} y={24 - depth} width={size} height={depth} className="fill-fill-3" />
                {bar.quote < 1 ? (
                  <rect
                    x={left}
                    y={24 - height}
                    width={size}
                    height={height * (1 - bar.quote)}
                    className={dim ? 'fill-mix-base/50' : 'fill-mix-base'}
                  />
                ) : null}
                {bar.quote > 0 ? (
                  <rect
                    x={left}
                    y={24 - height * bar.quote}
                    width={size}
                    height={height * bar.quote}
                    className={dim ? 'fill-mix-quote/45' : 'fill-mix-quote/85'}
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : null}
      <span className="text-fg-dim text-meta">{word}</span>
    </span>
  );
}

/**
 * An amount in dollars that is live: its digits roll when it changes, as every live figure does (DESIGN.md 7, Live
 * values), unless the user turned that off. Hidden balances hide it like any amount.
 */
function LiveMoney({ value, className }: { value: string; className?: string }) {
  const { flash } = usePreferences();
  const { hidden } = useHidden();
  const text = formatUsd(value);
  if (hidden || !flash || text === null) return <Money value={value} {...(className ? { className } : {})} />;
  return (
    <span className={cn('num whitespace-nowrap font-medium text-white', className)}>
      <Roll text={text} amount={value} />
    </span>
  );
}

type CompositionProps = {
  head: ReactNode;
  base: string;
  quote: string;
  baseShare: number | null;
  pool: OpenPosition['pool'];
};

/**
 * What a part of the position is made of: its amount in dollars, a line split by the dollar share of each token
 * (the base light, the quote green), and the two token amounts under the ends of the line.
 */
function Composition({ head, base, quote, baseShare, pool }: CompositionProps) {
  const { mask } = useHidden();
  const split = baseShare === null ? null : Math.min(100, Math.max(0, baseShare * 100));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex h-5 items-baseline gap-2 overflow-hidden whitespace-nowrap">{head}</div>
      {split !== null ? (
        <svg aria-hidden className="block h-0.75 w-full">
          <rect width="100%" height="3" rx="1.5" className="fill-mix-quote/80" />
          <rect width={`${split}%`} height="3" rx="1.5" className="grow-rect fill-mix-base" />
        </svg>
      ) : null}
      <div className="num flex justify-between gap-2 text-fg-dim text-meta">
        <span className="truncate">
          {mask(tokens(base))} {pool.base.symbol}
        </span>
        <span className="truncate text-right">
          {mask(tokens(quote))} {pool.quote.symbol}
        </span>
      </div>
    </div>
  );
}

function Pool({ position }: { position: OpenPosition }) {
  const { pool } = position;
  const protocol = protocolOf(pool.identity.protocol);
  const fee = isExact(pool.feePercent) ? formatFee(pool.feePercent.value) : null;
  return (
    <Link prefetch={false} href={poolRoute(pool.identity)} className="min-w-0 rounded-control">
      <Subject
        tokens={[pool.base, pool.quote]}
        chains={[pool.identity.chain]}
        title={
          <>
            {pool.base.symbol} <span className="font-medium text-fg-dim">/ {pool.quote.symbol}</span>
          </>
        }
        under={
          <>
            <Logo name={protocol?.name ?? pool.identity.protocol} src={protocol?.logo ?? null} size={14} />
            {fee}
            <Tag>{versionLabel(pool.identity.variant)}</Tag>
          </>
        }
      />
    </Link>
  );
}

const ACTIONS = [
  { kind: 'rebalance', label: 'Rebalance', Icon: RefreshCw, sent: ['rebalance'] },
  { kind: 'add', label: 'Add liquidity', Icon: Plus, sent: ['add'] },
  { kind: 'claim', label: 'Claim fees', Icon: ArrowDownToLine, sent: ['claim-fees'] },
  { kind: 'close', label: 'Close', Icon: LogOut, sent: ['close', 'remove'] },
] as const;

type PositionRowProps = { position: OpenPosition; onAction: (action: RowAction) => void };

/**
 * How long a position has been open, as of the list's reading, with the moment it opened in its tooltip. A column of
 * its own beside the state, in the list and the workstation alike.
 */
export function PositionAge({ position, asOf }: { position: OpenPosition; asOf: number }) {
  return (
    <Tooltip content={`Opened ${formatMoment(position.openedAt)}`}>
      <span className="num whitespace-nowrap text-fg">{formatAgePair(asOf - position.openedAt)}</span>
    </Tooltip>
  );
}

/** Shared cells keep the workstation and the positions list identical. */
export function PositionValue({ position }: { position: OpenPosition }) {
  const { pool } = position;
  const value = exactValue(position.valueUsd);
  const amounts = amountsOf(position);
  return (
    <Composition
      pool={pool}
      base={amounts.base}
      quote={amounts.quote}
      baseShare={baseShareOf(amounts.base, priceOf(position), value === null ? null : Number(value))}
      head={
        <>
          {value === null ? <span className="text-fg-dim">Not valued</span> : <LiveMoney value={value} />}
          {isExact(position.changePercent) ? (
            <span className="text-meta">
              <Change percent={position.changePercent.value} />
            </span>
          ) : null}
        </>
      }
    />
  );
}

export function PositionFees({ position }: { position: OpenPosition }) {
  const { pool } = position;
  const apr = isExact(position.aprPercent) ? formatApr(position.aprPercent.value) : null;
  const fees = hasFees(position);
  const unclaimed = unclaimedOf(position);
  const unclaimedUsd = unclaimedUsdOf(position);
  if (unclaimed === null || unclaimedUsd === null) return <NotKnown what="The unclaimed fees are not read yet." />;
  return (
    <Composition
      pool={pool}
      base={unclaimed.base}
      quote={unclaimed.quote}
      baseShare={baseShareOf(unclaimed.base, priceOf(position), Number(unclaimedUsd))}
      head={
        <>
          <LiveMoney value={unclaimedUsd} className={fees ? 'text-pos' : 'text-fg-dim'} />
          {/* Out of range a position earns nothing, so it is idle rather than at its last rate. */}
          {position.state === 'out-of-range' ? (
            <span className="text-fg-dim text-meta">Idle</span>
          ) : apr ? (
            <span className="num text-fg-dim text-meta">{apr} APR</span>
          ) : null}
        </>
      }
    />
  );
}

export function PositionActions({ position, onAction }: PositionRowProps) {
  const busy = useBusy({ type: 'position', id: position.id });
  const fees = hasFees(position);
  const label = `${position.pool.base.symbol} / ${position.pool.quote.symbol}`;
  return (
    <div className="flex items-center justify-end gap-1.5">
      {/* Rebalance leads; a full range has no range to move, so it has no Rebalance at all. */}
      {ACTIONS.filter(({ kind }) => kind !== 'rebalance' || !isFullRange(position)).map(
        ({ kind, label: name, Icon, sent }) => {
          const mine = busy !== null && (sent as readonly string[]).includes(busy.kind);
          return (
            <Tooltip key={kind} content={mine ? busy.progress : name}>
              <Button
                variant="icon"
                size="icon"
                aria-label={mine ? busy.progress : `${name}, ${label}`}
                aria-busy={mine}
                // A full range has no range to move; nothing else starts while an action on it is in flight.
                disabled={
                  busy !== null || (kind === 'claim' && !fees) || (kind === 'rebalance' && isFullRange(position))
                }
                onFocus={kind === 'add' ? loadAdd : undefined}
                onPointerEnter={kind === 'add' ? loadAdd : undefined}
                onClick={() => onAction(kind)}
              >
                {/* A button without words shows its work as a turning ring in place of its icon. */}
                {mine ? <LoaderCircle aria-hidden className="animate-spin" /> : <Icon aria-hidden />}
              </Button>
            </Tooltip>
          );
        },
      )}
      <SubjectAlerts type="position" id={position.id} name={label} />
    </div>
  );
}

/**
 * One open position in one line, with nothing to open: the pool, where the price is in the range, what the
 * position holds, the fees it has not claimed, and every action on it as an icon with a tooltip.
 */
export function PositionRow({ position, asOf, onAction }: PositionRowProps & { asOf: number }) {
  return (
    <li
      className={cn(
        COLUMNS,
        'relative border-line-soft border-b px-5 py-4 transition-colors duration-200 hover:bg-surface',
      )}
    >
      {/* A position out of range is marked at its edge, so a long list can be scanned for the ones that need a move. */}
      {position.state === 'out-of-range' ? (
        <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-neg" />
      ) : null}
      <div data-area="pool" className="min-w-0">
        <Pool position={position} />
      </div>
      <div data-area="status" className="whitespace-nowrap">
        {/* A full range is always in range, and says so as the others do. */}
        <StatusPill tone={STATE_TONE[position.state]}>{STATE_WORD[position.state]}</StatusPill>
      </div>
      <div data-area="age" className="flex flex-col gap-1 text-meta">
        {/* A phone has no heading row, so the figure says what it is, above it as Position and Fees do. */}
        <span className="text-fg-dim lg:hidden">Age</span>
        <PositionAge position={position} asOf={asOf} />
      </div>
      <div data-area="range" className="min-w-0">
        <PositionRange position={position} />
      </div>
      <div data-area="shape" className="min-w-0">
        {/* On a phone it stands at the right of Age, as Fees stands at the right of Position. */}
        <PositionShape position={position} className="items-end lg:items-stretch" />
      </div>
      <div data-area="position" className="min-w-0">
        <PositionValue position={position} />
      </div>
      <div data-area="fees" className="min-w-0">
        <PositionFees position={position} />
      </div>
      <div data-area="actions" className="flex items-center justify-end gap-1.5">
        <PositionActions position={position} onAction={onAction} />
      </div>
    </li>
  );
}
