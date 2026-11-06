import { logSecurityEvent } from '@invictus/observability';
import { metrics } from '@opentelemetry/api';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiSettings } from '../settings.ts';
import { AppError } from './problem.ts';

/** Where the browser posts its violation reports; outside `/v1`, like the probes. */
export const CSP_REPORT_PATH = '/csp-report';

const DIRECTIVES = [
  'default-src',
  'script-src',
  'style-src',
  'img-src',
  'connect-src',
  'font-src',
  'frame-src',
  'frame-ancestors',
  'media-src',
  'object-src',
  'worker-src',
  'manifest-src',
  'base-uri',
  'form-action',
] as const;

const REPORT_TYPES = ['application/csp-report', 'application/reports+json'] as const;

/** The directive's name without a fallback suffix (`script-src-elem` counts under `script-src`); anything else is `other`. */
export const directiveOf = (text: string | undefined): (typeof DIRECTIVES)[number] | 'other' =>
  DIRECTIVES.find((directive) => text === directive || text?.startsWith(`${directive}-`)) ?? 'other';

const text = z.string().max(2048);
/** The legacy `application/csp-report` body. */
const legacy = z.object({
  'csp-report': z.object({
    'document-uri': text.optional(),
    'effective-directive': text.optional(),
    'violated-directive': text.optional(),
    'blocked-uri': text.optional(),
  }),
});
/** The Reporting API's `application/reports+json` body: a list of reports. */
const reporting = z
  .array(
    z.object({
      type: z.string().max(64),
      body: z.object({
        documentURL: text.optional(),
        effectiveDirective: text.optional(),
        blockedURL: text.optional(),
      }),
    }),
  )
  .max(20);

type Violation = { directive?: string | undefined; blocked?: string | undefined; document?: string | undefined };

const violationsOf = (body: unknown): Violation[] => {
  const old = legacy.safeParse(body);
  if (old.success) {
    const report = old.data['csp-report'];
    return [
      {
        directive: report['effective-directive'] ?? report['violated-directive']?.split(' ')[0],
        blocked: report['blocked-uri'],
        document: report['document-uri'],
      },
    ];
  }
  const modern = reporting.safeParse(body);
  if (!modern.success) return [];
  return modern.data
    .filter((report) => report.type === 'csp-violation')
    .map(({ body: report }) => ({
      directive: report.effectiveDirective,
      blocked: report.blockedURL,
      document: report.documentURL,
    }));
};

/** The origin of a URL, or its keyword (`inline`, `eval`) when it is no URL; never the path or the query. */
const originOf = (value: string | undefined): string | undefined => {
  if (value === undefined || value === '') return undefined;
  try {
    const { origin } = new URL(value);
    return origin === 'null' ? new URL(value).protocol : origin;
  } catch {
    return /^[a-z-]{1,32}$/.test(value) ? value : undefined;
  }
};

const pathOf = (value: string | undefined): string | undefined => {
  try {
    return value === undefined ? undefined : new URL(value).pathname;
  } catch {
    return undefined;
  }
};

export type CspOptions = {
  /** The page origin the reports come from; the API's own origin differs, so the browser asks before it posts. */
  readonly webOrigin: string;
  readonly log: Pick<FastifyBaseLogger, 'warn'>;
  readonly settings: () => ApiSettings['api.csp'];
  readonly now: () => number;
};

/**
 * Receives CSP violation reports: a bounded body of one of the two report formats, counted by directive and logged as a
 * security event with the blocked origin and the page path, never a query or a full URL. Past `maxPerMinute` a report is
 * dropped unread. It answers 204 to anything it could read or drop, so the endpoint tells a prober nothing.
 */
export function registerCspReports(app: FastifyInstance, options: CspOptions): void {
  const counter = metrics
    .getMeter('invictus-api')
    .createCounter('invictus_csp_violations_total', { description: 'CSP violation reports received, by directive.' });
  let windowStart = 0;
  let seen = 0;
  for (const type of REPORT_TYPES)
    app.addContentTypeParser(type, { parseAs: 'string' }, (_request, body, done) => {
      try {
        done(null, JSON.parse(body as string));
      } catch {
        done(null, undefined);
      }
    });
  // `application/reports+json` is not a CORS-safelisted type, so a report sent across origins is preceded by this
  // preflight. Only the web origin is answered, and only for POST with that content type.
  app.options(CSP_REPORT_PATH, async (request, reply) => {
    if (request.headers.origin !== options.webOrigin) return reply.code(204).send();
    return reply
      .code(204)
      .header('access-control-allow-origin', options.webOrigin)
      .header('access-control-allow-methods', 'POST')
      .header('access-control-allow-headers', 'content-type')
      .header('access-control-max-age', '86400')
      .header('vary', 'Origin')
      .send();
  });
  app.post(
    CSP_REPORT_PATH,
    {
      bodyLimit: options.settings().maxBytes,
      // Fastify also reads `text/plain` and form bodies; a report is one of the two types.
      onRequest: async (request) => {
        const type = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
        if (!REPORT_TYPES.some((allowed) => allowed === type))
          throw new AppError(415, 'unsupported_media_type', 'Unsupported media type');
      },
    },
    async (request, reply) => {
      if (request.headers.origin === options.webOrigin)
        reply.header('access-control-allow-origin', options.webOrigin).header('vary', 'Origin');
      const { maxPerMinute } = options.settings();
      const now = options.now();
      if (now - windowStart >= 60_000) {
        windowStart = now;
        seen = 0;
      }
      if (++seen > maxPerMinute) return reply.code(204).send();
      for (const violation of violationsOf(request.body)) {
        const directive = directiveOf(violation.directive);
        counter.add(1, { directive });
        const blockedOrigin = originOf(violation.blocked);
        const documentPath = pathOf(violation.document);
        logSecurityEvent(options.log, 'csp_violation', {
          outcome: 'refused',
          directive,
          ...(blockedOrigin && { blockedOrigin }),
          ...(documentPath && { documentPath }),
        });
      }
      return reply.code(204).send();
    },
  );
}
