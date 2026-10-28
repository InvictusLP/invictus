// The account: an INVICTUS session made from a verified Privy token (owner, O-1: own revocable sessions, FR-083),
// the signed-in account, its consents, its devices and the step-up an action that moves funds out needs (ADR-0165).
import { z } from 'zod';
import { family, nextCursor, publicId, unixSeconds, walletRef, webUrl } from '../common.ts';

/** `POST /v1/session`: answered with the account and an HttpOnly, Secure, SameSite=Lax session cookie. */
export const sessionRequestSchema = /* @__PURE__ */ z.object({
  privyToken: z.string().min(1).max(4096),
  turnstileToken: z.string().min(1).max(2048),
  inviteCode: z.string().min(1).max(64).optional(),
});

export const CONSENT_KINDS = ['terms', 'risk'] as const;

/** A wallet of the account. `privyWalletId` is checked against Privy on the server; null for a linked wallet. */
export const accountWalletSchema = /* @__PURE__ */ z
  .object({
    id: walletRef,
    family,
    address: z.string().min(1).max(64),
    kind: z.enum(['embedded', 'linked']),
    name: z.string().min(1).max(40),
    privyWalletId: z.string().min(1).max(128).nullable(),
  })
  .refine((wallet) => wallet.kind !== 'linked' || wallet.privyWalletId === null, {
    message: 'a linked wallet has no Privy wallet identifier',
    path: ['privyWalletId'],
  });

export const accountSchema = /* @__PURE__ */ z.object({
  id: publicId,
  /** Read-only here; set through `POST /v1/me/profile/username`. */
  username: z
    .string()
    .regex(/^[a-z0-9_]{3,20}$/)
    .nullable(),
  picture: webUrl.nullable(),
  identities: z
    .array(
      z.object({
        method: z.enum(['google', 'telegram', 'wallet']),
        label: z.string().max(80),
        linkedAt: unixSeconds,
      }),
    )
    .max(10),
  wallets: z.array(accountWalletSchema).max(10),
  consents: z
    .array(z.object({ kind: z.enum(CONSENT_KINDS), version: z.string().max(32), acceptedAt: unixSeconds }))
    .max(20),
  /** The app is gated until this is empty (FR-081). */
  requiredConsents: z
    .array(
      z.object({
        kind: z.enum(CONSENT_KINDS),
        version: z.string().max(32),
        url: z.string().regex(/^\/(?!\/)/),
      }),
    )
    .max(5),
  mfa: z.object({ enrolled: z.boolean(), methods: z.array(z.enum(['passkey', 'totp'])).max(2) }),
  createdAt: unixSeconds,
  asOf: unixSeconds,
});

/** `POST /v1/me/identities`: re-read the linked login methods from Privy after a link or unlink. */
export const identitiesRequestSchema = /* @__PURE__ */ z.object({ privyToken: z.string().min(1).max(4096) });

/** `POST /v1/me/consents`: acceptance of one version of a consent text. */
export const consentRequestSchema = /* @__PURE__ */ z.object({
  kind: z.enum(CONSENT_KINDS),
  version: z.string().min(1).max(32),
});

export const sessionPageSchema = /* @__PURE__ */ z.object({
  sessions: z
    .array(
      z.object({
        id: publicId,
        device: z.string().max(120),
        region: z.string().max(80).nullable(),
        createdAt: unixSeconds,
        lastSeenAt: unixSeconds,
        current: z.boolean(),
      }),
    )
    .max(50),
  nextCursor,
  asOf: unixSeconds,
});

export const STEP_UP_ACTIONS = ['send', 'export-key', 'import-wallet', 'change-signer'] as const;

/** `POST /v1/me/step-up`: a one-time challenge of 60 s, bound to an action; for `send`, to the operation's review. */
export const stepUpRequestSchema = /* @__PURE__ */ z
  .object({ action: z.enum(STEP_UP_ACTIONS), operationId: publicId.optional() })
  .refine((request) => request.action !== 'send' || request.operationId !== undefined, {
    message: 'a send is stepped up for its operation',
    path: ['operationId'],
  });

export const stepUpChallengeSchema = /* @__PURE__ */ z.object({
  challengeId: publicId,
  challenge: z.string().max(512),
  expiresAt: unixSeconds,
});

/** `POST /v1/me/step-up/{id}`: the challenge signed with an embedded wallet of the account. */
export const stepUpAnswerSchema = /* @__PURE__ */ z.object({
  address: z.string().min(1).max(64),
  signature: z.string().min(1).max(1024),
});

/** A proof usable once, until `validUntil`. */
export const stepUpGrantSchema = /* @__PURE__ */ z.object({ stepUpId: publicId, validUntil: unixSeconds });

export type Account = z.infer<typeof accountSchema>;
export type AccountWallet = z.infer<typeof accountWalletSchema>;
export type SessionPage = z.infer<typeof sessionPageSchema>;
