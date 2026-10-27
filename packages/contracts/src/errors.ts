// Every failed request answers with RFC 9457 problem details (`application/problem+json`), keeping the web's `code`
// and `retryAfterSeconds` as extension members (ADR-0083, GAP-002).
import { z } from 'zod';
import { caip2, publicId, walletRef } from './common.ts';

export const problemSchema = /* @__PURE__ */ z
  .object({
    type: z.string().max(200).meta({
      description: 'A URI reference naming the problem type; `about:blank` when only the status says it.',
      format: 'uri-reference',
    }),
    title: z
      .string()
      .max(200)
      .meta({ description: 'A short summary of the problem type, the same for every occurrence.' }),
    status: z.number().int().min(400).max(599).meta({ description: 'The HTTP status code of this answer.' }),
    detail: z.string().max(500).optional().meta({ description: 'What went wrong this time, for a person to read.' }),
    instance: z
      .string()
      .max(200)
      .optional()
      .meta({ description: 'A URI reference of this occurrence, quoted to support.', format: 'uri-reference' }),
    code: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .meta({ description: 'What a client branches on, stable across releases.', examples: ['taken', 'wallet_busy'] }),
    retryAfterSeconds: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({ description: 'Seconds to wait before asking again, on 429 and 503; the Retry-After header agrees.' }),
    errors: z
      .array(
        z.object({
          field: z.string().max(200).meta({ description: 'The refused field, as a JSON path into the request.' }),
          code: z.string().max(64).meta({ description: 'Why it was refused, stable across releases.' }),
          message: z.string().max(200).optional().meta({ description: 'The reason, for a person to read.' }),
        }),
      )
      .max(50)
      .optional()
      .meta({ description: 'The fields that were refused, on 400.' }),
  })
  .meta({ description: 'Problem details (RFC 9457), with the INVICTUS `code` a client branches on.' });
export type Problem = z.infer<typeof problemSchema>;

/** 409 `wallet_busy`: an operation in flight holds the wallet on this chain until it ends (H2). */
export const walletBusyProblemSchema = /* @__PURE__ */ problemSchema
  .extend({
    status: z.literal(409),
    code: z.literal('wallet_busy'),
    operationId: publicId.meta({ description: 'The operation that holds the wallet.' }),
    wallet: walletRef,
    chain: caip2,
  })
  .meta({ description: 'The wallet is held on this chain by an operation in flight until that operation ends.' });
