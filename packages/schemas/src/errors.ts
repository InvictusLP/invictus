// Every failed request answers with RFC 9457 problem details (`application/problem+json`), keeping the web's `code`
// and `retryAfterSeconds` as extension members.
import * as z from './builders.ts';
import { chainSlug, publicId, walletRef } from './common.ts';

// RFC 3986 Appendix A: validate the generic syntax without URL parsing's normalization or scheme restrictions.
const uriReferencePattern = /* @__PURE__ */ (() => {
  const unreservedOrSubDelim = "[-a-z0-9._~!$&'()*+,;=]";
  const character = `(?:${unreservedOrSubDelim}|%[0-9a-f]{2})`;
  const pchar = `(?:${character}|[:@])`;
  const h16 = '[0-9a-f]{1,4}';
  const octet = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
  const ls32 = `(?:${h16}:${h16}|${octet}(?:\\.${octet}){3})`;
  const ipv6 = [
    `(?:${h16}:){6}${ls32}`,
    `::(?:${h16}:){5}${ls32}`,
    `(?:${h16})?::(?:${h16}:){4}${ls32}`,
    `(?:(?:${h16}:){0,1}${h16})?::(?:${h16}:){3}${ls32}`,
    `(?:(?:${h16}:){0,2}${h16})?::(?:${h16}:){2}${ls32}`,
    `(?:(?:${h16}:){0,3}${h16})?::${h16}:${ls32}`,
    `(?:(?:${h16}:){0,4}${h16})?::${ls32}`,
    `(?:(?:${h16}:){0,5}${h16})?::${h16}`,
    `(?:(?:${h16}:){0,6}${h16})?::`,
  ].join('|');
  const ipLiteral = `\\[(?:${ipv6}|v[0-9a-f]+\\.(?:${unreservedOrSubDelim}|:)+)\\]`;
  const authority = `(?:(?:${character}|:)*@)?(?:${ipLiteral}|${character}*)(?::[0-9]*)?`;
  const path = `(?:/${pchar}*)*`;
  const hierPart = `(?://${authority}${path}|/?(?:${pchar}+${path})?)`;
  // Without a scheme, the first path segment cannot contain a colon; the empty reference is valid.
  return new RegExp(
    `^(?:[a-z][a-z0-9+.-]*:|(?![^/?#]*:))${hierPart}(?:\\?(?:${pchar}|[/?])*)?(?:#(?:${pchar}|[/?])*)?(?![\\s\\S])`,
    'i',
  );
})();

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
      .refine((value) => uriReferencePattern.test(value), 'not a URI reference')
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
    chain: chainSlug,
  })
  .meta({ description: 'The wallet is held on this chain by an operation in flight until that operation ends.' });

/** 403 `web_only`: this caller may not do this; the person finishes it on the web, at `webPath`. */
export const webOnlyProblemSchema = /* @__PURE__ */ problemSchema
  .extend({
    status: z.literal(403),
    code: z.literal('web_only'),
    webPath: z
      .string()
      .max(300)
      .regex(/^\/(?!\/)/)
      .meta({ description: 'The path of the web origin where the same screen is.' }),
  })
  .meta({ description: 'The caller may not do this; it is done on the web, at `webPath`.' });
