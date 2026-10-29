// `GET /v1/me/rewards` and its lists, and `POST /v1/me/rewards/claims`. Every rate, share, multiplier and threshold
// is a stored setting sent in the answer (D52, D58); a tier, a total and a rank are stored values read by key.
import { z } from 'zod';
import { caip2, count, decimal, nextCursor, publicId, unixSeconds } from '../common.ts';
import { TOKEN_CATEGORIES } from '../public/pool-detail.ts';
import { referralCode } from './handles.ts';

/** `queued` waits for the payout wallet to be refilled (GAP-098); `unknown` while payment cannot be proven. */
export const CLAIM_STATES = ['queued', 'pending', 'paid', 'unknown'] as const;

const level = /* @__PURE__ */ z.number().int().min(1).max(12);
/** A whole number of points, as text: points are counted exactly. */
const points = /* @__PURE__ */ z.string().regex(/^\d{1,20}$/);
/** The pseudonymous id of a user in the leaderboard: never a wallet address or a handle (D58). */
const rankedId = /* @__PURE__ */ z.string().regex(/^[0-9a-f]{8}$/);

export const rewardsSchema = /* @__PURE__ */ z
  .object({
    tiers: z
      .array(
        z.object({
          level,
          name: z.string().min(1).max(24),
          volumeUsd: decimal,
          swapFeeDiscountPercent: decimal,
          cashbackPercent: decimal,
          pointsMultiplier: decimal,
        }),
      )
      .min(1)
      .max(12),
    swapFees: z
      .array(z.object({ category: z.enum(TOKEN_CATEGORIES), bps: z.number().int().min(0).max(1000) }))
      .min(1)
      .max(8),
    platformFee: z.object({ percent: decimal, minimumUsd: decimal }),
    referralTiers: z
      .array(z.object({ level, sharePercent: decimal, volumeUsd: decimal.nullable() }))
      .min(1)
      .max(12),
    indirectSharePercent: decimal,
    referredDiscount: z.object({ percent: decimal, days: count, endsAt: unixSeconds.nullable() }),
    rewardsCapPercent: decimal,
    claimMinimumUsd: decimal,
    pointRules: z.object({
      pointsPerCent: decimal,
      referralSharePercent: z.object({ direct: decimal, indirect: decimal }),
    }),
    profile: z.object({ publicId: rankedId, wallet: z.string().min(1).max(64), listed: z.boolean() }),
    points: z.object({ total: points, trading: points, referral: points, quests: points }),
    earnedUsd: decimal,
    me: z.object({
      tier: level,
      volumeUsd: decimal,
      monthVolumeUsd: decimal,
      monthFeesUsd: decimal,
      monthPositionEnds: count,
      savedUsd: decimal,
    }),
    referral: z.object({
      code: referralCode,
      link: z.url({ protocol: /^https$/ }),
      changeableAt: unixSeconds.nullable(),
      tier: level,
      volumeUsd: decimal,
      earnedUsd: decimal,
      beta: z.object({ sharePercent: decimal, endsAt: unixSeconds }).nullable(),
      userCount: count,
    }),
    claimable: z.object({ cashbackUsd: decimal, referralUsd: decimal }),
    quests: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          title: z.string().min(1).max(64),
          unit: z.enum(['usd', 'count']),
          goal: decimal,
          progress: decimal,
          bonusPoints: points,
          completedAt: unixSeconds.nullable(),
        }),
      )
      .max(12),
    asOf: unixSeconds,
  })
  .meta({
    description:
      "The account's rewards: points, tiers, referral earnings, quests and what is claimable, with every rate as stored.",
  });

/** A page of referred users, newest first, masked: the page never shows who they are. */
export const referredPageSchema = /* @__PURE__ */ z
  .object({
    rows: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          /** Null while the user has no username (GAP-125). */
          handle: z.string().min(1).max(24).nullable().meta({ description: 'Null while the user has no username.' }),
          joinedAt: unixSeconds,
          kind: z.enum(['direct', 'indirect']),
          points,
          earnedUsd: decimal,
        }),
      )
      .max(50),
    nextCursor,
  })
  .meta({ description: 'A page of the users the account referred, newest first, masked.' });

/** A claim: a payout record the worker pays from the capped payout wallet (ADR-0187). */
export const claimSchema = /* @__PURE__ */ z
  .object({
    id: publicId,
    at: unixSeconds,
    amountUsd: decimal,
    chain: caip2,
    wallet: z.string().min(1).max(64),
    state: z.enum(CLAIM_STATES),
    txHash: z.string().min(1).max(128).nullable(),
  })
  .meta({ description: 'A reward claim: a payout record, paid from the capped payout wallet.' });

/** `POST /v1/me/rewards/claims`: claim the whole claimable amount, paid on `chain`. */
export const claimRequestSchema = /* @__PURE__ */ z
  .object({ chain: caip2.meta({ description: 'The chain the claim is paid on.' }) })
  .meta({ description: 'A claim of the whole claimable amount, paid on the asked chain.' });

export const claimPageSchema = /* @__PURE__ */ z
  .object({ rows: z.array(claimSchema).max(50), nextCursor })
  .meta({ description: "A page of the account's claims, newest first." });

export const leaderboardPageSchema = /* @__PURE__ */ z
  .object({
    rows: z
      .array(
        z.object({
          rank: z.number().int().positive(),
          id: rankedId,
          tier: level,
          total: points,
          trading: points,
          referral: points,
        }),
      )
      .max(100),
    size: z.number().int().min(1).max(100),
    nextCursor,
    asOf: unixSeconds,
    me: z.object({ id: rankedId, rank: z.number().int().positive().nullable(), total: points, listed: z.boolean() }),
  })
  .meta({ description: "A page of the stored ranking by pseudonymous id, with the account's own place." });

export type Rewards = z.infer<typeof rewardsSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type ClaimPage = z.infer<typeof claimPageSchema>;
export type RewardTier = Rewards['tiers'][number];
export type RewardQuest = Rewards['quests'][number];
export type ReferredPage = z.infer<typeof referredPageSchema>;
export type LeaderboardPage = z.infer<typeof leaderboardPageSchema>;
