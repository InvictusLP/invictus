import { readFile } from 'node:fs/promises';
import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';
import { buildOpenApi } from './openapi.ts';
import { operations } from './registry.ts';

type Schema = {
  $ref?: string;
  description?: string;
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, Schema>;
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
  components: { schemas: Record<string, Schema> };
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

describe('OpenAPI document', () => {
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
    for (const ref of references(document)) {
      expect(ref).toMatch(/^#\/components\/schemas\//);
      expect(names.has(ref.slice('#/components/schemas/'.length)), ref).toBe(true);
    }
  });

  it('holds every registry operation, with its operationId and a success answer', () => {
    const found = Object.values(document.paths).flatMap((methods) => Object.values(methods));
    expect(found.map((operation) => operation.operationId).sort()).toEqual(
      operations.map((operation) => operation.operationId).sort(),
    );
    for (const operation of found)
      expect(Object.keys(operation.responses).some((status) => status.startsWith('2'))).toBe(true);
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
  });

  it('is the committed openapi.json', async () => {
    const committed = await readFile(new URL('../openapi.json', import.meta.url), 'utf8');
    expect(committed).toBe(`${JSON.stringify(document, null, 2)}\n`);
  });
});
