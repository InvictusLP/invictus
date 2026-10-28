// The refresh strategy of the web app, in one place (owner, 2026-10-15): every query that is read again on its own
// takes one of these lanes instead of a timer of its own, so the same data is never polled twice at two paces. A lane
// is a priority, not a promise of latency: the backend owns the global priority, the ranking and the budget, and once
// the live channel carries a kind of data, its lane stops polling and only resyncs. The targets of publication after
// an event (P1 100 to 500 ms, P2 250 ms to 1 s, P3 1 to 3 s, P4 5 to 15 s) are the backend's, not these intervals.
import { replaceEqualDeep } from '@tanstack/react-query';
import { pollEvery } from './client';

export const LANES = {
  /**
   * P0: an operation in flight, and the workstation in the foreground. Read every second and on even while the tab is
   * hidden, since a pending transaction must still be told when it lands.
   */
  critical: { everyMs: 1000, background: true },
  /**
   * P2: the rows a user sees on Discover, Positions and Portfolio. Every few seconds while the tab is visible, and at
   * once when it is shown again, so a ranking that changed while it was hidden is not shown as it was.
   */
  visible: { everyMs: 15_000, background: false },
  /** P3: what a user is about to act on (a quote) or glances at (the footer of the network). */
  candidate: { everyMs: 15_000, background: false },
  /** P4: figures that move slowly (the windows of a pool's stats): read once a minute, never in the background. */
  dormant: { everyMs: 60_000, background: false },
} as const;
export type Lane = keyof typeof LANES;

/**
 * The query options of a lane. `on` false (live updates turned off) stops the reading but not the refresh on return;
 * a failing query with an answer on screen slows down, one with none stops (`pollEvery`).
 */
export const laneOptions = (lane: Lane, on = true) => ({
  refetchInterval: (query: { state: { status: string; data: unknown } }) =>
    pollEvery(on ? LANES[lane].everyMs : false, query.state),
  refetchIntervalInBackground: LANES[lane].background,
  refetchOnWindowFocus: on ? ('always' as const) : false,
  refetchOnReconnect: on ? ('always' as const) : false,
});

/**
 * Keeps the newer of two answers by the time they were read (`asOf`): an answer that arrives late, after a newer one,
 * never overwrites it (`structuralSharing` of a query). Equal or newer answers replace the old one.
 */
export const newestFirst = (before: unknown, next: unknown) => {
  const asOf = (value: unknown) =>
    value && typeof value === 'object' && 'asOf' in value && typeof value.asOf === 'number' ? value.asOf : null;
  const old = asOf(before);
  const fresh = asOf(next);
  if (old !== null && fresh !== null && fresh < old) return before;
  // What did not change keeps its object, so a row whose figures stayed the same is not drawn again.
  return replaceEqualDeep(before, next);
};
