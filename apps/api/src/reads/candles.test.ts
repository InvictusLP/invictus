import { createRatio, formatRatio, parseRatio, type Ratio } from '@invictus/core';
import { type CandleSwap, foldSwaps } from '@invictus/data';
import { describe, expect, it } from 'vitest';
import { candlePage, type PageInput, type StoredCandle, storedBuckets, swapBuckets } from './candles.ts';

const H = 3600;
const DAY0 = 1_700_006_400; // 00:00 UTC, a multiple of 4 h
const ratio = (text: string) => parseRatio(text);
const text = (value: Ratio) => formatRatio(value, 18, 'toward-zero');

const swap = (revision: number, time: number, price: string, withUsd = true): CandleSwap => ({
  revision: BigInt(revision),
  time,
  price: ratio(price),
  amount0: 1000n + BigInt(revision),
  amount1: 2000n,
  usd: withUsd ? { token0: ratio('2'), token1: createRatio(1n, 1n) } : null,
});

function rows(swaps: readonly CandleSwap[], interval: '1h' | '4h'): StoredCandle[] {
  return foldSwaps(swaps, interval).map(({ time, candle: c }) => ({
    bucket: time,
    basis: 'swap',
    coverage: 'complete',
    open: text(c.quote.open),
    high: text(c.quote.high),
    low: text(c.quote.low),
    close: text(c.quote.close),
    volume0: String(c.volume0),
    volume1: String(c.volume1),
    volume_usd: '10',
    token0_open_usd: c.usd && text(c.usd.token0.open),
    token0_high_usd: c.usd && text(c.usd.token0.high),
    token0_low_usd: c.usd && text(c.usd.token0.low),
    token0_close_usd: c.usd && text(c.usd.token0.close),
    token1_open_usd: c.usd && text(c.usd.token1.open),
    token1_high_usd: c.usd && text(c.usd.token1.high),
    token1_low_usd: c.usd && text(c.usd.token1.low),
    token1_close_usd: c.usd && text(c.usd.token1.close),
    usd_coverage: c.usdCoverage,
    trades: c.trades,
  }));
}

const pageOf = ({ rows, ...input }: Omit<PageInput, 'buckets'> & { rows: readonly StoredCandle[] }) =>
  candlePage({ ...input, buckets: storedBuckets(input.interval, rows, input.ranges) });

const base = {
  baseIsToken0: true,
  subject: { base: 'WETH', quote: 'USDC' },
  now: DAY0 + 12 * H,
  places: 18,
  unit: 'quote',
} as const;
const swaps = [
  swap(1, DAY0 + 10, '1.5'),
  swap(2, DAY0 + H + 5, '3'),
  swap(3, DAY0 + 3 * H + 7, '1.25'),
  swap(4, DAY0 + 4 * H + 1, '2'),
  swap(5, DAY0 + 6 * H, '2.5'),
];

describe('candlePage', () => {
  it.each(['1h', '4h'] as const)('preserves unavailable provider figures in %s candles', (interval) => {
    const provider: StoredCandle = {
      ...(rows(swaps.slice(0, 1), '1h')[0] as StoredCandle),
      basis: 'provider',
      volume0: null,
      volume1: null,
      trades: null,
      volume_usd: null,
    };
    const ranges = [{ from: DAY0, to: DAY0 + 4 * H }];
    const buckets = storedBuckets(interval, [provider, ...rows(swaps.slice(1, 2), '1h')], ranges);
    expect(buckets.get(DAY0)?.candle).toMatchObject({ volume0: null, volume1: null, trades: null });
    const page = candlePage({ ...base, interval, from: DAY0, to: DAY0 + 4 * H, buckets, ranges, earliest: DAY0 });
    expect(page.items[0]).toMatchObject({
      kind: 'traded',
      basis: 'provider',
      open: '1.500000000000000000',
      volumeUsd: { status: 'unavailable' },
    });
    if (interval === '4h') expect(page.items[0]).toMatchObject({ close: '3.000000000000000000' });
  });

  it('folds 1h rows into a 4h page equal to a direct fold of the swaps', () => {
    const page = pageOf({
      ...base,
      interval: '4h',
      from: DAY0,
      to: DAY0 + 8 * H,
      rows: rows(swaps, '1h'),
      ranges: [{ from: DAY0, to: DAY0 + 12 * H }],
      earliest: DAY0,
    });
    const direct = rows(swaps, '4h');
    expect(page.items).toHaveLength(2);
    page.items.forEach((item, i) => {
      const want = direct[i] as StoredCandle;
      expect(item).toMatchObject({
        time: want.bucket,
        kind: 'traded',
        coverage: 'complete',
        open: want.open,
        high: want.high,
        low: want.low,
        close: want.close,
      });
    });
    expect(page.older).toBeNull();
  });

  it('marks a 4h bucket partial when a missing hour is outside covered time', () => {
    const page = pageOf({
      ...base,
      interval: '4h',
      from: DAY0,
      to: DAY0 + 4 * H,
      rows: rows(swaps.slice(0, 1), '1h'),
      ranges: [{ from: DAY0, to: DAY0 + H }],
      earliest: DAY0,
    });
    expect(page.items[0]).toMatchObject({ kind: 'traded', coverage: 'partial' });
  });

  it('tells no_trades inside covered time from missing outside it', () => {
    const page = pageOf({
      ...base,
      interval: '1h',
      from: DAY0,
      to: DAY0 + 3 * H,
      rows: [],
      ranges: [{ from: DAY0, to: DAY0 + H }],
      earliest: DAY0,
    });
    expect(page.items.map((item) => item.kind)).toEqual(['no_trades', 'missing', 'missing']);
  });

  it('has no traded item in USD without USD coverage', () => {
    const page = pageOf({
      ...base,
      unit: 'usd',
      interval: '1h',
      from: DAY0,
      to: DAY0 + 2 * H,
      rows: rows([swap(1, DAY0 + 1, '1.5', false)], '1h'),
      ranges: [{ from: DAY0, to: DAY0 + 2 * H }],
      earliest: DAY0,
    });
    expect(page.usdCoverage).toBe('none');
    expect(page.items[0]).toMatchObject({ kind: 'missing', reason: 'no-usd-price' });
    expect(page.items.some((item) => item.kind === 'traded')).toBe(false);
    expect(page.subject.quote).toBe('USD');
  });

  it('takes the USD prices of the base token and inverts quote prices when the base is token1', () => {
    const input = {
      ...base,
      interval: '1h' as const,
      places: 2,
      from: DAY0,
      to: DAY0 + H,
      rows: rows([swap(1, DAY0 + 1, '4'), swap(2, DAY0 + 2, '2')], '1h'),
      ranges: [{ from: DAY0, to: DAY0 + H }],
      earliest: DAY0,
    };
    expect(pageOf({ ...input, baseIsToken0: false }).items[0]).toMatchObject({
      open: '0.25',
      high: '0.50',
      low: '0.25',
      close: '0.50',
    });
    expect(pageOf({ ...input, unit: 'usd' }).items[0]).toMatchObject({ open: '2.00', close: '2.00' });
    expect(pageOf({ ...input, unit: 'usd', baseIsToken0: false }).items[0]).toMatchObject({ open: '1.00' });
  });

  it('leaves out buckets before the pool history and says whether older ones exist', () => {
    const page = pageOf({
      ...base,
      interval: '1h',
      from: DAY0 - 2 * H,
      to: DAY0 + H,
      rows: [],
      ranges: [{ from: DAY0 - H, to: DAY0 + H }],
      earliest: DAY0 - H,
    });
    expect(page.items.map((item) => item.time)).toEqual([DAY0 - H, DAY0]);
    expect(page.older).toBeNull();
    expect(
      pageOf({ ...base, interval: '1h', from: DAY0, to: DAY0 + H, rows: [], ranges: [], earliest: DAY0 - H }).older,
    ).toBe(DAY0);
  });

  it('builds a 5s page from swaps equal to its 1s candles folded', () => {
    const second = [swap(1, DAY0 + 1, '2'), swap(2, DAY0 + 3, '3'), swap(3, DAY0 + 7, '1')];
    const page = candlePage({
      ...base,
      interval: '5s',
      from: DAY0,
      to: DAY0 + 15,
      buckets: swapBuckets(second, '5s', [{ from: DAY0, to: DAY0 + 15 }]),
      ranges: [{ from: DAY0, to: DAY0 + 15 }],
      earliest: DAY0,
      places: 2,
    });
    expect(page.items).toEqual([
      expect.objectContaining({ time: DAY0, kind: 'traded', open: '2.00', high: '3.00', low: '2.00', close: '3.00' }),
      expect.objectContaining({ time: DAY0 + 5, kind: 'traded', open: '1.00', close: '1.00' }),
      { time: DAY0 + 10, kind: 'no_trades', coverage: 'complete' },
    ]);
  });

  it('is not no_trades when a gap between coverage ranges lies inside the bucket', () => {
    const page = pageOf({
      ...base,
      interval: '1h',
      from: DAY0,
      to: DAY0 + H,
      rows: [],
      ranges: [
        { from: DAY0, to: DAY0 + 600 },
        { from: DAY0 + 1200, to: DAY0 + H },
      ],
      earliest: DAY0,
    });
    expect(page.items[0]).toMatchObject({ kind: 'missing' });
  });

  it('is partial when coverage ends inside an absent base hour of a 4h bucket', () => {
    const page = pageOf({
      ...base,
      interval: '4h',
      from: DAY0,
      to: DAY0 + 4 * H,
      rows: rows(swaps.slice(0, 1), '1h'),
      ranges: [{ from: DAY0, to: DAY0 + 2 * H - 600 }],
      earliest: DAY0,
    });
    expect(page.items[0]).toMatchObject({ kind: 'traded', coverage: 'partial' });
  });

  it('is partial while the bucket is still open', () => {
    const page = pageOf({
      ...base,
      interval: '1h',
      from: DAY0,
      to: DAY0 + H,
      now: DAY0 + 600,
      rows: rows([swap(1, DAY0 + 1, '2')], '1h'),
      ranges: [{ from: DAY0, to: DAY0 + H }],
      earliest: DAY0,
    });
    expect(page.items[0]).toMatchObject({ kind: 'traded', coverage: 'partial' });
  });

  it('is partial for seconds the coverage has not reached the end of', () => {
    const page = candlePage({
      ...base,
      interval: '5s',
      from: DAY0,
      to: DAY0 + 10,
      buckets: swapBuckets([swap(1, DAY0 + 1, '2'), swap(2, DAY0 + 6, '2')], '5s', [{ from: DAY0, to: DAY0 + 8 }]),
      ranges: [{ from: DAY0, to: DAY0 + 8 }],
      earliest: DAY0,
    });
    expect(page.items.map((item) => item.kind === 'traded' && item.coverage)).toEqual(['complete', 'partial']);
  });
});
