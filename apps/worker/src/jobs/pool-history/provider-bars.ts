import type { Range } from '@invictus/data';
import { type DB, type ProviderCandleRow, writeProviderCandles } from '@invictus/db';
import { type Answered, type BudgetState, mayCall, type ProviderBars } from '@invictus/providers';
import type { Kysely } from 'kysely';

const DAY = 86_400;

/** What one call is expected to cost when asking the budget (compute units); the cost the answer reports is recorded. */
const EXPECTED_COST = 5;

/** The stored resolutions a provider's bars fill, with the provider's own name for each (minutes, or `1D`). */
const RESOLUTIONS = [
  { stored: '1h', provider: '60' },
  { stored: '1d', provider: '1D' },
] as const;

/** Asks the provider for the bars of one window of one pool, in the pool's own orientation. */
export type BarsSource = (query: { from: number; to: number; resolution: string }) => Promise<Answered<ProviderBars>>;

export type ProviderBarsDeps = Readonly<{
  db: Kysely<DB>;
  poolId: string;
  source: BarsSource;
  budget: Readonly<{ state: () => Promise<BudgetState>; record: (cost: number) => Promise<void> }>;
  /** Days one call covers at most. */
  chunkDays: number;
  signal: AbortSignal;
}>;

export type ProviderBarsReport = Readonly<{
  /** Seconds of whole days stored, counted once per day (not per resolution). */
  seconds: number;
  /** Why the run ended before every range was read. */
  stopped?: 'budget' | 'rate-limited';
}>;

/** The ranges cut into windows of at most `days` whole days. */
const windows = (ranges: readonly Range[], days: number): Range[] =>
  ranges.flatMap(({ from, to }) =>
    Array.from({ length: Math.ceil((to - from) / (days * DAY)) }, (_, i) => ({
      from: from + i * days * DAY,
      to: Math.min(to, from + (i + 1) * days * DAY),
    })),
  );

/**
 * Fills whole days older than the replay window from the provider's bars, a window at a time: each window is asked at
 * every stored resolution, hourly first, and written (with its coverage) only when the provider priced at least one bar
 * of it: a window the provider does not know stays unfilled and is asked again by a later run, and the daily bars,
 * whose coverage the plan reads, are written last. A bar the provider gave no price
 * for is left out, never written as zero. Stops when the budget refuses a call or the provider rate limits. The same
 * window written again stores the same rows.
 */
export async function fillFromProvider(deps: ProviderBarsDeps, ranges: readonly Range[]): Promise<ProviderBarsReport> {
  const state = await deps.budget.state();
  let seconds = 0;
  for (const { from, to } of windows(ranges, deps.chunkDays)) {
    let stored = 0;
    for (const resolution of RESOLUTIONS) {
      deps.signal.throwIfAborted();
      if (!mayCall(state, EXPECTED_COST, 'other')) return { seconds, stopped: 'budget' };
      const { reading, cost } = await deps.source({ from, to, resolution: resolution.provider });
      state.usedToday += cost;
      await deps.budget.record(cost);
      if ('unavailable' in reading) {
        if (reading.unavailable === 'rate limited') return { seconds, stopped: 'rate-limited' };
        break;
      }
      const bars: ProviderCandleRow[] = reading.value.bars
        .filter((bar) => bar.time >= from && bar.time < to)
        .map(({ time, open, high, low, close }) => ({ bucket: new Date(time * 1000), open, high, low, close }));
      if (bars.length === 0) break;
      await writeProviderCandles(deps.db, {
        poolId: deps.poolId,
        resolution: resolution.stored,
        from: new Date(from * 1000),
        to: new Date(to * 1000),
        bars,
      });
      stored += 1;
    }
    if (stored === RESOLUTIONS.length) seconds += to - from;
  }
  return { seconds };
}
