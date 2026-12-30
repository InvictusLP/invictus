'use client';

import type { PortfolioCalendar } from '@invictus/schemas';
import { ChevronLeft, ChevronRight, Layers } from 'lucide-react';
import { parseAsString, useQueryState } from 'nuqs';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent } from '@/components/ui/drawer';
import { PANEL, PanelLabel } from '@/components/ui/panel';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import { ShareCard } from '@/features/share/components/share-card';
import { useMoney, useReturnFocus } from '@/hooks';
import { cn } from '@/lib/cn';
import { formatAgePair, formatChange, formatMonth, formatResult, formatUsd } from '@/lib/format';
import { isExact, shownText } from '@/lib/measured';
import { usePortfolioCalendar } from '../hooks/use-portfolio';
import { closedOn, dayCard } from '../model/cards';
import { placesOf } from './calendar-grid.ts';
import { Subject } from './card';
import { RowShare } from './result-table';
import { MeasuredResult, Money, Result, Usd, useHidden } from './values';
import { FindPool, ViewState } from './view-state';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

type Entry = PortfolioCalendar['days'][number];

/** The month before or after a month, as text. */
const shift = (month: string, by: number) => {
  const [year, at] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, at - 1 + by, 1)).toISOString().slice(0, 7);
};

/** `Thursday, Oct 1, 2026`: a UTC day with its weekday. */
const longDay = (day: string) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));

const TILE =
  '@container flex min-h-14 min-w-0 flex-col justify-between rounded-control px-0.5 py-1.5 text-center inset-ring md:min-h-24 md:p-3 md:text-left';
// How strongly a day is tinted, by the size of its result against the largest of the month: three steps.
const GAIN = [
  'bg-bull/8 inset-ring-bull/20',
  'bg-bull/14 inset-ring-bull/30',
  'bg-bull/22 inset-ring-bull/45',
] as const;
const LOSS = [
  'bg-bear/8 inset-ring-bear/20',
  'bg-bear/14 inset-ring-bear/30',
  'bg-bear/22 inset-ring-bear/45',
] as const;

type DayTileProps = { day: string; entry: Entry | undefined; today: boolean; heat: 0 | 1 | 2; onOpen: () => void };

/**
 * One day of the month. A day that closed a position is tinted by its result and opens the day; a day that closed
 * none has a dash, a day that has not come is dimmed, and a day that was not valued says so.
 */
function DayTile({ day, entry, today, heat, onOpen }: DayTileProps) {
  const money = useMoney();
  const { hidden } = useHidden();
  const result = isExact(entry?.result) ? entry.result.value : null;
  const active = result !== null && result.closed > 0;
  const head = (
    <span className="flex items-center justify-center gap-1 md:justify-between">
      {/* Today is the user's own day: the red tint of "You" on Rewards, on a phone on the date itself. */}
      <span
        className={cn(
          'num font-semibold text-meta',
          active ? 'text-white' : 'text-fg-dim',
          today && 'max-md:rounded-tag max-md:bg-accent/15 max-md:px-1.5 max-md:text-accent-hi',
        )}
      >
        {Number(day.slice(8))}
      </span>
      {today ? (
        <Tag tone="own" className="max-md:sr-only">
          Today
        </Tag>
      ) : null}
    </span>
  );
  if (!active) {
    const unvalued = entry !== undefined && result === null;
    const tile = (
      <div className={cn(TILE, 'inset-ring-line-soft', !entry && 'opacity-45')}>
        {head}
        <span className="text-fg-dim text-meta md:truncate">
          {unvalued ? (
            <>
              <span className="max-md:sr-only">Not valued</span>
              <span aria-hidden className="md:hidden">
                N/A
              </span>
            </>
          ) : entry ? (
            '—'
          ) : (
            ''
          )}
        </span>
        <span />
      </div>
    );
    return unvalued && entry.result.status === 'unavailable' ? (
      <Tooltip content={entry.result.reason}>{tile}</Tooltip>
    ) : (
      tile
    );
  }
  const amount = formatResult(result.realizedUsd, money);
  const loss = amount?.startsWith('-') ?? false;
  const closed = `${result.closed} ${result.closed === 1 ? 'position' : 'positions'}`;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Open ${[longDay(day), ...(today ? ['today'] : []), ...(hidden || !amount ? [] : [amount]), closed].join(', ')}`}
      className={cn(
        TILE,
        'cursor-pointer transition duration-200 ease-ui hover:brightness-125',
        loss ? LOSS[heat] : GAIN[heat],
      )}
    >
      {head}
      {/* The result shrinks with its tile, so the longest amount, ten signs such as `-Rp10,3 jt`, still fits a
          narrow one; it never grows past the size of a pair. */}
      <Result value={result.realizedUsd} className="hidden truncate text-pair-fit md:block" />
      {/* On a phone a day holds the result in short, with its sign; the day opens with all of it. */}
      <Result short value={result.realizedUsd} className="text-caps md:hidden" />
      <span className="num hidden items-center gap-1 text-caps text-fg-soft md:flex">
        <Layers aria-hidden className="size-3" />
        {result.closed}
      </span>
    </button>
  );
}

function DayBreakdown({ data, day, onClose }: { data: PortfolioCalendar; day: string | null; onClose: () => void }) {
  const money = useMoney();
  const { mask } = useHidden();
  const entry = data.days.find((item) => item.day === day);
  const result = isExact(entry?.result) ? entry.result.value : null;
  // A position belongs to the UTC day it was closed on.
  const rows = day ? closedOn(data, day) : [];
  const card = day ? dayCard(data, day, money) : null;
  return (
    <Drawer open={day !== null} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent
        title={day ? longDay(day) : 'Day'}
        description="The result of this day and the positions closed on it"
        footer={
          card ? (
            <span className="ml-auto">
              <ShareCard content={card} />
            </span>
          ) : null
        }
      >
        {result ? (
          <div className="flex flex-col">
            <dl className="grid grid-cols-2 border-line border-b">
              <div className="flex flex-col gap-1 border-line-soft border-r border-b p-5">
                <dt>
                  <PanelLabel>Realized</PanelLabel>
                </dt>
                <dd className="text-title">
                  <Result value={result.realizedUsd} />
                </dd>
              </div>
              <div className="flex flex-col gap-1 border-line-soft border-b p-5">
                <dt>
                  <PanelLabel>Fees</PanelLabel>
                </dt>
                <dd className="text-title">
                  <Money value={result.feesUsd} />
                </dd>
              </div>
              <div className="flex flex-col gap-1 border-line-soft border-r p-5">
                <dt>
                  <PanelLabel>Volume</PanelLabel>
                </dt>
                <dd className="text-pair">
                  <Money value={result.volumeUsd} />
                </dd>
              </div>
              <div className="flex flex-col gap-1 p-5">
                <dt>
                  <PanelLabel>Closed</PanelLabel>
                </dt>
                <dd className="num font-medium text-pair text-white">{result.closed}</dd>
              </div>
            </dl>
            <ul className="flex flex-col">
              {rows.map((row) =>
                row.subject.kind === 'position' ? (
                  <li key={row.key} className="flex flex-col gap-3 border-line-soft border-b px-5 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <Subject
                        tokens={[row.subject.pool.base, row.subject.pool.quote]}
                        chains={[row.subject.pool.identity.chain]}
                        title={`${row.subject.pool.base.symbol} / ${row.subject.pool.quote.symbol}`}
                        under={`Held ${formatAgePair(row.subject.heldSeconds)}`}
                      />
                      <span className="flex flex-col items-end gap-0.5">
                        <MeasuredResult value={row.netUsd} asOf={data.asOf} />
                        <span className="num text-fg-muted text-meta">
                          {shownText(row.netPercent, formatChange) ?? '—'}
                        </span>
                      </span>
                    </div>
                    <div className="flex items-end gap-3">
                      <dl className="grid flex-1 grid-cols-3 gap-3 text-meta">
                        {[
                          ['Deposited', mask(shownText(row.capitalUsd, (text) => formatUsd(text, money)))],
                          ['Exit value', mask(shownText(row.exitUsd, (text) => formatUsd(text, money)))],
                          ['Fees', mask(shownText(row.feesUsd, (text) => formatUsd(text, money)))],
                        ].map(([name, text]) => (
                          <div key={name} className="flex flex-col gap-0.5">
                            <dt className="text-fg-muted">{name}</dt>
                            <dd className="num font-medium text-fg-strong">{text}</dd>
                          </div>
                        ))}
                      </dl>
                      <RowShare row={row} asOf={data.asOf} />
                    </div>
                  </li>
                ) : null,
              )}
            </ul>
          </div>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}

function Month({ data, onMonth }: { data: PortfolioCalendar; onMonth: (month: string | null) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  useReturnFocus(open !== null);
  const byDay = new Map(data.days.map((entry) => [entry.day, entry]));
  const current = data.today.slice(0, 7);
  const { totals } = data;
  // The largest result of the month, either way, is the full tint; a day is tinted by its part of it.
  const size = (entry: Entry | undefined) =>
    isExact(entry?.result) ? Math.abs(Number(entry.result.value.realizedUsd)) : 0;
  const largest = Math.max(...data.days.map(size), 1);
  const heatOf = (entry: Entry | undefined) => (size(entry) > largest * 0.6 ? 2 : size(entry) > largest * 0.2 ? 1 : 0);
  return (
    <>
      {/* One card that still fills the page. */}
      <section aria-label="Calendar" className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', PANEL)}>
        <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="font-semibold text-pair text-white">{formatMonth(data.month)}</h2>
            <MeasuredResult value={totals.realizedUsd} asOf={data.asOf} />
            <span className="num text-fg-muted text-meta">
              <span className="font-semibold text-bull">{totals.profitDays}</span>
              <span className="sr-only"> gain</span>
              <span className="px-1.5 text-fg-faint">/</span>
              <span className="font-semibold text-bear">{totals.lossDays}</span>
              <span className="sr-only"> loss</span> days
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Tooltip content="Previous month">
              <Button
                variant="icon"
                size="icon"
                aria-label="Previous month"
                disabled={data.firstMonth === null || data.month <= data.firstMonth}
                onClick={() => onMonth(shift(data.month, -1))}
              >
                <ChevronLeft aria-hidden />
              </Button>
            </Tooltip>
            <Button variant="chip" size="lg" disabled={data.month === current} onClick={() => onMonth(null)}>
              Today
            </Button>
            <Tooltip content="Next month">
              <Button
                variant="icon"
                size="icon"
                aria-label="Next month"
                disabled={data.month >= current}
                onClick={() => onMonth(shift(data.month, 1))}
              >
                <ChevronRight aria-hidden />
              </Button>
            </Tooltip>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
          <div className="flex min-h-0 flex-1 md:min-w-200 flex-col">
            <div className="grid h-10 shrink-0 grid-cols-7 items-center gap-1 px-2 max-md:text-center md:gap-1.5 md:px-5">
              {WEEKDAYS.map((name, index) => (
                <span key={name} className={cn('text-meta', index > 4 ? 'text-fg-faint' : 'text-fg-dim')}>
                  {name}
                </span>
              ))}
            </div>
            <div className="grid flex-1 auto-rows-fr grid-cols-7 gap-1 px-2 pb-2 md:gap-1.5 md:px-5 md:pb-5">
              {placesOf(data.month).map((place) =>
                place.day === null ? (
                  <div key={place.key} />
                ) : (
                  <DayTile
                    key={place.key}
                    day={place.day}
                    entry={byDay.get(place.day)}
                    today={place.day === data.today}
                    heat={heatOf(byDay.get(place.day))}
                    onOpen={() => setOpen(place.day)}
                  />
                ),
              )}
            </div>
          </div>
        </div>
        <footer className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-line border-t px-5 py-2 text-fg-soft text-meta">
          <span className="num text-fg-dim">UTC</span>
          <div className="flex items-center gap-5">
            <span className="inline-flex items-baseline gap-1.5">
              Volume <Usd value={totals.volumeUsd} asOf={data.asOf} />
            </span>
            <span className="inline-flex items-baseline gap-1.5">
              Fees <Usd value={totals.feesUsd} asOf={data.asOf} />
            </span>
          </div>
        </footer>
      </section>
      <DayBreakdown data={data} day={open} onClose={() => setOpen(null)} />
    </>
  );
}

/**
 * Calendar, after the portfolio of the earlier terminal: one month of tiles that fills the page, each tinted by the
 * result of the positions closed on that day. One request for the month shown.
 */
/** An account that never closed a position. Its card is not offered to share either. */
export const calendarEmpty = (data: PortfolioCalendar) => data.firstMonth === null;

export function CalendarTab() {
  const [param, setMonth] = useQueryState('month', parseAsString);
  // A month that is not one is not sent: the calendar then shows the current month.
  const query = usePortfolioCalendar(param && MONTH.test(param) ? param : null);
  return (
    <ViewState
      fill
      query={query}
      view="calendar"
      isEmpty={calendarEmpty}
      empty="No closed positions yet"
      action={<FindPool />}
    >
      {(data) => <Month data={data} onMonth={(month) => void setMonth(month)} />}
    </ViewState>
  );
}
