// The two names a user claims: a username, and a referral code that ends their referral link. Each is unique and
// first come, first served: a later claim of a taken value is refused with 409 `taken`, a kept one with `reserved`,
// and a change within 30 days of the last with `change_cooldown`. A check holds nothing back.
import * as z from '../builders.ts';
import { unixSeconds } from '../common.ts';

export const HANDLE_KINDS = ['username', 'code'] as const;
export const HANDLE_COOLDOWN_DAYS = 30;
export const HANDLE_STATES = ['available', 'yours', 'taken', 'reserved', 'invalid'] as const;

export const username = /* @__PURE__ */ z
  .string()
  .regex(/^[a-z0-9_]{3,20}$/, 'From 3 to 20 lowercase letters, digits and _')
  .meta({ description: 'A username: 3 to 20 lowercase letters, digits and _.', examples: ['lp_maxi'] });
export const referralCode = /* @__PURE__ */ z
  .string()
  .regex(/^[A-Za-z0-9]{3,24}$/, 'From 3 to 24 letters and digits, with no space or sign')
  .meta({ description: 'A referral code: 3 to 24 letters and digits.', examples: ['LPMAXI'] });

export const profileSchema = /* @__PURE__ */ z
  .object({
    username: username.nullable().meta({ description: "The account's username; null until claimed." }),
    /** When the username can next be changed; null when it can be now. */
    usernameChangeableAt: unixSeconds
      .nullable()
      .meta({ description: 'When the username can next be changed, in Unix seconds; null when it can be now.' }),
  })
  .meta({ description: "The account's username and when it can next change." });
export const usernameRequestSchema = /* @__PURE__ */ z
  .object({ username: username.meta({ description: 'The username to claim.' }) })
  .meta({ description: 'The username to claim.' });
export const referralCodeRequestSchema = /* @__PURE__ */ z
  .object({ code: referralCode.meta({ description: 'The referral code to claim.' }) })
  .meta({ description: 'The referral code to claim.' });
export const referralCodeClaimSchema = /* @__PURE__ */ z
  .object({
    code: referralCode.meta({ description: "The account's referral code." }),
    link: z.url({ protocol: /^https$/ }).meta({ description: 'The referral link that ends with the code.' }),
    changeableAt: unixSeconds
      .nullable()
      .meta({ description: 'When the code can next be changed, in Unix seconds; null when it can be now.' }),
  })
  .meta({ description: "The account's referral code and link." });
export const handleCheckQuerySchema = /* @__PURE__ */ z.object({
  kind: z.enum(HANDLE_KINDS).meta({ description: 'A username or a referral code.' }),
  value: z.string().min(1).max(32).meta({ description: 'The value to check.' }),
});
export const handleCheckSchema = /* @__PURE__ */ z
  .object({
    kind: z.enum(HANDLE_KINDS).meta({ description: 'A username or a referral code.' }),
    value: z.string().max(32).meta({ description: 'The value checked.' }),
    state: z
      .enum(HANDLE_STATES)
      .meta({ description: 'What a claim would meet now: available, already yours, taken, reserved, or invalid.' }),
  })
  .meta({ description: 'What claiming a username or code would meet now.' });

export type Profile = z.infer<typeof profileSchema>;
export type HandleCheck = z.infer<typeof handleCheckSchema>;
export type HandleKind = (typeof HANDLE_KINDS)[number];
export type HandleState = (typeof HANDLE_STATES)[number];
