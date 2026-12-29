import { parseAsArrayOf, parseAsBoolean, parseAsString } from 'nuqs';
// Every figure of a pool that can be kept inside a range a user types. `param` is its name in the API's query, and
// `unit` is written beside its name.
export const RANGES = [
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

export type Range = (typeof RANGES)[number];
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

export const FLAGS = [
  { id: 'rwa', label: 'Real-world asset', group: 'token', tag: 'rwa' },
  { id: 'fresh', label: 'New listing', group: 'pool', tag: 'new' },
  { id: 'hook', label: 'Has a hook', group: 'pool', tag: null },
  { id: 'dynamic', label: 'Dynamic fee', group: 'pool', tag: 'dynamic-fee' },
] as const;
export const LISTS = [
  { id: 'protocols', label: 'Protocol', group: 'pool' },
  { id: 'types', label: 'Type', group: 'pool' },
  { id: 'launchpads', label: 'Launchpad', group: 'token' },
] as const;

export const rangeSet = (filters: PoolFilters, range: Range) =>
  filters[`${range.id}Min`] !== '' || filters[`${range.id}Max`] !== '';

/** How many filters of a group narrow the list. A range counts once, a list counts once. */
export const setIn = (filters: PoolFilters, group: 'token' | 'pool') =>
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
