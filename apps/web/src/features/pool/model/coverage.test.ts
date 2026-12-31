import { type CandlePage, candlePageSchema } from '@invictus/schemas';
import { describe, expect, it } from 'vitest';
import { historyOf, rangeText } from './coverage';

const START = 1798628400;
const quiet = (index: number) => ({ time: START + index * 900, kind: 'no_trades', coverage: 'complete' });
const missing = (index: number, reason = 'no-data') => ({
  time: START + index * 900,
  kind: 'missing',
  coverage: 'missing',
  reason,
});
const traded = {
  time: START,
  kind: 'traded',
  coverage: 'partial',
  basis: 'swap',
  open: '1584',
  high: '1586',
  low: '1583',
  close: '1585',
  volumeUsd: { status: 'unavailable', reason: 'no USD value stored for this bucket' },
};
const page = (items: unknown[], over: Partial<CandlePage> = {}) =>
  candlePageSchema.parse({
    interval: '15m',
    subject: { base: 'WETH', quote: 'USDG' },
    unit: 'quote',
    usdCoverage: null,
    items,
    older: null,
    asOf: START + 2 * 900 + 153,
    ...over,
  });

describe('historyOf', () => {
  it.each([
    ['an empty page', []],
    ['missing buckets', [missing(0), missing(1)]],
    ['one hole between covered buckets', [quiet(0), missing(1), quiet(2)]],
    ['only the open bucket', [missing(2)]],
    ['covered buckets with one left out between them', [quiet(0), quiet(2)]],
  ])('does not call %s a range without trades', (_, items) => {
    expect(historyOf(page(items))).toEqual({ kind: 'unknown', usd: false });
  });

  it('gives the covered range when every closed bucket is covered and empty', () => {
    expect(historyOf(page([quiet(0), quiet(1)]))).toEqual({ kind: 'quiet', from: START, until: START + 1800 });
  });

  it('ends the range before the open bucket, whose coverage is not known yet', () => {
    expect(historyOf(page([quiet(0), quiet(1), missing(2)]))).toEqual({
      kind: 'quiet',
      from: START,
      until: START + 1800,
    });
  });

  it('never claims a range beyond the answer', () => {
    const answer = page([quiet(0), quiet(1), quiet(2)]);
    expect(historyOf(answer)).toEqual({ kind: 'quiet', from: START, until: answer.asOf });
  });

  it('draws a partial bar among missing buckets', () => {
    expect(historyOf(page([traded, missing(1)]))).toEqual({ kind: 'ready' });
  });

  it('says that only the USD price is missing', () => {
    const items = [missing(0, 'no-usd-price'), missing(1)];
    expect(historyOf(page(items, { unit: 'usd', usdCoverage: 'none' }))).toEqual({ kind: 'unknown', usd: true });
  });
});

describe('rangeText', () => {
  it('names seconds only when a bound is not a whole minute', () => {
    expect(rangeText(START, START + 1800)).toEqual(['2026-12-30 11:00 UTC', '2026-12-30 11:30 UTC']);
    expect(rangeText(START + 10, START + 20)).toEqual(['2026-12-30 11:00:10 UTC', '2026-12-30 11:00:20 UTC']);
  });
});
