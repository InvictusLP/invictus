// The two names a user claims: a username, and a referral code that ends their referral link. Each is unique and
// first come, first served: a later claim of a taken value is refused with 409 `taken`, a kept one with `reserved`,
// and a change within 30 days of the last with `change_cooldown`. A check holds nothing back.
import { z } from 'zod';
import { unixSeconds } from '../common.ts';

export const HANDLE_KINDS = ['username', 'code'] as const;
export const HANDLE_COOLDOWN_DAYS = 30;
export const HANDLE_STATES = ['available', 'yours', 'taken', 'reserved', 'invalid'] as const;

export const username = /* @__PURE__ */ z
  .string()
  .regex(/^[a-z0-9_]{3,20}$/, 'From 3 to 20 lowercase letters, digits and _');
export const referralCode = /* @__PURE__ */ z
  .string()
  .regex(/^[A-Za-z0-9]{3,24}$/, 'From 3 to 24 letters and digits, with no space or sign');

export const profileSchema = /* @__PURE__ */ z.object({
  username: username.nullable(),
  /** When the username can next be changed; null when it can be now. */
  usernameChangeableAt: unixSeconds.nullable(),
});
export const usernameRequestSchema = /* @__PURE__ */ z.object({ username });
export const referralCodeRequestSchema = /* @__PURE__ */ z.object({ code: referralCode });
export const referralCodeClaimSchema = /* @__PURE__ */ z.object({
  code: referralCode,
  link: z.url({ protocol: /^https$/ }),
  changeableAt: unixSeconds.nullable(),
});
export const handleCheckQuerySchema = /* @__PURE__ */ z.object({
  kind: z.enum(HANDLE_KINDS),
  value: z.string().min(1).max(32),
});
export const handleCheckSchema = /* @__PURE__ */ z.object({
  kind: z.enum(HANDLE_KINDS),
  value: z.string().max(32),
  state: z.enum(HANDLE_STATES),
});

export type Profile = z.infer<typeof profileSchema>;
export type HandleCheck = z.infer<typeof handleCheckSchema>;
