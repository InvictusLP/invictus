import { readFile } from 'node:fs/promises';
import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';
import { buildOpenApi } from './openapi.ts';
import { operations } from './registry.ts';

const document = buildOpenApi() as {
  openapi: string;
  paths: Record<string, Record<string, { operationId: string; responses: Record<string, unknown> }>>;
  components: { schemas: Record<string, unknown> };
};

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

  it('is the committed openapi.json', async () => {
    const committed = await readFile(new URL('../openapi.json', import.meta.url), 'utf8');
    expect(committed).toBe(`${JSON.stringify(document, null, 2)}\n`);
  });
});
