import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import spec from '@invictus/contracts/openapi.json' with { type: 'json' };
import type { FastifyInstance } from 'fastify';
import type { Gate } from './gate.ts';

export type DocsOptions = {
  /** The API's own public origin; named as `servers` of the served document when set, never a built-in host. */
  readonly publicOrigin?: string | undefined;
  /** The same rate limit as every other route, applied to the page and the document (not to each asset). */
  readonly gate: Gate;
  readonly cost: () => number;
};

/**
 * The policy of `/docs`, and only of `/docs`: nothing from outside this origin. Swagger UI's own defaults allow any
 * `https:` font and style and the validator service's images, and upgrade every request to https, which an http origin
 * cannot serve; each is narrowed here. Scripts and styles are this origin's own and, for the two inline ones, by hash.
 */
const docsCsp = (header: string): string =>
  header
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive !== '' && directive !== 'upgrade-insecure-requests')
    .map((directive) => {
      const [name] = directive.split(/\s+/, 1);
      if (name === 'font-src') return "font-src 'self'";
      if (name === 'img-src') return "img-src 'self' data:";
      if (name === 'frame-ancestors') return "frame-ancestors 'none'";
      return directive.replace(/\shttps:/g, '');
    })
    .concat("connect-src 'self'", "form-action 'none'")
    .join('; ');

/**
 * Serves the public contract: Swagger UI at `/docs` and the document at `/openapi.json`. The document is the checked-in
 * `packages/contracts/openapi.json`, nothing generated at run time; the assets come from this process. It reads no
 * database and no Redis (the rate limit apart), and sits in its own scope, so its CSP reaches no other route.
 */
export async function registerDocs(app: FastifyInstance, options: DocsOptions): Promise<void> {
  const document = options.publicOrigin ? { ...spec, servers: [{ url: options.publicOrigin }] } : spec;
  const body = JSON.stringify(document);
  await app.register(async (scope) => {
    scope.addHook('preHandler', async (request) => {
      // Assets are static files; the page, the document and the UI's copy of it each spend one unit.
      if (!request.url.startsWith('/docs/static/')) await options.gate(request, options.cost());
    });
    await scope.register(swagger, {
      mode: 'static',
      specification: { document: document as never },
    });
    await scope.register(swaggerUi, {
      routePrefix: '/docs',
      staticCSP: true,
      transformStaticCSP: docsCsp,
      // The default validator is a third-party service: off.
      uiConfig: { validatorUrl: null, deepLinking: false, docExpansion: 'list' },
    });
    scope.get('/openapi.json', async (_request, reply) =>
      reply.type('application/json; charset=utf-8').header('cache-control', 'public, max-age=300').send(body),
    );
  });
}
