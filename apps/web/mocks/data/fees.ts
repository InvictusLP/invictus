// The fees and the default slippage of a quote, as the mock user stands (owner, 2026-10-22): the swap fee by the
// token's category at the user's volume tier (ADR-0186), the flat platform fee with the referred user's discount
// (ADR-0188), and the slippage of the category (ADR-0189). Every rate is a stored setting on the backend; these are
// the starting values of the ADRs.
import type { TokenCategory } from '@/internal/schemas/public';
import type { PoolDefinition } from './pools.ts';

const DAY = 86_400;

/** The mock user's volume tier, as `GET /v1/me/rewards` gives it in the healthy scenario. */
const MOCK_TIER = 3;
/** ADR-0186: the swap fee of each category, in basis points. */
export const SWAP_FEE_BPS: Record<TokenCategory, number> = {
  pegged: 0,
  high: 10,
  mid: 15,
  low: 25,
  micro: 30,
  fresh: 50,
};
/** ADR-0186: what the volume tiers 1 to 6 leave of the rate, in percent, rounded down to a whole basis point. */
export const TIER_SHARE = [100, 100, 95, 90, 85, 80];
/** ADR-0189: the default slippage of each category, in percent. */
const SLIPPAGE: Record<TokenCategory, number> = { pegged: 0.1, high: 0.5, mid: 0.5, low: 1, micro: 1, fresh: 3 };
/** ADR-0188: the platform fee, its least amount, and the referred user's discount and how long it lasts. */
export const PLATFORM_PERCENT = 0.1;
export const PLATFORM_MIN_USD = 0.1;
export const DISCOUNT_PERCENT = 10;
export const DISCOUNT_DAYS = 90;
/** The mock user attached a referrer's code this many days ago, so the discount is on. */
export const ATTACHED_DAYS_AGO = 30;

/**
 * The category of a pool's token: `pegged` when nothing but native, wrapped and stable coins change hands, `fresh`
 * while the pool is under 7 days old, otherwise by the base token's market cap.
 */
export const categoryOf = (pool: PoolDefinition, now: number, pegged: boolean): TokenCategory => {
  if (pegged) return 'pegged';
  if (now - pool.createdAt < 7 * DAY) return 'fresh';
  const cap = pool.basePrice * Number(pool.circulatingSupply);
  return cap >= 500e6 ? 'high' : cap >= 20e6 ? 'mid' : cap >= 1e6 ? 'low' : 'micro';
};

/** The swap fee of a category at the mock user's tier, in percent. */
export const swapFeePercentOf = (category: TokenCategory) =>
  Math.floor((SWAP_FEE_BPS[category] * (TIER_SHARE[MOCK_TIER - 1] ?? 100)) / 100) / 100;

/** The slippage a quote is made at: the user's own, or the category's default when they left it on `auto`. */
export const slippageOf = (asked: string, category: TokenCategory) =>
  asked === 'auto' ? { percent: SLIPPAGE[category], auto: true } : { percent: Number(asked), auto: false };

/** The platform fee on opening a position of `valueUsd`, and the referred user's discount on it. */
export const platformFeeOf = (valueUsd: number, now: number) => {
  const fee = Math.max((valueUsd * PLATFORM_PERCENT) / 100, PLATFORM_MIN_USD);
  // Whole days, so the end of the discount does not move with every second of the mock clock.
  const endsAt = (Math.floor(now / DAY) - ATTACHED_DAYS_AGO + DISCOUNT_DAYS) * DAY;
  const discount = endsAt > now ? (fee * DISCOUNT_PERCENT) / 100 : 0;
  return { percent: PLATFORM_PERCENT, fee, discount, charged: fee - discount, endsAt: discount > 0 ? endsAt : null };
};
