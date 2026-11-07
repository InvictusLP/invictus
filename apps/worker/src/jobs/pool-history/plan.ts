import { addRange, type Range, subtractRanges } from '@invictus/data';

const DAY = 86_400;
const floorDay = (time: number): number => time - (time % DAY);
const ceilDay = (time: number): number => floorDay(time + DAY - 1);

export type PlanInput = Readonly<{
  /** Where the indexer's coverage of the pool begins (Unix seconds); none until it has recorded any. */
  ownStart: number | undefined;
  /** When the pool was created on chain, if known. */
  createdAt: number | undefined;
  now: number;
  /** How many days before the indexer's coverage the pool's own logs are replayed. */
  replayDays: number;
  /** How far back a provider's bars are taken. */
  providerDays: number;
  /** Sorted, disjoint coverage the history and the provider already hold. */
  held: Readonly<{ history: readonly Range[]; provider: readonly Range[] }>;
}>;

export type HistoryPlan = Readonly<{
  /** Whole days to rebuild from the pool's logs: below the indexer's coverage, never inside it. */
  replay: readonly Range[];
  /** Whole days older than those, which only a provider's bars can fill. */
  provider: readonly Range[];
}>;

/**
 * What is still to fill before the pool's own coverage. Ranges are whole UTC days, so every bucket of every resolution
 * lies inside one: the day the indexer's coverage starts in stays unfilled rather than half covered. Nothing is planned
 * until the indexer has recorded coverage (history never writes where the indexer will). A plan made again after a run
 * holds only what is left. O(ranges).
 */
export function planHistory(input: PlanInput): HistoryPlan {
  const { ownStart, createdAt, now, replayDays, providerDays, held } = input;
  if (ownStart === undefined) return { replay: [], provider: [] };
  const earliest = createdAt === undefined ? 0 : ceilDay(createdAt);
  const end = floorDay(ownStart);
  const replayFrom = Math.max(end - replayDays * DAY, earliest);
  const providerFrom = Math.max(ceilDay(now - providerDays * DAY), earliest);
  const providerEnd = Math.min(end - replayDays * DAY, replayFrom);
  const filled = [...held.history, ...held.provider].reduce<Range[]>((all, range) => addRange(all, range), []);
  const missing = (from: number, to: number, cut: readonly Range[]): Range[] =>
    from < to ? subtractRanges([{ from, to }], cut) : [];
  // Provider bars in the replay window are no reason to skip it: the replay replaces them.
  return {
    replay: missing(replayFrom, end, held.history),
    provider: missing(providerFrom, providerEnd, filled),
  };
}
