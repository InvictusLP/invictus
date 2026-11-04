import type { ContractOperation } from '@invictus/contracts';
import { metrics } from '@opentelemetry/api';
import { AppError } from './problem.ts';

const invalidOutput = metrics
  .getMeter('invictus-api')
  .createCounter('api.output.invalid', { description: 'Answers that broke their registry schema, by operation.' });

/**
 * Parses an answer against its registry entry. An answer that breaks its schema is a defect of ours: it is counted and
 * answered as a 500 problem, never sent.
 */
export function parseOutput(operation: ContractOperation, answer: unknown): unknown {
  const { schema } = operation.response;
  if (!schema) return undefined;
  const result = schema.safeParse(answer);
  if (result.success) return result.data;
  invalidOutput.add(1, { op: operation.operationId });
  throw new AppError(500, 'invalid_output', 'Internal error');
}
