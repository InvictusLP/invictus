// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT (owner, 2026-10-24). The two names a user claims for themselves: a username, their name across the platform,
// and a referral code, the end of their referral link and their handle on the rewards pages. The two are apart: a
// value taken as a username can still be someone's code, and the other way round.
//
// Each is unique and first come, first served. The API keeps the lowercase form of each under a unique index, so of
// two claims of one value the first to be written takes it and every later one is refused with 409 `taken`; a name the
// platform keeps for itself (`admin`, `invictus`, `support`, …) is refused with 409 `reserved`. A check of a value
// (`GET /v1/me/handles/check`) only tells what a claim would meet now: it holds nothing back.
//
// A name can be changed again 30 days after it was last set (`HANDLE_COOLDOWN_DAYS`); a change before that is refused
// with 409 `change_cooldown`. The value given up is free at once, for anyone to claim.
import { z } from 'zod';
import { unixSeconds } from '../public/index.ts';
import { referralCode } from './rewards.ts';

export const HANDLE_KINDS = ['username', 'code'] as const;
/** How long a username or a code stays as set before it can be changed again. */
export const HANDLE_COOLDOWN_DAYS = 30;
/** What a claim of a value would meet now: free, already the user's own, someone else's, kept, or not a name. */
export const HANDLE_STATES = ['available', 'yours', 'taken', 'reserved', 'invalid'] as const;

/** A username: 3 to 20 lowercase letters, digits and underscores, in any order (owner, 2026-10-24). */
export const username = /* @__PURE__ */ z
  .string()
  .regex(/^[a-z0-9_]{3,20}$/, 'From 3 to 20 lowercase letters, digits and _');

/** `GET /v1/me/profile`: the user's username, null until they claim one. */
export const profileSchema = /* @__PURE__ */ z.object({
  username: username.nullable(),
  /** When the username can next be changed; null when it can be now. */
  usernameChangeableAt: unixSeconds.nullable(),
});

/** `POST /v1/me/profile/username`: the username the user claims. Answered with the profile. */
export const usernameRequestSchema = /* @__PURE__ */ z.object({ username });

/** `POST /v1/me/rewards/code`: answered with the code as it now stands. */
export const referralCodeClaimSchema = /* @__PURE__ */ z.object({
  code: referralCode,
  link: z.url(),
  /** When the code can next be changed; null when it can be now. */
  changeableAt: unixSeconds.nullable(),
});

export const handleCheckQuerySchema = /* @__PURE__ */ z.object({
  kind: z.enum(HANDLE_KINDS),
  value: z.string().min(1).max(32),
});

/** `GET /v1/me/handles/check`: what a claim of `value` would meet now. Matching ignores case. */
export const handleCheckSchema = /* @__PURE__ */ z.object({
  kind: z.enum(HANDLE_KINDS),
  value: z.string().max(32),
  state: z.enum(HANDLE_STATES),
});

export type HandleKind = (typeof HANDLE_KINDS)[number];
export type HandleState = (typeof HANDLE_STATES)[number];
export type Profile = z.infer<typeof profileSchema>;
export type UsernameRequest = z.infer<typeof usernameRequestSchema>;
export type ReferralCodeClaim = z.infer<typeof referralCodeClaimSchema>;
export type HandleCheck = z.infer<typeof handleCheckSchema>;
