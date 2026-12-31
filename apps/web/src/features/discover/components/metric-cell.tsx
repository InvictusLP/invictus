'use client';

import type { Measured } from '@invictus/schemas';
import { memo } from 'react';
import { useAnswerTime } from '@/components/states/answer-time';
import { Change, DirectionMark } from '@/components/states/change';
import { MeasuredValue } from '@/components/states/measured-value';
import { HoverCard } from '@/components/ui/hover-card';
import { cn } from '@/lib/cn';
import { formatChange, formatMoment } from '@/lib/format';
import { shownValue } from '@/lib/measured';

/** The exact value of a measured figure, or null while the figure is missing. */

type MetricCellProps = {
  /** The metric's name, as its card writes it: "TVL". */
  name: string;
  /** What the metric is, in a few words, when its name does not say it. */
  meaning?: string;
  value: Measured<string | number>;
  /** The figure as the list writes it, or null when it cannot be written. */
  format: (value: string | number) => string | null;
  /** The figure in full, for the tooltip and the popover. */
  formatExact: (value: string | number) => string | null;
  /** The name of the second line: "Change over 1d", "Token age". */
  underName: string;
  /** The second line as a change in percent over the timeframe. */
  change?: Measured<string>;
  /** The second line as another figure: as the list writes it, and in full. */
  second?: { text: string | null; exact: string | null };
  timeframe: string;
  /** What the cell says to a screen reader while the figure is missing, in place of a dash. */
  unknown?: string;
  /** Whether the value never changes once it is known: a stale one is marked by the word, with no age beside it. */
  fixed?: boolean;
  /** Whether the digits of the figure roll when it changes. */
  roll?: boolean;
};

const none = <span className="text-fg-dim">Not available</span>;

/** When the figures were read. It is drawn only while a card is open, so a new answer redraws nothing else. */
function ReadAt() {
  return <p className="text-caps text-fg-dim">Updated {formatMoment(useAnswerTime())}</p>;
}

/** A figure that arrived stale carries its age, counted from the answer it came in. */
function Figure({ value, format, roll }: Pick<MetricCellProps, 'value' | 'format' | 'roll'>) {
  const asOf = useAnswerTime();
  const amount = shownValue(value);
  return roll ? (
    <MeasuredValue value={value} format={format} asOf={asOf} rollOn={amount === null ? null : String(amount)} />
  ) : (
    <MeasuredValue value={value} format={format} asOf={asOf} />
  );
}
// Only a stale figure reads the time of the answer; the others are drawn again only when their value changes.
const StillFigure = memo(function StillFigure({
  value,
  format,
  roll,
}: Pick<MetricCellProps, 'value' | 'format' | 'roll'>) {
  const amount = shownValue(value);
  return roll ? (
    <MeasuredValue value={value} format={format} asOf={0} rollOn={amount === null ? null : String(amount)} />
  ) : (
    <MeasuredValue value={value} format={format} asOf={0} />
  );
});

/**
 * One metric of a pool in the list: its figure, and a second figure under it. Both lines are always there, so the rows
 * keep one rhythm, and both end in the slot of the triangle, so the figures of a column line up. A figure that just
 * moved gets no red or green mark: the change under it already says which way the period went by
 * its sign and its colour. Pointing at the cell opens a card with the figure in full, the figure under
 * it by name, what the metric is when its name does not say it, and when it was read. It sits above the row's link, so it is its own control.
 */
export const MetricCell = memo(function MetricCell(props: MetricCellProps) {
  const { name, meaning, value, format, formatExact, underName, change, second, roll = false, unknown, fixed } = props;
  const amount = shownValue(value);
  const shown = amount === null ? null : format(amount);
  const full = amount === null ? null : formatExact(amount);
  const staleAt = fixed && value.status === 'stale' ? value.observedAt : null;
  const percent = change ? shownValue(change) : null;
  const underShown = change ? (percent === null ? null : formatChange(percent)) : (second?.text ?? null);

  return (
    <HoverCard
      content={
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-0.5">
            <span className="font-medium text-caps text-fg-dim uppercase tracking-wider">{name}</span>
            <span className="num wrap-anywhere font-semibold text-pair text-white">{full ?? none}</span>
          </div>
          <div className="flex items-baseline justify-between gap-4 border-line border-t pt-2.5 text-meta">
            <span className="text-fg-soft">{underName}</span>
            <span className="num text-right font-medium text-white">
              {change ? percent === null ? none : <Change percent={percent} mark="flat" /> : (second?.exact ?? none)}
            </span>
          </div>
          {meaning ? <p className="text-fg-soft text-meta">{meaning}</p> : null}
          <ReadAt />
        </div>
      }
    >
      <button
        type="button"
        // A press on the figure opens the row's pool, as one anywhere else on the row does.
        data-row-press
        aria-label={
          unknown && value.status === 'unavailable'
            ? `${unknown}; ${underName}: ${second?.exact ?? 'not available'}`
            : `${shown ?? '—'} ${underShown ?? '—'}; ${name}: ${full ?? 'not available'}${staleAt === null ? '' : `; Stale reading: ${formatMoment(staleAt)}`}`
        }
        className={cn(
          'relative z-20 -mr-1.5 flex cursor-pointer flex-col items-end gap-0.5 rounded-control py-1 pr-1.5 pl-2 text-num transition-colors duration-200 ease-ui hover:bg-fill-3 data-[state=open]:bg-fill-3',
          // Three lines in the height of a row.
          staleAt !== null && 'gap-0 leading-none',
        )}
      >
        <span className="flex items-center gap-1">
          {staleAt !== null ? (
            <span className="num whitespace-nowrap font-medium text-fg-soft">{shown ?? '—'}</span>
          ) : value.status === 'stale' ? (
            <Figure value={value} format={format} roll={roll} />
          ) : (
            <StillFigure value={value} format={format} roll={roll} />
          )}
          {/* The slot of the triangle stays, so the figures of a column line up; a figure that moved is not marked
              red or green: its digits roll, when the setting asks, and the list reorders. */}
          <DirectionMark direction="flat" />
        </span>
        {/* A tap opens the pool, not the card, so the state is said in the cell itself, under the figure it is of. */}
        {staleAt === null ? null : (
          <span className="flex items-center gap-1 text-caps text-fg-soft leading-none">
            Stale
            <DirectionMark direction="flat" />
          </span>
        )}
        <span className={cn('num flex h-4.5 items-center text-fg-dim text-meta', staleAt !== null && 'h-4')}>
          {percent !== null ? (
            <Change percent={percent} mark="flat" />
          ) : (
            <span className="inline-flex items-center gap-1">
              {underShown ?? '—'}
              <DirectionMark direction="flat" />
            </span>
          )}
        </span>
      </button>
    </HoverCard>
  );
});
