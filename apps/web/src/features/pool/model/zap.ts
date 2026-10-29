// What the trade panel of the workstation sends for a deposit quote, and the rules it checks before it asks: the two
// amounts, what pays for them, the range by the kind of pool, and the bins one position may hold.
import { BIN_WARNING, type DepositFund, type Depth, ZAP_LIMIT_USD, type ZapStrategy } from '@/internal/schemas/public';
import type { Preferences } from '@/lib/preference-values';
import { typedUnits } from '@/lib/units';

export type Grid = Depth['grid'];

/** The chain's native coin, by its CAIP-2 id, for the choice of what a zap starts from. */
export const NATIVE_SYMBOL: Record<string, string> = {
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': 'SOL',
  'eip155:1': 'ETH',
  'eip155:8453': 'ETH',
  'eip155:4663': 'ETH',
  'eip155:56': 'BNB',
  'eip155:999': 'HYPE',
  'eip155:5042': 'USDC',
};

export const STRATEGY_LABEL: Record<ZapStrategy, string> = {
  spot: 'Spot',
  curve: 'Curve',
  'bid-ask': 'Bid-ask',
  custom: 'Custom',
};
export const STRATEGY_HINT: Record<ZapStrategy, string> = {
  spot: 'Even across every bin',
  curve: 'Most at the price, for a quiet pair',
  'bid-ask': 'Most at the ends, to catch a swing',
  custom: 'Your own shape, bin by bin',
};

/** The speed a zap is sent at, from the user's setting. */
export const speedOf = (priority: Preferences['priority']) =>
  priority === 'standard' ? 'standard' : priority === 'priority' ? 'fast' : 'turbo';

/** The stable coin a zap may pay with ("Pay with"), by CAIP-2 id: USDC, or USDG on Robinhood Chain. */
export const STABLE_SYMBOL: Record<string, string> = {
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': 'USDC',
  'eip155:1': 'USDC',
  'eip155:8453': 'USDC',
  'eip155:4663': 'USDG',
  'eip155:56': 'USDC',
  'eip155:999': 'USDC',
  'eip155:5042': 'USDC',
};

/** What is wrong with the amounts, in words, or null when they can be quoted: a decimal, worth $1 to $1,000,000. */
export const amountsProblem = (amounts: { base: string; quote: string }, worthUsd: number | null): string | null => {
  const typed = [amounts.base, amounts.quote].filter((text) => text.trim() !== '');
  if (typed.length === 0 || typed.every((text) => !(Number(text) > 0))) return 'Type an amount of either token';
  if (typed.some((text) => !/^\d+(\.\d+)?$/.test(text.trim()))) return 'An amount is digits with one point';
  if (worthUsd !== null && worthUsd < ZAP_LIMIT_USD.min) return `At least $${ZAP_LIMIT_USD.min} in all`;
  if (worthUsd !== null && worthUsd > ZAP_LIMIT_USD.max) return 'At most $1,000,000 in one deposit';
  return null;
};

/**
 * What is wrong with a range on this pool, in words, or null. A bin pool cannot hold every price, and a deposit spans
 * at most `BIN_WARNING.most` bins; a range of many bins short of that is warned of on the quote, not refused.
 */
export const rangeProblem = (grid: Grid, bins: number | null, full: boolean): string | null => {
  if (grid !== 'bins') return null;
  if (full) return 'A bin pool cannot hold every price: a deposit here takes a range';
  if (bins === null || bins < 1) return 'A range holds at least one bin';
  return bins > BIN_WARNING.most
    ? `A deposit here spans at most ${BIN_WARNING.most} bins; this range is ${bins}.`
    : null;
};

type QuoteRequest = {
  amounts: { base: string; quote: string };
  /** The decimals of the pool's two tokens, which the typed amounts are sent at as base units. */
  decimals: { base: number; quote: number };
  fund: DepositFund;
  balance: boolean;
  grid: Grid;
  /** The range's two prices as decimals; ignored for a full range. */
  low: string;
  high: string;
  full: boolean;
  strategy: ZapStrategy;
  /** The weight of each bin of the range, lowest first: the shape the picker drew. */
  weights: readonly number[] | null;
  slippage: string;
  speed: 'standard' | 'fast' | 'turbo';
};

/**
 * The query of a quote. A pool with no grid, or a full range, is `range=full`; otherwise the two prices are sent, and a
 * bin pool also sends its strategy and the weight of each bin. Null when a custom range has no prices to stand on, or
 * an amount is not one.
 */
export const quoteQuery = (request: QuoteRequest): Record<string, string> | null => {
  const amountBase = typedUnits(request.amounts.base, request.decimals.base);
  const amountQuote = typedUnits(request.amounts.quote, request.decimals.quote);
  if (amountBase === null || amountQuote === null) return null;
  const common = {
    amountBase,
    amountQuote,
    fund: request.fund,
    balance: request.balance ? 'on' : 'off',
    slippage: request.slippage,
    speed: request.speed,
  };
  if (request.full || request.grid === 'none') return { ...common, range: 'full' };
  if (!request.low || !request.high) return null;
  return {
    ...common,
    range: 'custom',
    low: request.low,
    high: request.high,
    ...(request.grid === 'bins' ? { strategy: request.strategy } : {}),
    ...(request.grid === 'bins' && request.weights ? { weights: request.weights.join(',') } : {}),
  };
};
