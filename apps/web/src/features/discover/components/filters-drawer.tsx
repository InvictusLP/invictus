'use client';

import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { parseAsArrayOf, parseAsBoolean, parseAsString } from 'nuqs';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { launchpadLogo, protocolOf, versionLabel } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Drawer, DrawerClose, DrawerContent, DrawerSection, DrawerTrigger } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { notices } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import type { PoolFacets, PoolTimeframe } from '@/internal/schemas/public';
import { cn } from '@/lib/cn';
import { usePoolFacets } from '../hooks/use-pool-list';

// Every figure of a pool that can be kept inside a range a user types. `param` is its name in the API's query, and
// `unit` is written beside its name.
const RANGES = [
  { id: 'marketCap', param: 'MarketCapUsd', label: 'Market cap', unit: 'USD', group: 'token' },
  { id: 'tokenAge', param: 'TokenAgeHours', label: 'Token age', unit: 'hours', group: 'token' },
  {
    id: 'change',
    param: 'PriceChangePercent',
    label: 'Price change',
    unit: '%',
    group: 'token',
    timed: true,
    signed: true,
  },
  { id: 'poolAge', param: 'PoolAgeMinutes', label: 'Pool age', unit: 'minutes', group: 'pool' },
  { id: 'tvl', param: 'TvlUsd', label: 'TVL', unit: 'USD', group: 'pool' },
  { id: 'volume', param: 'VolumeUsd', label: 'Volume', unit: 'USD', group: 'pool', timed: true },
  { id: 'fees', param: 'FeesUsd', label: 'Fees', unit: 'USD', group: 'pool', timed: true },
  { id: 'apr', param: 'AprPercent', label: 'Fee APR', unit: '%', group: 'pool' },
  { id: 'fee', param: 'FeePercent', label: 'Base fee', unit: '%', group: 'pool' },
  { id: 'spacing', param: 'Spacing', label: 'Tick spacing or bin step', unit: '', group: 'pool' },
] as const satisfies readonly {
  id: string;
  param: string;
  label: string;
  unit: string;
  group: 'token' | 'pool';
  timed?: boolean;
  signed?: boolean;
}[];

type Range = (typeof RANGES)[number];
type RangeKey = `${Range['id']}Min` | `${Range['id']}Max`;

const text = parseAsString.withDefault('');
const many = parseAsArrayOf(parseAsString).withDefault([]);
const flag = parseAsBoolean.withDefault(false);

/** The filters, as they are written in the URL: both ends of every range, then the lists and the ticks. */
export const FILTER_PARSERS = {
  ...(Object.fromEntries(
    RANGES.flatMap((range) => [`${range.id}Min`, `${range.id}Max`]).map((key) => [key, text]),
  ) as Record<RangeKey, typeof text>),
  protocols: many,
  types: many,
  launchpads: many,
  hook: flag,
  dynamic: flag,
  rwa: flag,
  fresh: flag,
};

export type PoolFilters = Record<RangeKey, string> & {
  protocols: string[];
  types: string[];
  launchpads: string[];
  hook: boolean;
  dynamic: boolean;
  rwa: boolean;
  fresh: boolean;
};

const FLAGS = [
  { id: 'rwa', label: 'Real-world asset', group: 'token', tag: 'rwa' },
  { id: 'fresh', label: 'New listing', group: 'pool', tag: 'new' },
  { id: 'hook', label: 'Has a hook', group: 'pool', tag: null },
  { id: 'dynamic', label: 'Dynamic fee', group: 'pool', tag: 'dynamic-fee' },
] as const;
const LISTS = [
  { id: 'protocols', label: 'Protocol', group: 'pool' },
  { id: 'types', label: 'Type', group: 'pool' },
  { id: 'launchpads', label: 'Launchpad', group: 'token' },
] as const;

/** An end of a range as it may be sent: a whole or decimal number, with a sign only where one makes sense. */
const NUMBER = /^-?\d{1,18}(\.\d{1,6})?$/;
/** What may be in the field while it is being typed. */
const TYPING = /^-?\d{0,18}(\.\d{0,6})?$/;

const rangeSet = (filters: PoolFilters, range: Range) =>
  filters[`${range.id}Min`] !== '' || filters[`${range.id}Max`] !== '';

/** How many filters of a group narrow the list. A range counts once, a list counts once. */
const setIn = (filters: PoolFilters, group: 'token' | 'pool') =>
  RANGES.filter((range) => range.group === group && rangeSet(filters, range)).length +
  LISTS.filter((list) => list.group === group && filters[list.id].length > 0).length +
  FLAGS.filter((item) => item.group === group && filters[item.id]).length;

/** How many of the filters narrow the list. */
export const activeFilters = (filters: PoolFilters) => setIn(filters, 'token') + setIn(filters, 'pool');

/** The filters as the API takes them: only what is set, a list joined by commas, the ticks as labels. */
export const toQuery = (filters: PoolFilters): Record<string, string | undefined> => ({
  ...Object.fromEntries(
    RANGES.flatMap((range) => [
      [`min${range.param}`, filters[`${range.id}Min`] || undefined],
      [`max${range.param}`, filters[`${range.id}Max`] || undefined],
    ]),
  ),
  protocols: filters.protocols.join(',') || undefined,
  variants: filters.types.join(',') || undefined,
  launchpads: filters.launchpads.join(',') || undefined,
  tags: FLAGS.flatMap((item) => (item.tag && filters[item.id] ? [item.tag] : [])).join(',') || undefined,
  hasHook: filters.hook ? 'true' : undefined,
});

/** A number as text with its thousands separated: `5000000.5` is `5,000,000.5`. Only the whole part is grouped. */
const grouped = (number: string) => {
  const [whole = '', fraction] = number.split('.');
  const separated = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined ? separated : `${separated}.${fraction}`;
};

/** One end of a range: a number typed freely, with a button that empties it once it is set. */
function Bound({
  label,
  value,
  signed,
  onChange,
}: {
  label: string;
  value: string;
  signed: boolean;
  onChange: (next: string) => void;
}) {
  const [typed, setTyped] = useState(value);
  const [editing, setEditing] = useState(false);
  // The value was changed from outside: "Clear all", a summary chip, or the back button.
  useEffect(() => setTyped(value), [value]);
  const set = typed !== '';
  const invalid = set && !NUMBER.test(typed);

  const onType = (next: string) => {
    const cleaned = next.replace(/,/g, '').trim();
    if (!TYPING.test(cleaned) || (!signed && cleaned.startsWith('-'))) return;
    setTyped(cleaned);
    // Half a number ("12." or "-") stays in the field and is not sent; a whole one, or nothing, is.
    if (cleaned === '' || NUMBER.test(cleaned)) onChange(cleaned);
  };

  return (
    <div className="relative flex min-w-0 flex-1 items-center">
      <span aria-hidden className="pl-3 font-medium text-caps text-fg-dim uppercase tracking-wider">
        {label}
      </span>
      <input
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        aria-invalid={invalid}
        // Thousands are separated while the field is at rest, and not while it is being typed in.
        value={editing ? typed : grouped(typed)}
        onFocus={() => setEditing(true)}
        onChange={(event) => onType(event.target.value)}
        onBlur={() => {
          setEditing(false);
          if (invalid) setTyped(value);
        }}
        className="num h-full w-full min-w-0 bg-transparent pr-7 pl-2 text-right font-medium text-white outline-none focus-visible:outline-none"
      />
      {set ? (
        <button
          type="button"
          aria-label={`Clear ${label}`}
          onClick={() => onType('')}
          className="absolute right-1 flex size-5.5 items-center justify-center rounded-seg text-fg-soft transition-colors duration-200 ease-ui hover:text-white"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

type RangeFieldProps = {
  range: Range;
  timeframe: PoolTimeframe;
  value: PoolFilters;
  onChange: (change: Partial<PoolFilters>) => void;
};

/** A range: its name and unit, then one field in two halves, the least value and the greatest. */
function RangeField({ range, timeframe, value, onChange }: RangeFieldProps) {
  const min = value[`${range.id}Min`];
  const max = value[`${range.id}Max`];
  const set = min !== '' || max !== '';
  // Both ends are plain numbers here, so they can be compared as numbers to say that the range is empty.
  const empty = min !== '' && max !== '' && Number(min) > Number(max);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className={cn('font-medium', set ? 'text-white' : 'text-fg')}>
          {range.label}
          {'timed' in range ? <span className="num ml-1.5 text-fg-dim text-meta">{timeframe}</span> : null}
        </span>
        {range.unit ? <span className="num text-fg-dim text-meta">{range.unit}</span> : null}
      </div>
      <div
        className={cn(
          'flex h-10 items-stretch rounded-input inset-ring transition duration-200 ease-ui',
          empty
            ? 'bg-neg/8 inset-ring-neg/60'
            : set
              ? 'bg-accent/8 inset-ring-accent/55'
              : 'bg-fill-1 inset-ring-line focus-within:inset-ring-ring hover:inset-ring-line-hover',
        )}
      >
        <Bound
          label="Min"
          value={min}
          signed={'signed' in range}
          onChange={(next) => onChange({ [`${range.id}Min`]: next })}
        />
        <span aria-hidden className="my-2.5 w-px bg-line" />
        <Bound
          label="Max"
          value={max}
          signed={'signed' in range}
          onChange={(next) => onChange({ [`${range.id}Max`]: next })}
        />
      </div>
      {empty ? (
        <span className="text-meta text-neg">The least value is above the greatest, so no pool can pass.</span>
      ) : null}
    </div>
  );
}

type TickProps = {
  checked: boolean;
  count: number | undefined;
  onChange: (next: boolean) => void;
  children: ReactNode;
};

/** A tick as a row that can be pressed anywhere: its box, its name and how many pools have it. */
function Tick({ checked, count, onChange, children }: TickProps) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex h-10 cursor-pointer items-center gap-2.5 rounded-input px-3 inset-ring transition duration-200 ease-ui',
        checked
          ? 'bg-accent/8 text-white inset-ring-accent/55'
          : 'bg-fill-1 text-fg inset-ring-line hover:text-white hover:inset-ring-line-hover',
      )}
    >
      <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
      <span className="flex-1 truncate font-medium">{children}</span>
      {count === undefined ? null : <span className="num text-fg-dim text-meta">{count}</span>}
    </label>
  );
}

/** A choice that is on or off, with how many pools have it. On is the tint of the brand red inside its outline. */
function Choice({
  on,
  count,
  onToggle,
  children,
}: {
  on: boolean;
  count: number;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        'inline-flex h-8.5 items-center gap-2 rounded-full pr-3 pl-2.5 font-medium inset-ring transition duration-200 ease-ui active:scale-95',
        on
          ? 'bg-accent/10 text-white inset-ring-accent/60'
          : 'bg-fill-1 text-fg inset-ring-line hover:text-white hover:inset-ring-line-hover',
      )}
    >
      {children}
      <span className={cn('num text-meta', on ? 'text-fg-soft' : 'text-fg-dim')}>{count}</span>
    </button>
  );
}

const toggled = (list: string[], item: string) =>
  list.includes(item) ? list.filter((other) => other !== item) : [...list, item];

/** The choices of a facet, with one that is set but that no pool has any more kept at a count of 0, so it can be taken off. */
const withChosen = <T extends { id: string; count: number }>(facet: T[], chosen: string[], make: (id: string) => T) => [
  ...facet,
  ...chosen.filter((item) => !facet.some((other) => other.id === item)).map(make),
];

/** A filter that is set, in a few words: `TVL 10,000 – 5,000,000`, `Base fee ≤ 0.3`, `Protocol 2`. */
const summary = (filters: PoolFilters, timeframe: PoolTimeframe) => [
  ...RANGES.filter((range) => rangeSet(filters, range)).map((range) => {
    const min = grouped(filters[`${range.id}Min`]);
    const max = grouped(filters[`${range.id}Max`]);
    const name = 'timed' in range ? `${range.label} ${timeframe}` : range.label;
    return {
      key: range.id,
      label: `${name} ${min && max ? `${min} – ${max}` : min ? `≥ ${min}` : `≤ ${max}`}`,
      clear: { [`${range.id}Min`]: '', [`${range.id}Max`]: '' } as Partial<PoolFilters>,
    };
  }),
  ...LISTS.filter((list) => filters[list.id].length > 0).map((list) => ({
    key: list.id,
    label: `${list.label} ${filters[list.id].length}`,
    clear: { [list.id]: [] } as Partial<PoolFilters>,
  })),
  ...FLAGS.filter((item) => filters[item.id]).map((item) => ({
    key: item.id,
    label: item.label,
    clear: { [item.id]: false } as Partial<PoolFilters>,
  })),
];

type FiltersDrawerProps = {
  value: PoolFilters;
  timeframe: PoolTimeframe;
  /** The chain and the tab the list is for: the choices are read for them. */
  scope: Record<string, string | number | undefined>;
  /** A change to some filters, or null to clear them all. */
  onChange: (change: Partial<PoolFilters> | null) => void;
};

/**
 * The filters of the pool list, in a drawer from the right. Every figure of a pool has a range that is typed freely;
 * the lists and the ticks are read from the pools there are, each with its count. What is set is summed up at the top,
 * where each filter can be taken off by itself. A change applies at once, and lives in the URL.
 */
export function FiltersDrawer({ value, timeframe, scope, onChange }: FiltersDrawerProps) {
  const [open, setOpen] = useState(false);
  const [launchpadsOpen, setLaunchpadsOpen] = useState(false);
  const facets = usePoolFacets(scope, open);
  const data: PoolFacets | undefined = facets.data;
  const active = activeFilters(value);
  const set = summary(value, timeframe);
  const countOf = (flagId: (typeof FLAGS)[number]['id']) => {
    const tag = FLAGS.find((item) => item.id === flagId)?.tag;
    return tag ? data?.tags.find((item) => item.id === tag)?.count : data?.hooked;
  };

  const ranges = (group: Range['group']) =>
    RANGES.filter((range) => range.group === group).map((range) => (
      <RangeField key={range.id} range={range} timeframe={timeframe} value={value} onChange={onChange} />
    ));
  const ticks = (group: 'token' | 'pool') => (
    <div className="grid grid-cols-2 gap-2">
      {FLAGS.filter((item) => item.group === group).map((item) => (
        <Tick
          key={item.id}
          checked={value[item.id]}
          count={countOf(item.id)}
          onChange={(next) => onChange({ [item.id]: next })}
        >
          {item.label}
        </Tick>
      ))}
    </div>
  );
  const sectionCount = (group: 'token' | 'pool') => {
    const count = setIn(value, group);
    return count > 0 ? (
      <span className="num rounded-pill bg-accent/14 px-2 py-0.5 font-medium text-accent-hi text-meta">
        {count} set
      </span>
    ) : null;
  };
  const choices = (content: (facet: PoolFacets) => ReactNode) =>
    data ? (
      <div className="flex flex-wrap gap-1.5">{content(data)}</div>
    ) : facets.isError ? (
      <p className="text-fg-soft">These choices could not be read.</p>
    ) : (
      <div className="flex flex-wrap gap-1.5">
        {['a', 'b', 'c', 'd'].map((key) => (
          <Skeleton key={key} className="h-8.5 w-24" />
        ))}
      </div>
    );

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <Tooltip content="Filter pools">
        <DrawerTrigger asChild>
          <Button
            variant="icon"
            size="icon"
            aria-label={active > 0 ? `Filters, ${active} set` : 'Filters'}
            className="relative"
          >
            <SlidersHorizontal aria-hidden />
            {active > 0 ? (
              <span className="num -top-1.5 -right-1.5 absolute flex h-4.5 min-w-4.5 items-center justify-center rounded-pill bg-light px-1 font-semibold text-caps text-ink">
                {active}
              </span>
            ) : null}
          </Button>
        </DrawerTrigger>
      </Tooltip>
      <DrawerContent
        title="Filter by"
        description="Narrow the pool list. A change applies at once."
        aside={
          active > 0 ? (
            <span className="num rounded-pill bg-light px-2 py-0.5 font-semibold text-ink text-meta">{active}</span>
          ) : null
        }
        footer={
          <>
            <Button
              variant="chip"
              size="lg"
              disabled={active === 0}
              onClick={() => {
                const before = value;
                onChange(null);
                notices.filtersCleared(active, () => onChange(before));
              }}
            >
              Clear all
            </Button>
            <DrawerClose asChild>
              <Button size="lg" className="flex-1">
                Done
              </Button>
            </DrawerClose>
          </>
        }
      >
        {/* What is set, each with its own way off. It stays at the top while the groups scroll under it. */}
        <div className="sticky top-0 z-10 flex min-h-12 flex-wrap items-center gap-1.5 border-line-soft border-b bg-panel/95 px-5 py-2.5 backdrop-blur-md">
          {set.length === 0 ? (
            <span className="text-fg-soft">
              {data ? `${data.total.toLocaleString('en-US')} pools. No filter is set.` : 'No filter is set.'}
            </span>
          ) : (
            set.map((item) => (
              <span
                key={item.key}
                className="num flex h-7 items-center rounded-pill bg-accent/10 pl-2.5 font-medium text-meta text-white inset-ring inset-ring-accent/45"
              >
                {item.label}
                <Tooltip content="Remove filter">
                  <button
                    type="button"
                    aria-label={`Remove ${item.label}`}
                    onClick={() => onChange(item.clear)}
                    className="flex h-full items-center pr-2 pl-1.5 text-fg-soft transition-colors duration-200 ease-ui hover:text-white"
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                </Tooltip>
              </span>
            ))
          )}
        </div>

        {facets.isError ? (
          <div className="flex items-center justify-between gap-3 border-line-soft border-b px-5 py-3 text-fg-soft">
            The choices could not be read from the API.
            <Button variant="quiet" size="sm" onClick={() => void facets.refetch()}>
              Retry
            </Button>
          </div>
        ) : null}

        <DrawerSection title="Token" aside={sectionCount('token')}>
          {ranges('token')}
          {ticks('token')}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              aria-expanded={launchpadsOpen}
              onClick={() => setLaunchpadsOpen((was) => !was)}
              className={cn(
                'flex h-10 items-center justify-between gap-3 rounded-input px-3 font-medium inset-ring transition duration-200 ease-ui',
                value.launchpads.length > 0
                  ? 'bg-accent/8 text-white inset-ring-accent/55'
                  : 'bg-fill-1 text-fg inset-ring-line hover:text-white hover:inset-ring-line-hover',
              )}
            >
              <span>
                Launchpads
                {value.launchpads.length > 0 ? (
                  <span className="num ml-2 text-accent-hi">{value.launchpads.length}</span>
                ) : null}
              </span>
              <ChevronDown
                aria-hidden
                className={cn(
                  'size-4 text-fg-soft transition-transform duration-250 ease-ui',
                  launchpadsOpen && 'rotate-180',
                )}
              />
            </button>
            {launchpadsOpen || value.launchpads.length > 0
              ? choices((facet) =>
                  facet.launchpads.length === 0 && value.launchpads.length === 0 ? (
                    <p className="text-fg-soft">No pool here came from a launchpad.</p>
                  ) : (
                    withChosen(facet.launchpads, value.launchpads, (id) => ({ id, name: id, count: 0 })).map((item) => (
                      <Choice
                        key={item.id}
                        on={value.launchpads.includes(item.id)}
                        count={item.count}
                        onToggle={() => onChange({ launchpads: toggled(value.launchpads, item.id) })}
                      >
                        <Logo name={item.name} src={launchpadLogo(item.id)} size={16} />
                        {item.name}
                      </Choice>
                    ))
                  ),
                )
              : null}
          </div>
        </DrawerSection>

        <DrawerSection title="Pool" aside={sectionCount('pool')}>
          <div className="flex flex-col gap-2">
            <span className="font-medium text-fg">Protocol</span>
            {choices((facet) =>
              withChosen(facet.protocols as { id: string; count: number }[], value.protocols, (id) => ({
                id,
                count: 0,
              })).map((item) => {
                const info = protocolOf(item.id);
                return (
                  <Choice
                    key={item.id}
                    on={value.protocols.includes(item.id)}
                    count={item.count}
                    onToggle={() => onChange({ protocols: toggled(value.protocols, item.id) })}
                  >
                    <Logo name={info?.name ?? item.id} src={info?.logo ?? null} size={16} />
                    {info?.name ?? item.id}
                  </Choice>
                );
              }),
            )}
          </div>
          <div className="flex flex-col gap-2">
            <span className="font-medium text-fg">Type</span>
            {choices((facet) =>
              withChosen(facet.variants, value.types, (id) => ({ id, count: 0 })).map((item) => (
                <Choice
                  key={item.id}
                  on={value.types.includes(item.id)}
                  count={item.count}
                  onToggle={() => onChange({ types: toggled(value.types, item.id) })}
                >
                  <span className="num pl-0.5">{versionLabel(item.id)}</span>
                </Choice>
              )),
            )}
          </div>
          {ticks('pool')}
          {ranges('pool')}
        </DrawerSection>
      </DrawerContent>
    </Drawer>
  );
}
