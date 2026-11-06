import type { FastifyInstance } from 'fastify';
import { CSP_REPORT_PATH } from './csp-report.ts';
import { AppError } from './problem.ts';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const SAME_SITE = new Set(['same-origin', 'same-site']);

/**
 * A write must come from the web origin and be JSON, so no cross-site form or CORS-simple request can write.
 * Only the public listener has browsers; the internal one has none.
 */
export function registerCsrf(app: FastifyInstance, webOrigin: string): void {
  app.addHook('onRequest', async (request) => {
    if (SAFE.has(request.method)) return;
    // A browser posts its violation reports on its own, with no page origin to check; the endpoint reads nothing it trusts.
    if (request.url === CSP_REPORT_PATH) return;
    const { origin } = request.headers;
    const site = request.headers['sec-fetch-site'];
    if (origin !== webOrigin || (site !== undefined && !SAME_SITE.has(site))) {
      throw new AppError(403, 'cross_site', 'Cross-site request refused');
    }
    const hasBody = Number(request.headers['content-length'] ?? 0) > 0 || request.headers['transfer-encoding'];
    const type = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (hasBody && type !== 'application/json') {
      throw new AppError(415, 'unsupported_media_type', 'Unsupported media type');
    }
  });
}
