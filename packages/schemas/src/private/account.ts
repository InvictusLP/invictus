// The account: an INVICTUS session made from a verified Privy token (its own revocable sessions),
// the signed-in account, its consents, its devices and the step-up an action that moves funds out needs.
import * as z from '../builders.ts';
import { family, nextCursor, publicId, unixSeconds, walletRef, webUrl } from '../common.ts';

/** `POST /v1/session`: answered with the account and an HttpOnly, Secure, SameSite=Lax session cookie. */
export const sessionRequestSchema = /* @__PURE__ */ z
  .object({
    privyToken: z
      .string()
      .min(1)
      .max(4096)
      .meta({ description: 'The Privy access token of the signed-in user; the API verifies it with Privy.' }),
    turnstileToken: z
      .string()
      .min(1)
      .max(2048)
      .meta({ description: 'The Cloudflare Turnstile token of the sign-in form.' }),
    inviteCode: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .meta({ description: 'An invitation code, while sign-up is by invitation.' }),
  })
  .meta({ description: 'A sign-in: the Privy token to verify and the Turnstile token of the form.' });

export const CONSENT_KINDS = ['terms', 'risk'] as const;

/** A wallet of the account. `privyWalletId` is checked against Privy on the server; null for a linked wallet. */
export const accountWalletSchema = /* @__PURE__ */ z
  .object({
    id: walletRef.meta({ description: 'The wallet as family:address.' }),
    family,
    address: z.string().min(1).max(64).meta({ description: "The wallet's address on its family's chains." }),
    kind: z.enum(['embedded', 'linked']).meta({
      description:
        "`embedded` is made and held through Privy; `linked` is the user's own wallet, which signs and sends itself.",
    }),
    name: z.string().min(1).max(40).meta({ description: 'The name the user gave the wallet.' }),
    privyWalletId: z
      .string()
      .min(1)
      .max(128)
      .nullable()
      .meta({ description: "The wallet's id at Privy, checked by the API; null for a linked wallet." }),
  })
  .refine((wallet) => wallet.kind !== 'linked' || wallet.privyWalletId === null, {
    message: 'a linked wallet has no Privy wallet identifier',
    path: ['privyWalletId'],
  })
  .meta({ description: 'A wallet of the account.' });

export const accountSchema = /* @__PURE__ */ z
  .object({
    id: publicId.meta({ description: "The account's id." }),
    /** Read-only here; set through `POST /v1/me/profile/username`. */
    username: z
      .string()
      .regex(/^[a-z0-9_]{3,20}$/)
      .nullable()
      .meta({ description: "The account's username; null until claimed." }),
    picture: webUrl.nullable().meta({ description: "The account's picture, or null." }),
    identities: z
      .array(
        z.object({
          method: z.enum(['google', 'telegram', 'wallet']).meta({ description: 'How the user logs in.' }),
          label: z.string().max(80).meta({ description: 'What identifies the login: an email, a handle, an address.' }),
          linkedAt: unixSeconds.meta({ description: 'When it was linked, in Unix seconds.' }),
        }),
      )
      .max(10)
      .meta({ description: 'The login methods linked to the account.' }),
    wallets: z.array(accountWalletSchema).max(10).meta({ description: "The account's wallets." }),
    consents: z
      .array(z.object({ kind: z.enum(CONSENT_KINDS), version: z.string().max(32), acceptedAt: unixSeconds }))
      .max(20)
      .meta({ description: 'The consent texts the account accepted, by version.' }),
    /** The app is gated until this is empty. */
    requiredConsents: z
      .array(
        z.object({
          kind: z.enum(CONSENT_KINDS),
          version: z.string().max(32),
          url: z.string().regex(/^\/(?!\/)/),
        }),
      )
      .max(5)
      .meta({ description: 'Consents still to accept; the app stays gated until this is empty.' }),
    mfa: z
      .object({ enrolled: z.boolean(), methods: z.array(z.enum(['passkey', 'totp'])).max(2) })
      .nullable()
      .meta({
        description:
          'Whether the user enrolled a second factor at Privy, and which methods; null while it has not been read from Privy.',
      }),
    createdAt: unixSeconds.meta({ description: 'When the account was created, in Unix seconds.' }),
    asOf: unixSeconds.meta({ description: 'When this answer was read, in Unix seconds.' }),
  })
  .meta({ description: 'The signed-in account.' });

/** `POST /v1/me/identities`: re-read the linked login methods from Privy after a link or unlink. */
export const identitiesRequestSchema = /* @__PURE__ */ z
  .object({
    privyToken: z.string().min(1).max(4096).meta({ description: 'A fresh Privy access token of the signed-in user.' }),
  })
  .meta({ description: 'A fresh Privy token, to read the linked login methods again.' });

/** `POST /v1/me/consents`: acceptance of one version of a consent text. */
export const consentRequestSchema = /* @__PURE__ */ z
  .object({
    kind: z.enum(CONSENT_KINDS).meta({ description: 'The consent text accepted.' }),
    version: z.string().min(1).max(32).meta({ description: 'The version of the text the user read.' }),
  })
  .meta({ description: 'The acceptance of one version of a consent text.' });

export const sessionPageSchema = /* @__PURE__ */ z
  .object({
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
      .max(50)
      .meta({ description: "The account's sessions, the current one marked." }),
    nextCursor,
    asOf: unixSeconds.meta({ description: 'When this answer was read, in Unix seconds.' }),
  })
  .meta({ description: "The account's signed-in devices." });

export const STEP_UP_ACTIONS = ['send', 'export-key', 'import-wallet', 'change-signer'] as const;

/** `POST /v1/me/step-up`: a one-time challenge of 60 s, bound to an action; for `send`, to the operation's review. */
export const stepUpRequestSchema = /* @__PURE__ */ z
  .object({
    action: z.enum(STEP_UP_ACTIONS).meta({ description: 'The action the step-up allows once.' }),
    operationId: publicId.optional().meta({ description: 'The operation a send is for; required for a send.' }),
    privyWalletId: z
      .string()
      .regex(/^\S{1,128}$/)
      .optional()
      .meta({ description: "The wallet's id at Privy an import is for; required for an import and for nothing else." }),
  })
  .refine((request) => request.action !== 'send' || request.operationId !== undefined, {
    message: 'a send is stepped up for its operation',
    path: ['operationId'],
  })
  .refine((request) => (request.action === 'import-wallet') === (request.privyWalletId !== undefined), {
    message: 'an import is stepped up for its wallet, and nothing else names one',
    path: ['privyWalletId'],
  })
  .meta({ description: 'The action a step-up is for; a send names its operation.' });

export const stepUpChallengeSchema = /* @__PURE__ */ z
  .object({
    challengeId: publicId.meta({ description: "The challenge's id, used to answer it." }),
    challenge: z
      .string()
      .max(512)
      .meta({
        description:
          'The text to sign with an embedded wallet of the account. Its first line is `INVICTUS step-up`, then ' +
          '`action: <action>`, for a send `operation: <id>`, for an import `wallet: <privyWalletId>`, then `nonce: <random>`; the web signs nothing else.',
      }),
    expiresAt: unixSeconds.meta({
      description: 'When the challenge expires, in Unix seconds: 60 seconds after it was made.',
    }),
  })
  .meta({ description: 'A one-time challenge bound to the action.' });

/** `POST /v1/me/step-up/{id}`: the challenge signed with an embedded wallet of the account. */
export const stepUpAnswerSchema = /* @__PURE__ */ z
  .object({
    address: z.string().min(1).max(64).meta({ description: 'The embedded wallet that signed the challenge.' }),
    signature: z.string().min(1).max(1024).meta({ description: "The wallet's signature of the challenge." }),
  })
  .meta({ description: 'The challenge signed with an embedded wallet of the account.' });

/** A proof usable once, until `validUntil`. */
export const stepUpGrantSchema = /* @__PURE__ */ z
  .object({
    stepUpId: publicId.meta({ description: 'The proof, sent with the action it allows.' }),
    validUntil: unixSeconds.meta({ description: 'When the proof expires, in Unix seconds.' }),
  })
  .meta({ description: 'A proof of the step-up, usable once until validUntil.' });

export type Account = z.infer<typeof accountSchema>;
export type AccountWallet = z.infer<typeof accountWalletSchema>;
export type SessionPage = z.infer<typeof sessionPageSchema>;
export type StepUpRequest = z.infer<typeof stepUpRequestSchema>;
export type StepUpChallenge = z.infer<typeof stepUpChallengeSchema>;
