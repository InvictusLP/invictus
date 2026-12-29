import { readFile } from 'node:fs/promises';
import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { API_ORIGIN, buildOpenApi } from './openapi.ts';
import { OPERATION_KINDS } from './private/operations.ts';
import { CACHED_READS, operations } from './registry.ts';

type Schema = {
  $ref?: string;
  description?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema | boolean;
  additionalProperties?: Schema | boolean;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
};
type Operation = {
  operationId: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters: { name: string; description?: string }[];
  requestBody?: { content: Record<string, { schema: Schema }> };
  responses: Record<string, unknown>;
};
const document = buildOpenApi() as {
  openapi: string;
  tags: { name: string; description?: string }[];
  paths: Record<string, Record<string, Operation>>;
  info: { version: string };
  servers: { url: string }[];
  components: { schemas: Record<string, Schema>; headers: Record<string, unknown> };
};
const allOperations = Object.values(document.paths).flatMap((methods) => Object.values(methods));

/** Every object in `value`, following named references when schemas are supplied, with the path that leads to it. */
function objects(value: unknown, schemas: Record<string, Schema> = {}) {
  const found: [string, Record<string, unknown>][] = [];
  const visited = new Set<object>();
  function visit(value: unknown, path = '') {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) for (const [i, item] of value.entries()) visit(item, `${path}[${i}]`);
    else {
      const node = value as Record<string, unknown>;
      found.push([path, node]);
      if (typeof node.$ref === 'string') visit(schemas[node.$ref.split('/').pop() ?? ''], path);
      for (const [key, item] of Object.entries(node)) visit(item, `${path}.${key}`);
    }
    // Only ancestors are visited: a shared schema must still be checked at each request field path.
    visited.delete(value);
  }
  visit(value);
  return found;
}
/** A property is described on itself, or by the named schema it refers to. */
const described = (schema: Schema) =>
  Boolean(schema.description) ||
  Boolean(schema.$ref && document.components.schemas[schema.$ref.split('/').pop() ?? '']?.description);

function references(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) references(item, found);
  else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value)) {
      if (key === '$ref' && typeof item === 'string') found.push(item);
      else references(item, found);
    }
  return found;
}

/** Inspect schema positions, excluding metadata and property-name dictionaries. */
function untypedSchemas(root: Schema, schemas: Record<string, Schema> = {}) {
  const found: string[] = [];
  const visited = new Set<Schema>();
  function visit(schema: Schema | boolean, path = '') {
    if (schema === false) return;
    if (schema === true) {
      found.push(path);
      return;
    }
    if (visited.has(schema)) return;
    visited.add(schema);
    if (
      !schema.$ref &&
      !schema.type &&
      !schema.enum &&
      schema.const === undefined &&
      !schema.anyOf &&
      !schema.oneOf &&
      !schema.allOf
    )
      found.push(path);
    if (schema.$ref) {
      const target = schemas[schema.$ref.split('/').pop() ?? ''];
      if (target) visit(target, path);
    }
    for (const [name, property] of Object.entries(schema.properties ?? {}))
      visit(property, `${path}.properties.${name}`);
    for (const key of ['items', 'additionalProperties'] as const)
      if (schema[key] !== undefined) visit(schema[key], `${path}.${key}`);
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const)
      for (const [i, branch] of (schema[key] ?? []).entries()) visit(branch, `${path}.${key}[${i}]`);
    visited.delete(schema);
  }
  visit(root);
  return found;
}

describe('OpenAPI document', () => {
  it('detects untyped signing values through properties, records, arrays and referenced alternatives', () => {
    const schema = {
      type: 'object',
      properties: {
        amount: { description: 'An unconstrained value.' },
        record: { type: 'object', additionalProperties: {} },
        array: { type: 'array', items: true },
        nested: { anyOf: [{ $ref: '#/components/schemas/Nested' }, { type: 'integer' }] },
      },
    };
    expect(untypedSchemas(schema, { Nested: { type: 'array', items: {} } })).toEqual([
      '.properties.amount',
      '.properties.record.additionalProperties',
      '.properties.array.items',
      '.properties.nested.anyOf[0].items',
    ]);
  });

  it('visits nested request references at every field path, including arrays and alternatives', () => {
    const nested = { properties: { missing: { type: 'string' } } };
    const schemas = {
      Request: {
        properties: {
          first: { $ref: '#/components/schemas/Items' },
          second: { $ref: '#/components/schemas/Items' },
        },
      },
      Items: { type: 'array', items: { anyOf: [{ $ref: '#/components/schemas/Nested' }] } },
      Nested: nested,
    };
    const paths = objects({ $ref: '#/components/schemas/Request' }, schemas)
      .filter(([, node]) => node === nested)
      .map(([path]) => path);
    expect(paths).toEqual(['.properties.first.items.anyOf[0]', '.properties.second.items.anyOf[0]']);
  });

  it('stops at reference cycles while still visiting the remaining request fields', () => {
    const schemas = {
      Request: {
        properties: {
          self: { $ref: '#/components/schemas/Request' },
          child: { $ref: '#/components/schemas/Child' },
          missing: { type: 'string' },
        },
      },
      Child: { properties: { parent: { $ref: '#/components/schemas/Request' }, missing: { type: 'string' } } },
    };
    const fields = objects({ $ref: '#/components/schemas/Request' }, schemas).flatMap(([path, node]) =>
      Object.keys((node as Schema).properties ?? {})
        .filter((name) => name === 'missing')
        .map((name) => `${path}.${name}`),
    );
    expect(fields).toEqual(['.missing', '.properties.child.missing']);
  });

  it('validates as OpenAPI 3.1', async () => {
    const validator = new Validator();
    const result = await validator.validate(structuredClone(document));
    expect(result.errors ?? []).toEqual([]);
    expect(result.valid).toBe(true);
    expect(validator.version).toBe('3.1');
  });

  it('resolves every reference to a named schema', () => {
    const names = new Set(Object.keys(document.components.schemas));
    const headers = new Set(Object.keys(document.components.headers));
    for (const ref of references(document)) {
      expect(ref).toMatch(/^#\/components\/(schemas|headers)\//);
      if (ref.startsWith('#/components/headers/'))
        expect(headers.has(ref.slice('#/components/headers/'.length)), ref).toBe(true);
      else expect(names.has(ref.slice('#/components/schemas/'.length)), ref).toBe(true);
    }
  });

  it('holds every registry operation, with its operationId and a success or upgrade answer', () => {
    const found = Object.values(document.paths).flatMap((methods) => Object.values(methods));
    expect(found.map((operation) => operation.operationId).sort()).toEqual(
      operations.map((operation) => operation.operationId).sort(),
    );
    for (const operation of found)
      expect(Object.keys(operation.responses).some((status) => status.startsWith('2') || status === '101')).toBe(true);
  });

  // What an agent needs to choose and call an operation without reading the code (agent-ready). Response fields
  // whose name says what they are may go without a description; everything a caller sends may not.
  it('describes every operation, tag, parameter, named schema and request field', () => {
    for (const { operationId, summary, description, tags } of allOperations) {
      expect(summary, operationId).toBeTruthy();
      expect(description, operationId).toBeTruthy();
      expect(tags, operationId).toHaveLength(1);
    }
    expect(document.tags.filter((tag) => !tag.description)).toEqual([]);
    const parameters = allOperations.flatMap(({ operationId, parameters }) =>
      parameters.filter((parameter) => !parameter.description).map(({ name }) => `${operationId}?${name}`),
    );
    expect(parameters).toEqual([]);
    const schemas = Object.entries(document.components.schemas).filter(([, schema]) => !schema.description);
    expect(schemas.map(([name]) => name)).toEqual([]);
    const fields = allOperations.flatMap(({ operationId, requestBody }) => {
      const body = requestBody?.content['application/json']?.schema;
      return objects(body, document.components.schemas).flatMap(([path, node]) =>
        Object.entries((node as Schema).properties ?? {})
          .filter(([, property]) => !described(property))
          .map(([name]) => `${operationId}${path}.${name}`),
      );
    });
    expect(fields).toEqual([]);
  });

  it('carries no binary float: a fractional figure is decimal text (IEEE 754 is never on the wire)', () => {
    const floats = objects(document)
      .filter(([, node]) => node.type === 'number' || (Array.isArray(node.type) && node.type.includes('number')))
      .filter(([, node]) => !(Array.isArray(node.enum) && node.enum.every(Number.isInteger)))
      .filter(([, node]) => !Number.isInteger(node.const))
      .map(([path]) => path);
    expect(floats).toEqual([]);
    expect(untypedSchemas(document.components.schemas.ToSign ?? {}, document.components.schemas)).toEqual([]);
  });

  it('describes the order requirement for both operation branches, including pre-placement', () => {
    const branches = document.components.schemas.Operation?.oneOf;
    expect(branches).toHaveLength(2);
    const limitOrder = branches?.find((branch) => branch.properties?.kind?.const === 'limit-order');
    const other = branches?.find((branch) => branch.properties?.kind?.enum);
    expect(other?.properties?.kind?.enum).toEqual(OPERATION_KINDS.filter((kind) => kind !== 'limit-order'));
    expect(limitOrder?.required).toContain('order');
    expect(other?.required).toContain('order');
    expect(other?.properties?.order?.type).toBe('null');
    const order = limitOrder?.properties?.order;
    expect(order?.type).toBe('object');
    expect(order?.required).toEqual(['state', 'filledPercent', 'side', 'atUsd', 'inputBasis']);
    expect(order?.properties?.state?.enum).toEqual(['unplaced', 'resting', 'filled', 'cancelled', 'expired']);
    expect(order?.properties?.state?.description).toContain('unplaced');
  });

  it('is the committed openapi.json', async () => {
    const committed = await readFile(new URL('../openapi.json', import.meta.url), 'utf8');
    expect(committed).toBe(`${JSON.stringify(document, null, 2)}\n`);
  });

  it('describes the service credential and the operations that take it', () => {
    const doc = document as unknown as {
      components: { securitySchemes: Record<string, unknown> };
      paths: Record<string, Record<string, { security: unknown[]; parameters: { name: string }[] }>>;
    };
    expect(doc.components.securitySchemes.service).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(doc.paths['/v1/telegram/deliveries']?.get?.security).toEqual([{ service: [] }]);
    expect(doc.paths['/v1/me/inbox']?.get?.security).toEqual([{ session: [] }, { service: [] }]);
    expect(doc.paths['/v1/me/inbox']?.get?.parameters.map((parameter) => parameter.name)).toContain('X-Telegram-User');
    const linked = operations.filter((operation) => 'linkedUser' in operation);
    expect(linked).toHaveLength(12);
    for (const { path, method } of linked) {
      expect(document.paths[path]?.[method]).toMatchObject({
        security: [{ service: [] }],
        parameters: expect.arrayContaining([
          expect.objectContaining({ name: 'X-Telegram-User', required: true, in: 'header' }),
        ]),
      });
    }
    expect(doc.paths['/v1/session']?.post?.security).toEqual([]);
  });

  it('describes the live upgrade with both message schemas in components', () => {
    const doc = document as unknown as {
      components: { schemas: Record<string, unknown> };
      paths: Record<string, Record<string, { responses: Record<string, Record<string, unknown>> }>>;
    };
    const upgrade = doc.paths['/v1/live']?.get?.responses['101'];
    expect(upgrade?.['x-client-message']).toEqual({ $ref: '#/components/schemas/LiveClientMessage' });
    expect(upgrade?.['x-server-message']).toEqual({ $ref: '#/components/schemas/LiveServerMessage' });
    expect(Object.keys(doc.components.schemas)).toEqual(
      expect.arrayContaining(['LiveClientMessage', 'LiveServerMessage']),
    );
    expect(Object.keys(doc.paths).some((path) => path.includes('{connection}'))).toBe(false);
  });

  it('versions itself from the contract package and lists the production origin', () => {
    expect(document.info.version).toBe(pkg.version);
    expect(document.servers).toEqual([{ url: API_ORIGIN, description: 'Production' }]);
  });

  it('declares each header once and references it: cached reads carry ETag and a public Cache-Control, the rest no-store', () => {
    expect(Object.keys(document.components.headers).sort()).toEqual([
      'CacheControlNoStore',
      'CacheControlPublic',
      'ETag',
      'RetryAfter',
    ]);
    const cachedIds = new Set<string>(CACHED_READS);
    for (const operation of allOperations as (Operation & { operationId: string; parameters?: { name: string }[] })[]) {
      const responses = operation.responses as Record<string, { headers?: Record<string, { $ref: string }> }>;
      const ok = responses[Object.keys(responses).find((status) => status.startsWith('2')) ?? ''];
      if (!ok) continue; // a WebSocket upgrade has no cache headers
      const names = Object.values(ok.headers ?? {}).map((header) => header.$ref.split('/').pop());
      if (cachedIds.has(operation.operationId)) {
        expect(names.sort(), operation.operationId).toEqual(['CacheControlPublic', 'ETag']);
        expect(responses['304'], operation.operationId).toBeDefined();
        expect(operation.parameters?.some((parameter) => parameter.name === 'If-None-Match')).toBe(true);
      } else {
        expect(names, operation.operationId).toEqual(['CacheControlNoStore']);
        expect(responses['304']).toBeUndefined();
      }
    }
  });

  it('marks every problem no-store and gives 429 and 503 their Retry-After', () => {
    for (const operation of allOperations) {
      const responses = operation.responses as Record<string, { headers?: Record<string, { $ref: string }> }>;
      for (const [status, response] of Object.entries(responses)) {
        if (!/^[45]/.test(status)) continue;
        expect(response.headers?.['Cache-Control']?.$ref, status).toBe('#/components/headers/CacheControlNoStore');
        expect(response.headers?.['Retry-After'] !== undefined, status).toBe(status === '429' || status === '503');
      }
    }
  });
});
