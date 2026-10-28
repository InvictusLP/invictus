// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT. The rewards pages of `GET /v1/me/rewards` and its lists, as the web prototype needs them (WP-98, WP-100). The
// brief that owns the real shapes (WP-31) replaces this file; nothing outside the web app and its mock API may rely on
// it until then.
//
// Every rate, share, multiplier, bonus and threshold is a stored setting (decisions D52 and D58) and comes in the
// answer, so the page never holds one of its own. A tier, a total, a balance and a rank are stored values on the user,
// read by key, never summed over the ledger for the request (WP-31).
import { z } from 'zod';
import { decimal, TOKEN_CATEGORIES, unixSeconds } from '../public/index.ts';

export const CLAIM_STATES = ['pending', 'paid', 'unknown'] as const;
/** A referral is direct when the referred user used the referrer's own code, indirect one step further down. */
const REFERRAL_KINDS = ['direct', 'indirect'] as const;
/** What a quest counts: dollars (of fees or volume) or a number of things (trades, referrals). */
const QUEST_UNITS = ['usd', 'count'] as const;

const level = /* @__PURE__ */ z.number().int().min(1).max(12);
const count = /* @__PURE__ */ z.number().int().nonnegative();
/** A whole number of points, as text: points are counted exactly and may pass what a float holds exactly. */
const points = /* @__PURE__ */ z.string().regex(/^\d{1,20}$/);
/** Where the next page of a list starts. The API makes it; a client sends it back unchanged. */
const cursor = /* @__PURE__ */ z.string().min(1).max(64);
/**
 * The pseudonymous id of a user in the leaderboard: a short hash of the user's key, never a wallet address or a
 * handle, so a ranking names no one (D58).
 */
const publicId = /* @__PURE__ */ z.string().regex(/^[0-9a-f]{8}$/);

/**
 * A referral code, which is also the user's handle on the rewards pages: 3 to 24 letters and digits (WP-31). The
 * characters allowed are a proposal (`DESIGN`): nothing that reads differently in a link or needs escaping in one.
 */
export const referralCode = /* @__PURE__ */ z
  .string()
  .regex(/^[A-Za-z0-9]{3,24}$/, 'From 3 to 24 letters and digits, with no space or sign');

/** `POST /v1/me/rewards/code` (DRAFT): the code the user claims, unique and first come, first served (`handles.ts`). */
export const referralCodeRequestSchema = /* @__PURE__ */ z.object({ code: referralCode });

/**
 * A volume tier: reached by the user's own lifetime volume, it takes a part off the swap fee of every token category
 * and returns a share of the user's own platform fees as cashback (ADR-0186, ADR-0188). The platform fee is the same
 * at every tier.
 */
const tier = /* @__PURE__ */ z.object({
  level,
  name: z.string().min(1).max(24),
  /** The lifetime volume that reaches it, in USD. */
  volumeUsd: decimal,
  /** What the tier takes off a category's swap fee, in percent: 0, 0, 5, 10, 15, 20. */
  swapFeeDiscountPercent: decimal,
  /** The share of the user's own platform fees paid back: 0, 2, 4, 6, 8, 10 (ADR-0188). */
  cashbackPercent: decimal,
  /** What the points of a fee are multiplied by in this tier (D58): "1", "1.5". */
  pointsMultiplier: decimal,
});

/** The swap fee of a token category before the tier's discount, in basis points (ADR-0186). */
const swapFee = /* @__PURE__ */ z.object({
  category: z.enum(TOKEN_CATEGORIES),
  bps: z.number().int().min(0).max(1000),
});

/** A step of the referrer's share of the fees their referred users paid. Null volume: by agreement only. */
const referralTier = /* @__PURE__ */ z.object({ level, sharePercent: decimal, volumeUsd: decimal.nullable() });

/** A quest: a goal, how far the user has come towards it, and the points it gives once, when it is met (D58). */
const quest = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(64),
  unit: z.enum(QUEST_UNITS),
  goal: decimal,
  progress: decimal,
  bonusPoints: points,
  /** When the goal was met and the bonus credited; null while it is open. */
  completedAt: unixSeconds.nullable(),
});

/** `GET /v1/me/rewards`: the summary of one account, everything the Rewards and Benefits views open with. */
export const rewardsSchema = /* @__PURE__ */ z.object({
  tiers: z.array(tier).min(1).max(12),
  /** The swap fee of each token category, all-in; a tier takes its discount off it, rounded down to a whole bp. */
  swapFees: z.array(swapFee).min(1).max(8),
  /** The platform fee, of a position's value on open and on close, at every tier, with its least amount (ADR-0188). */
  platformFee: z.object({ percent: decimal, minimumUsd: decimal }),
  /** The referrer's share of their referred users' platform fees, by level (ADR-0188); the last is by agreement. */
  referralTiers: z.array(referralTier).min(1).max(12),
  /** The share of a platform fee earned one step further down: a referred user's own referral. */
  indirectSharePercent: decimal,
  /**
   * What a user who attached a referrer's code takes off the platform fee, and for how many days from attaching it.
   * `endsAt` is the end of the user's own discount; null when they attached no code or it has ended.
   */
  referredDiscount: z.object({ percent: decimal, days: count, endsAt: unixSeconds.nullable() }),
  /** The most the discount, the referral shares and cashback together take of one platform fee, in percent. */
  rewardsCapPercent: decimal,
  /** The least a claim may be, in USD (decision D7). */
  claimMinimumUsd: decimal,
  /** How points are earned (D58): per cent of fee paid, before the tier's multiplier; and a referrer's share. */
  pointRules: z.object({
    pointsPerCent: decimal,
    referralSharePercent: z.object({ direct: decimal, indirect: decimal }),
  }),
  profile: z.object({
    publicId,
    /** The wallet a claim pays to, and the address the avatar is made from. */
    wallet: z.string().min(1).max(64),
    /** Whether the user is shown on the leaderboard: on by default, the user may leave it. */
    listed: z.boolean(),
  }),
  /** Stored totals; `total` is the three parts together. */
  points: z.object({ total: points, trading: points, referral: points, quests: points }),
  /** All cashback and referral credit ever earned, claimed or not, in USD. */
  earnedUsd: decimal,
  me: z.object({
    tier: level,
    volumeUsd: decimal,
    /** The last 30 days, for the pace to the next tier: all volume, the fees paid, and the positions opened and closed. */
    monthVolumeUsd: decimal,
    monthFeesUsd: decimal,
    monthPositionEnds: count,
    /** What the tier kept out of the fees so far: the swap fee discount and the cashback. */
    savedUsd: decimal,
  }),
  referral: z.object({
    /** The user's code, which is also their handle on this page (3 to 24 characters, WP-31). */
    code: referralCode,
    link: z.url(),
    /** When the code can next be changed; null when it can be now (`handles.ts`). */
    changeableAt: unixSeconds.nullable(),
    tier: level,
    volumeUsd: decimal,
    earnedUsd: decimal,
    /** A beta seat holds level 6's share for 90 days from the day it was given, then the share follows the volume. */
    beta: z.object({ sharePercent: decimal, endsAt: unixSeconds }).nullable(),
    userCount: count,
  }),
  claimable: z.object({ cashbackUsd: decimal, referralUsd: decimal }),
  quests: z.array(quest).max(12),
  asOf: unixSeconds,
});

/** A referred user, masked: the page never shows who they are. */
const referred = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(64),
  handle: z.string().min(1).max(24),
  joinedAt: unixSeconds,
  kind: z.enum(REFERRAL_KINDS),
  /** The points the referrer earned from this user's trading. */
  points,
  /** What the referrer was credited from this user's fees. */
  earnedUsd: decimal,
});

/** `GET /v1/me/rewards/referred?cursor=`: a page of referred users, newest first, by a cursor (joined, id). */
export const referredPageSchema = /* @__PURE__ */ z.object({
  rows: z.array(referred).max(50),
  nextCursor: cursor.nullable(),
});

/**
 * A claim. It does not make the app pay (decision D51): it is a payout record that a maintainer pays from the
 * treasury; `paid` once the entered transaction is checked on the chain, `unknown` while it cannot be proven.
 */
const claim = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(64),
  at: unixSeconds,
  amountUsd: decimal,
  wallet: z.string().min(1).max(64),
  state: z.enum(CLAIM_STATES),
  txHash: z.string().min(1).max(128).nullable(),
});

/** `GET /v1/me/rewards/claims?cursor=`: a page of claims, newest first, by a cursor (asked at, id). */
export const claimPageSchema = /* @__PURE__ */ z.object({
  rows: z.array(claim).max(50),
  nextCursor: cursor.nullable(),
});

/** A row of the leaderboard: a rank of the stored snapshot, the pseudonymous id, and the points by where they came. */
const leaderboardRow = /* @__PURE__ */ z.object({
  rank: z.number().int().positive(),
  id: publicId,
  tier: level,
  total: points,
  trading: points,
  referral: points,
});

/**
 * `GET /v1/me/rewards/leaderboard?cursor=`: a page of the stored ranking, by rank. A rank of the snapshot is unique
 * and has no gaps, so the cursor is the last rank before the page, as decimal text: the API reads the rows after it
 * by the index on rank, with no `OFFSET` and no count of all rows. `me` is the user's own stored rank, null while
 * they are not ranked (no points yet, or not listed).
 */
export const leaderboardPageSchema = /* @__PURE__ */ z.object({
  rows: z.array(leaderboardRow).max(100),
  /** Rows a full page holds. */
  size: z.number().int().min(1).max(100),
  nextCursor: cursor.nullable(),
  /** When the snapshot was taken. */
  asOf: unixSeconds,
  me: z.object({ id: publicId, rank: z.number().int().positive().nullable(), total: points, listed: z.boolean() }),
});

export type Rewards = z.infer<typeof rewardsSchema>;
export type RewardTier = Rewards['tiers'][number];
export type RewardQuest = Rewards['quests'][number];
export type ReferredPage = z.infer<typeof referredPageSchema>;
export type ClaimPage = z.infer<typeof claimPageSchema>;
export type RewardClaim = ClaimPage['rows'][number];
export type LeaderboardPage = z.infer<typeof leaderboardPageSchema>;
export type ReferralCodeRequest = z.infer<typeof referralCodeRequestSchema>;
