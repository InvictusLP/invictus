// What the candles of one read prove about a pool's history: that it has bars, that a covered range had no trades, or
// nothing. An empty page and a missing bucket are not proof of a quiet pool.
import { CANDLE_INTERVAL_SECONDS, type CandlePage } from '@invictus/schemas';
import { formatMoment } from '@/lib/format';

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
  // A bucket the page leaves out is as unknown as one it calls missing.
  const whole = known.every(
    (item, index) => item.kind !== 'missing' && item.time === (first?.time ?? 0) + index * span,
  );
  if (!first || !last || !whole) return { kind: 'unknown', usd };
  return { kind: 'quiet', from: first.time, until: Math.min(last.time + span, asOf) };
};

/** The bounds of a covered range as text, to the second when either is not a whole minute: `2026-12-30 11:00 UTC`. */
export const rangeText = (from: number, until: number): [string, string] => {
  const second = (at: number) => `${new Date(at * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
  const text = from % 60 || until % 60 ? second : formatMoment;
  return [text(from), text(until)];
};
