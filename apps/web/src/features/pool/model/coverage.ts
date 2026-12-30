// What the candles of one read prove about a pool's history: that it has bars, that a covered range had no trades, or
// nothing. An empty page and a missing bucket are not proof of a quiet pool.
import { CANDLE_INTERVAL_SECONDS, type CandlePage } from '@invictus/schemas';

export type ChartHistory =
  | { kind: 'ready' }
  /** Every closed bucket from `from` to `until` is covered and had no trades. */
  | { kind: 'quiet'; from: number; until: number }
  /** The history is not known; `usd` when what is missing is its price in US dollars, `bar` once a live bar is drawn. */
  | { kind: 'unknown'; usd: boolean; bar?: true };

export const historyOf = ({ items, interval, asOf }: CandlePage): ChartHistory => {
  if (items.some((item) => item.kind === 'traded')) return { kind: 'ready' };
  const usd = items.some((item) => item.kind === 'missing' && item.reason === 'no-usd-price');
  const span = CANDLE_INTERVAL_SECONDS[interval];
  // The open bucket is not covered to its end yet, so it is missing in a quiet pool too: the range ends before it.
  const known = items.filter((item) => item.kind !== 'missing' || item.time + span <= asOf);
  const first = known[0];
  const last = known.at(-1);
  if (!first || !last || known.some((item) => item.kind === 'missing')) return { kind: 'unknown', usd };
  return { kind: 'quiet', from: first.time, until: Math.min(last.time + span, asOf) };
};
