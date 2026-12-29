import { writeFileSync } from 'node:fs';
import { binPrice, reservePrice, sqrtPriceToPrice } from '@invictus/protocols';
import { foldSwaps } from '../../../../../packages/data/src/candles/fold.ts';
import { swapCandleRecord } from '../../../../../packages/data/src/candles/record.ts';
import { revisionOf } from '../../../../../packages/data/src/candles/revision.ts';
import { growSpan, nextRange, shrinkSpan } from '../../../src/engine/follow/evm/plan.ts';

const ranges = [-1, 0, 10].flatMap((checkpoint) =>
  [0, 10, 12, 100].map((head) => ({
    checkpoint,
    head,
    range: nextRange({ checkpoint, head, margin: 2, span: 5 }),
  })),
);
const spans = [1, 5, 10].map((span) => [span, shrinkSpan(span), growSpan(span, 2, 10)]);
const prices = [reservePrice(3n, 1n, 6, 18), sqrtPriceToPrice(2n ** 96n, 6, 18), binPrice(8388609, 10, 6, 18)];
const swaps = [2, 0, 1, 3].map((i) => ({
  revision: revisionOf(100, i),
  time: 59 + i,
  price: prices[i % 3],
  amount0: 2n ** 100n + BigInt(i),
  amount1: 3n,
  usd: null,
}));
const rows = ['1m', '5m', '15m', '30m', '1h', '1d'].flatMap((interval) =>
  foldSwaps(swaps, interval).map(({ time, candle }) => swapCandleRecord('7', interval, new Date(time * 1000), candle)),
);
writeFileSync(new URL('live.json', import.meta.url), JSON.stringify({ ranges, spans, rows }) + '\n');
