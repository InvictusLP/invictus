import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import type { FastifyInstance } from 'fastify';

export type BrowserOptions = {
  readonly kind: 'public' | 'internal';
  /** The only origin the browser app is served from, and the only one answered. */
  readonly webOrigin: string;
  /** How long a browser may keep the answer to a preflight, in seconds. */
  readonly corsMaxAgeSeconds: number;
};

/** The methods and request headers the contract's operations use; nothing else is allowed across origins. */
const METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];
const REQUEST_HEADERS = ['content-type', 'idempotency-key'];
/** What a page may read of an answer: the wait of a limit, the validator of a cached read, the trace of a failure. */
const EXPOSED_HEADERS = ['retry-after', 'etag', 'traceparent'];

/**
 * The security headers of every answer (`@fastify/helmet`), and on the public listener the CORS answer for the web app
 * (`@fastify/cors`): exactly `webOrigin`, with credentials, so the session cookie rides a fetch from the web to this
 * origin. Another origin gets no CORS header at all, never a wildcard and never its own origin reflected. The CSP is off
 * here (an API answer is JSON; the `/docs` page sets its own); HSTS is the public listener's only, since the internal
 * one is plain HTTP on the private network.
 */
export async function registerBrowser(app: FastifyInstance, options: BrowserOptions): Promise<void> {
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: options.kind === 'public' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  });
  if (options.kind !== 'public') return;
  await app.register(cors, {
    // A function, not the string: a string is sent back for every caller, and a browser then rejects it, but the header
    // is still there. Only the web origin gets the answer.
    origin: (origin, done) => done(null, origin === options.webOrigin),
    credentials: true,
    methods: METHODS,
    allowedHeaders: REQUEST_HEADERS,
    exposedHeaders: EXPOSED_HEADERS,
    maxAge: options.corsMaxAgeSeconds,
  });
}
