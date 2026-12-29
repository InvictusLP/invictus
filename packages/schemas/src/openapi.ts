// Builds the OpenAPI 3.1 document from the operation registry. Pure and deterministic: the same registry gives the
// same document, so `scripts/generate-openapi.ts --check` can compare it with the committed file.
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };
import {
  CACHED_READS,
  type ContractOperation,
  components,
  type ErrorStatus,
  operations,
  TAG_DESCRIPTIONS,
  TAGS,
} from './registry.ts';

type Json = Record<string, unknown>;
const COMPONENTS = '#/components/schemas/';
const HEADERS = '#/components/headers/';
const INLINE = '__inline';
/** The origin the API is served from, which the document lists as its server (the docs page can replace it at run time). */
export const API_ORIGIN = 'https://api.lpinvictus.com';
const cached: ReadonlySet<string> = new Set(CACHED_READS);
const ERROR_DESCRIPTIONS: Record<ErrorStatus, string> = {
  400: 'Invalid input; `errors` names the fields.',
  401: 'No session, or it ended.',
  403: 'Not allowed for this account.',
  404: 'Not found, or not yours.',
  409: 'In conflict with the current state, or a write with this `Idempotency-Key` is still running.',
  410: 'No longer available.',
  422: 'Understood but refused; for a write, the `Idempotency-Key` was used with another body or route.',
  429: 'Too many requests; `retryAfterSeconds` says when to ask again.',
  500: 'Server error.',
  503: 'Not available yet: the figures it needs are not stored; the problem says why.',
};

export function buildOpenApi(): Json {
  const registry = z.registry<{ id: string }>();
  const names = new Map<z.ZodType, string>();
  for (const [name, schema] of Object.entries(components)) {
    registry.add(schema, { id: name });
    names.set(schema, name);
  }
  // Path and query objects are written inline. They are converted with the components in one registry, so their
  // named parts become references and every description is kept (a `metadata` registry would replace the global one).
  const inline = new Map<z.ZodType, string>();
  for (const { request, response, errors } of operations)
    for (const schema of [request.path, request.query, request.body, response.schema, ...Object.values(errors ?? {})])
      if (schema && !names.has(schema) && !inline.has(schema)) {
        inline.set(schema, `${INLINE}${inline.size}`);
        registry.add(schema, { id: `${INLINE}${inline.size - 1}` });
      }
  const options = { target: 'draft-2020-12', io: 'input' } as const;
  const converted = z.toJSONSchema(registry, { ...options, uri: (id) => `${COMPONENTS}${id}` }).schemas;
  const strip = ({ $schema: _, $id: __, ...schema }: Json): Json => schema;
  const stripped = Object.fromEntries(Object.entries(converted).map(([id, schema]) => [id, strip(schema)]));
  if (JSON.stringify(stripped).includes(`"${COMPONENTS}${INLINE}`))
    throw new Error('An inline schema is shared: add it to components');
  const schemas = Object.fromEntries(Object.entries(stripped).filter(([id]) => !id.startsWith(INLINE)));

  /** A named schema by reference; any other written inline, its named parts by reference. */
  const schemaOf = (schema: z.ZodType): Json => {
    const name = names.get(schema);
    if (name) return { $ref: `${COMPONENTS}${name}` };
    const id = inline.get(schema);
    const json = id ? stripped[id] : undefined;
    if (!json) throw new Error('A schema outside the registry: add it to an operation or to components');
    return json;
  };
  const parameters = (schema: z.ZodObject | undefined, location: 'path' | 'query') => {
    if (!schema) return [];
    const json = schemaOf(schema) as { properties?: Record<string, Json>; required?: string[] };
    // OpenAPI reads a parameter's description from the parameter, not from its schema.
    return Object.entries(json.properties ?? {}).map(([name, { description, ...property }]) => ({
      name,
      in: location,
      ...(description ? { description } : {}),
      required: location === 'path' || (json.required ?? []).includes(name),
      schema: property,
    }));
  };
  const header = (name: string) => ({ $ref: `${HEADERS}${name}` });
  const problem = (status: ErrorStatus, schema: z.ZodType) => ({
    description: ERROR_DESCRIPTIONS[status],
    headers: {
      'Cache-Control': header('CacheControlNoStore'),
      // 429 always says when; a 503 says it when the server knows (a shed request does).
      ...(status === 429 || status === 503 ? { 'Retry-After': header('RetryAfter') } : {}),
    },
    content: { 'application/problem+json': { schema: schemaOf(schema) } },
  });
  const success = (response: ContractOperation['response'], operationId: string) => {
    if (response.status === 101)
      return {
        description:
          'Switching Protocols: the connection becomes a WebSocket of JSON text frames. The client sends ' +
          '`x-client-message`, the server sends `x-server-message`.',
        'x-client-message': schemaOf(response.clientSchema),
        'x-server-message': schemaOf(response.schema),
      };
    const headers = cached.has(operationId)
      ? { ETag: header('ETag'), 'Cache-Control': header('CacheControlPublic') }
      : { 'Cache-Control': header('CacheControlNoStore') };
    if (!response.schema) return { description: 'Accepted, without a body.', headers };
    return {
      description: 'Success.',
      headers,
      content: { 'application/json': { schema: schemaOf(response.schema) } },
    };
  };

  /** The Telegram app acts for a user through this header; only a user's own operations take it. */
  const telegramUser = {
    name: 'X-Telegram-User',
    in: 'header',
    required: false,
    description: 'With the service credential: the linked Telegram user the call acts for.',
    schema: { type: 'string', pattern: '^[0-9]{1,20}$' },
  };
  const ifNoneMatch = {
    name: 'If-None-Match',
    in: 'header',
    required: false,
    description: 'An `ETag` the client holds; if it is current the answer is 304 with no body. `*` and lists are read.',
    schema: { type: 'string', maxLength: 1024 },
  };
  const security = ({ auth, callers }: ContractOperation): Json[] => {
    if (auth === 'none') return [];
    if (auth === 'service') return [{ service: [] }];
    return [{ session: [] }, ...(callers.includes('service') ? [{ service: [] }] : [])];
  };

  const paths: Record<string, Json> = {};
  for (const operation of operations) {
    const { request } = operation;
    const errors: Partial<Record<ErrorStatus, z.ZodType>> = {
      ...(request.path || request.query || request.body ? { 400: components.Problem } : {}),
      ...(operation.auth === 'none' ? {} : { 401: components.Problem }),
      429: components.Problem,
      500: components.Problem,
      ...(operation.idempotent ? { 409: components.Problem, 422: components.Problem } : {}),
      ...operation.errors,
    };
    const responses: Json = { [operation.response.status]: success(operation.response, operation.operationId) };
    if (cached.has(operation.operationId))
      responses['304'] = {
        description: 'Not modified: the `If-None-Match` named the current `ETag`; there is no body.',
        headers: { ETag: header('ETag'), 'Cache-Control': header('CacheControlPublic') },
      };
    for (const status of Object.keys(errors)
      .map(Number)
      .sort((a, b) => a - b) as ErrorStatus[]) {
      const schema = errors[status];
      if (schema) responses[status] = problem(status, schema);
    }
    const idempotency = operation.idempotent
      ? [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            description:
              'A key the client makes per intended write; a repeat with the same key and body is answered as the ' +
              'first, never applied twice.',
            schema: { type: 'string', minLength: 8, maxLength: 128 },
          },
        ]
      : [];
    const entry = paths[operation.path] ?? {};
    paths[operation.path] = entry;
    entry[operation.method] = {
      operationId: operation.operationId,
      tags: [operation.tag],
      summary: operation.summary,
      description: operation.description,
      security: security(operation),
      parameters: [
        ...parameters(request.path, 'path'),
        ...parameters(request.query, 'query'),
        ...idempotency,
        ...(cached.has(operation.operationId) ? [ifNoneMatch] : []),
        ...(operation.auth === 'session' && operation.callers.includes('service')
          ? [telegramUser]
          : 'linkedUser' in operation
            ? [{ ...telegramUser, required: true }]
            : []),
      ],
      ...(request.body
        ? { requestBody: { required: true, content: { 'application/json': { schema: schemaOf(request.body) } } } }
        : {}),
      responses,
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'INVICTUS API',
      version: pkg.version,
      description:
        'Generated from the zod schemas and the operation registry of @invictus/schemas. Token amounts are base ' +
        'units with the token decimals; prices, USD and percents are decimal text; a value carries its state ' +
        '(exact, stale, provisional, disputed, unavailable). Errors are RFC 9457 problem details. A 429 carries ' +
        '`Retry-After`, and so does a 503 when the server knows when to ask again; no `RateLimit` header is sent.',
    },
    servers: [{ url: API_ORIGIN, description: 'Production' }],
    tags: TAGS.map((name) => ({ name, description: TAG_DESCRIPTIONS[name] })),
    paths,
    components: {
      schemas,
      headers: {
        ETag: {
          description: 'The entity tag of the answer; send it back in `If-None-Match` to revalidate.',
          schema: { type: 'string' },
        },
        CacheControlPublic: {
          description: 'A public answer: `public, max-age=<seconds>, stale-while-revalidate=<seconds>`.',
          schema: { type: 'string' },
        },
        CacheControlNoStore: {
          description:
            '`no-store`, or `private, no-store` on a response that needs a session: an account read, a write or an error is never kept by a cache.',
          schema: { type: 'string', enum: ['no-store', 'private, no-store'] },
        },
        RetryAfter: {
          description: 'Seconds to wait before asking again (RFC 9110).',
          schema: { type: 'integer', minimum: 1 },
        },
      },
      securitySchemes: {
        session: {
          type: 'apiKey',
          in: 'cookie',
          name: 'session',
          description: 'An opaque, revocable INVICTUS session set by createSession.',
        },
        service: {
          type: 'http',
          scheme: 'bearer',
          description: "The Telegram app's service credential, on the internal listener only.",
        },
      },
    },
  };
}
