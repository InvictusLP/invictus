import type { Candle, Swap } from '@invictus/contracts';
import type { CandleRow, LiveSwap } from '@invictus/contracts/internal';
import { createRatio, formatRatio, parseRatio } from '@invictus/core';
import { oriented } from '../reads/candles.ts';
import { missing } from '../reads/figure.ts';

/** What maps a pool's stored figures onto the wire: which token is the base, their decimals, and a price's places. */
export type Profile = Readonly<{
  poolId: string;
  baseIsToken0: boolean;
  decimals0: number;
  decimals1: number;
  places: number;
}>;

const magnitude = (amount: string): bigint => {
  const value = BigInt(amount);
  return value < 0n ? -value : value;
};

/**
 * A swap as the wire shows it, or undefined when it is not one a price can be read from: a side that moved nothing, or
 * both in the same direction. The price is what the trader paid per base token, fee included, never a made-up one.
 */
export function wireSwap(swap: LiveSwap, profile: Profile): Swap | undefined {
  const [base, quote] = profile.baseIsToken0 ? [swap.amount0, swap.amount1] : [swap.amount1, swap.amount0];
  const [baseDecimals, quoteDecimals] = profile.baseIsToken0
    ? [profile.decimals0, profile.decimals1]
    : [profile.decimals1, profile.decimals0];
  const [baseUnits, quoteUnits] = [BigInt(base), BigInt(quote)];
  if (baseUnits === 0n || quoteUnits === 0n || baseUnits < 0n === quoteUnits < 0n) return undefined;
  const price = createRatio(
    magnitude(quote) * 10n ** BigInt(baseDecimals),
    magnitude(base) * 10n ** BigInt(quoteDecimals),
  );
  return {
    id: swap.id,
    time: swap.time,
    // The base token left the pool: the trader bought it.
    side: baseUnits < 0n ? 'buy' : 'sell',
    price: formatRatio(price, profile.places, 'toward-zero'),
    base: magnitude(base).toString(),
    quote: magnitude(quote).toString(),
    valueUsd: missing('no USD price is held for the swap'),
    trader: swap.sender,
    txHash: swap.txHash,
  };
}

/** A candle of the live topic as the wire shows it, in the quote token: its USD values are not carried. */
export function wireCandle(row: CandleRow, profile: Profile): Candle {
  const { quote } = row;
  const prices = oriented(
    {
      open: parseRatio(quote.open),
      high: parseRatio(quote.high),
      low: parseRatio(quote.low),
      close: parseRatio(quote.close),
    },
    profile.baseIsToken0,
  );
  if (!prices) return { time: row.time, kind: 'missing', coverage: 'missing', reason: 'no-data' };
  const text = (value: Parameters<typeof formatRatio>[0]) => formatRatio(value, profile.places, 'toward-zero');
  return {
    time: row.time,
    kind: 'traded',
    coverage: 'complete',
    basis: row.basis,
    open: text(prices.open),
    high: text(prices.high),
    low: text(prices.low),
    close: text(prices.close),
    volumeUsd: missing('no USD value is carried on the live candle'),
  };
}
