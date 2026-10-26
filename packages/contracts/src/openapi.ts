// Builds the OpenAPI 3.1 document from the operation registry. Pure and deterministic: the same registry gives the
// same document, so `scripts/generate-openapi.ts --check` can compare it with the committed file.
import { z } from 'zod';
import { type ContractOperation, components, type ErrorStatus, operations, TAGS } from './registry.ts';

type Json = Record<string, unknown>;
const COMPONENTS = '#/components/schemas/';
const ERROR_DESCRIPTIONS: Record<ErrorStatus, string> = {
  400: 'Invalid input; `errors` names the fields.',
  401: 'No session, or it ended.',
  403: 'Not allowed for this account.',
  404: 'Not found, or not yours.',
  409: 'In conflict with the current state.',
  410: 'No longer available.',
  422: 'Understood but refused.',
  429: 'Too many requests; `retryAfterSeconds` says when to ask again.',
  500: 'Server error.',
};

export function buildOpenApi(): Json {
  const registry = z.registry<{ id: string }>();
  const names = new Map<z.ZodType, string>();
  for (const [name, schema] of Object.entries(components)) {
    registry.add(schema, { id: name });
    names.set(schema, name);
  }
  const options = { target: 'draft-2020-12', io: 'input' } as const;
  const named = z.toJSONSchema(registry, { ...options, uri: (id) => `${COMPONENTS}${id}` }).schemas;
  const schemas = Object.fromEntries(
    Object.entries(named).map(([name, { $schema: _, $id: __, ...schema }]) => [name, schema]),
  );

  /** A named schema by reference; any other written inline, its named parts by reference. */
  const schemaOf = (schema: z.ZodType): Json => {
    const name = names.get(schema);
    if (name) return { $ref: `${COMPONENTS}${name}` };
    const { $schema: _, $defs, ...inline } = z.toJSONSchema(schema, { ...options, metadata: registry });
    for (const id of Object.keys($defs ?? {}))
      if (!(id in schemas)) throw new Error(`Unnamed shared schema ${id}: add it to components`);
    return JSON.parse(JSON.stringify(inline).replaceAll('"#/$defs/', `"${COMPONENTS}`)) as Json;
  };
  const parameters = (schema: z.ZodObject | undefined, location: 'path' | 'query') => {
    if (!schema) return [];
    const json = schemaOf(schema) as { properties?: Record<string, Json>; required?: string[] };
    return Object.entries(json.properties ?? {}).map(([name, property]) => ({
      name,
      in: location,
      required: location === 'path' || (json.required ?? []).includes(name),
      schema: property,
    }));
  };
  const problem = (status: ErrorStatus, schema: z.ZodType) => ({
    description: ERROR_DESCRIPTIONS[status],
    ...(status === 429 ? { headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } } } : {}),
    content: { 'application/problem+json': { schema: schemaOf(schema) } },
  });
  const success = ({ schema, stream }: ContractOperation['response']) => {
    if (!schema) return { description: 'Accepted, without a body.' };
    if (stream === 'sse')
      return {
        description: 'Server-Sent Events; each `data` line is one message of `x-event-schema`.',
        content: { 'text/event-stream': { schema: { type: 'string' }, 'x-event-schema': schemaOf(schema) } },
      };
    return { description: 'Success.', content: { 'application/json': { schema: schemaOf(schema) } } };
  };

  const paths: Record<string, Json> = {};
  for (const operation of operations) {
    const { request } = operation;
    const errors: Partial<Record<ErrorStatus, z.ZodType>> = {
      ...(request.path || request.query || request.body ? { 400: components.Problem } : {}),
      ...(operation.auth === 'session' ? { 401: components.Problem } : {}),
      429: components.Problem,
      500: components.Problem,
      ...operation.errors,
    };
    const responses: Json = { [operation.response.status]: success(operation.response) };
    for (const status of Object.keys(errors)
      .map(Number)
      .sort((a, b) => a - b) as ErrorStatus[]) {
      const schema = errors[status];
      if (schema) responses[status] = problem(status, schema);
    }
    const header = operation.idempotent
      ? [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 200 },
          },
        ]
      : [];
    const entry = paths[operation.path] ?? {};
    paths[operation.path] = entry;
    entry[operation.method] = {
      operationId: operation.operationId,
      tags: [operation.tag],
      summary: operation.summary,
      security: operation.auth === 'session' ? [{ session: [] }] : [],
      parameters: [...parameters(request.path, 'path'), ...parameters(request.query, 'query'), ...header],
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
      version: '0.1.0',
      description:
        'Generated from the zod schemas and the operation registry of @invictus/contracts. Token amounts are base ' +
        'units with the token decimals; prices, USD and percents are decimal text; a value carries its state ' +
        '(exact, stale, provisional, disputed, unavailable). Errors are RFC 9457 problem details.',
    },
    tags: TAGS.map((name) => ({ name })),
    paths,
    components: {
      schemas,
      securitySchemes: {
        session: {
          type: 'apiKey',
          in: 'cookie',
          name: 'session',
          description: 'An opaque, revocable INVICTUS session set by createSession.',
        },
      },
    },
  };
}
