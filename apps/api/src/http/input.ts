import type { ContractOperation } from '@invictus/contracts';
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { AppError } from './problem.ts';
import { unknownKeys } from './unknown-keys.ts';

const PARTS = ['path', 'query', 'body'] as const;

/**
 * Parses the path, query and body against the registry entry, once, at the boundary. Objects are strict, so an unknown
 * query key is refused; a parsed query has its defaults filled.
 */
export function parseInput(operation: ContractOperation, request: FastifyRequest): Record<string, unknown> {
  const sources = { path: request.params, query: request.query, body: request.body };
  const parsed: Record<string, unknown> = {};
  const errors: NonNullable<ConstructorParameters<typeof AppError>[3]>['errors'] = [];
  for (const part of PARTS) {
    const schema = operation.request[part];
    if (!schema) continue;
    const strict = 'strict' in schema && typeof schema.strict === 'function' ? (schema.strict() as z.ZodType) : schema;
    const result = strict.safeParse(sources[part] ?? (part === 'body' ? undefined : {}));
    if (result.success) {
      parsed[part] = result.data;
      // A body is read through a schema that is not strict below its top level: name any key it would have dropped.
      if (part === 'body')
        for (const key of unknownKeys(schema, sources.body))
          errors.push({ field: `body.${key}`.slice(0, 200), code: 'unrecognized_keys', message: 'Unknown key' });
    } else {
      for (const issue of result.error.issues) {
        errors.push({
          field: [part, ...issue.path.map(String)].join('.').slice(0, 200),
          code: issue.code.slice(0, 64),
          message: issue.message.slice(0, 200),
        });
      }
    }
  }
  if (errors.length > 0) {
    throw new AppError(400, 'invalid_input', 'Invalid input', { errors: errors.slice(0, 50) });
  }
  return parsed;
}
