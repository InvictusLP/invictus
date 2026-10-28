import type { Rewards, RewardTier } from '@/internal/schemas/private';

// What the rewards page works out from the stored figures it is given (decision D52): where the user stands on the
// ladder, what the next tier would save at their pace, and whether there is enough to claim. Pure, so each rule has a
// test. Amounts are worked out exactly, in millionths of a dollar, and returned as decimal text.

const SCALE = 1_000_000n;

/** A decimal text as millionths: "0.26" is 260000. Places past the sixth are dropped. */
export const micro = (text: string) => {
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = text.replace('-', '').split('.');
  const value = BigInt(whole || '0') * SCALE + BigInt(fraction.padEnd(6, '0').slice(0, 6) || '0');
  return negative ? -value : value;
};

/** Millionths as decimal text, rounded down to the cent: 214360000 is "214.36". */
const dollars = (value: bigint) => {
  const cents = value / 10_000n;
  const sign = cents < 0n ? '-' : '';
  const size = cents < 0n ? -cents : cents;
  return `${sign}${size / 100n}.${String(size % 100n).padStart(2, '0')}`;
};

type Ladder = readonly Pick<RewardTier, 'level' | 'volumeUsd'>[];

/**
 * How far each tier's stretch of the ladder is filled, in percent: a tier below the user's is full, the user's own
 * is filled by how far their volume has come towards the next, and the ones above are empty. The top tier, once
 * reached, is full. The stored tier decides where the user is, never the volume: tiers only go up (WP-31).
 */
export const ladderFill = (tiers: Ladder, level: number, volumeUsd: string) =>
  tiers.map((tier, index) => {
    if (tier.level < level) return 100;
    if (tier.level > level) return 0;
    const next = tiers[index + 1];
    if (!next) return 100;
    const start = micro(tier.volumeUsd);
    const span = micro(next.volumeUsd) - start;
    const done = micro(volumeUsd) - start;
    if (span <= 0n || done <= 0n) return 0;
    return done >= span ? 100 : Number((done * 1000n) / span) / 10;
  });

/** The volume still needed for the tier after the user's, in USD, or null at the top. Never below zero. */
export const volumeToGo = (tiers: Ladder, level: number, volumeUsd: string) => {
  const next = tiers.find((tier) => tier.level === level + 1);
  if (!next) return null;
  const left = micro(next.volumeUsd) - micro(volumeUsd);
  return dollars(left > 0n ? left : 0n);
};

/**
 * About how many days the volume left takes at the pace of the last 30 days, rounded up; null with no volume in
 * them, so no page promises a date it cannot know.
 */
export const daysToGo = (toGoUsd: string, monthVolumeUsd: string) => {
  const pace = micro(monthVolumeUsd);
  if (pace <= 0n) return null;
  return Number((micro(toGoUsd) * 30n + pace - 1n) / pace);
};

/** The two balances to claim together, and what is missing before the claim minimum is met (decision D7). */
export const claimOf = (claimable: Rewards['claimable'], minimumUsd: string) => {
  const total = micro(claimable.cashbackUsd) + micro(claimable.referralUsd);
  const short = micro(minimumUsd) - total;
  return { totalUsd: dollars(total), ready: total > 0n && short <= 0n, shortUsd: dollars(short > 0n ? short : 0n) };
};

/** The referrer's share now: the beta seat's while it lasts, else the step their volume has reached. */
export const referralShare = (referral: Rewards['referral'], steps: Rewards['referralTiers'], now: number) => {
  const step = steps.find((item) => item.level === referral.tier);
  const earned = step ? micro(step.sharePercent) : 0n;
  if (referral.beta && referral.beta.endsAt > now && micro(referral.beta.sharePercent) > earned)
    return { sharePercent: referral.beta.sharePercent, beta: true };
  return { sharePercent: step?.sharePercent ?? '0', beta: false };
};

/**
 * The swap fee of a category at a tier, in percent with two decimals: the category's rate less the tier's discount,
 * rounded down to a whole basis point (ADR-0186). `15` bps at a 5% discount is 14 bps, `0.14`.
 */
export const tierRate = (bps: number, discountPercent: string) => {
  const kept = (BigInt(bps) * (100n * SCALE - micro(discountPercent))) / (100n * SCALE);
  return `${kept / 100n}.${String(kept % 100n).padStart(2, '0')}`;
};

/** How far the balances have come towards the claim minimum, in percent with one decimal, rounded down; 100 from it. */
export const claimFill = (claimable: Rewards['claimable'], minimumUsd: string) => {
  const total = micro(claimable.cashbackUsd) + micro(claimable.referralUsd);
  const minimum = micro(minimumUsd);
  if (total >= minimum) return 100;
  return total <= 0n ? 0 : Number((total * 1000n) / minimum) / 10;
};

/** `a − b` as exact decimal text with its sign and no zeros it does not need: `"0.24" − "0.26"` is `"-0.02"`. */
export const minus = (a: string, b: string) => {
  const value = micro(a) - micro(b);
  const sign = value < 0n ? '-' : value > 0n ? '+' : '';
  const size = value < 0n ? -value : value;
  const fraction = (size % SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return `${sign}${size / SCALE}${fraction ? `.${fraction}` : ''}`;
};
