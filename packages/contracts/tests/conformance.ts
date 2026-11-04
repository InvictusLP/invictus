// The requests every implementation of the contract must answer, and the schema each answer must parse with. The web's
// mock API and the real API run the same list, so the two cannot drift from the contract or from each other.
import type { z } from 'zod';
import { type ContractOperation, type OperationId, operations } from '../src/index.ts';

/** The data a case needs from the implementation under test: one pool, and the ids of one account's records. */
export type ConformanceFixtures = {
  pool: { chain: string; protocol: string; variant: string; deployment: string; poolKey: string };
  /** A token of the pool, by address (`native` for the chain's own asset). */
  tokenAddress: string;
  /** The id of a closed position of the signed-in account. */
  positionId: string;
  /** The id of a wallet of the signed-in account. */
  walletId: string;
};

export type ConformanceCase = {
  operationId: OperationId;
  method: 'GET';
  /** Path and query, ready to send. */
  url: string;
  /** Who sends it: nobody in particular, a signed-in account, or the Telegram app. */
  caller: 'anon' | 'session' | 'service';
  status: 200;
  /** The answer's body must parse with this. */
  schema: z.ZodType;
};

/** A query a read needs to be answered at all; the rest take their defaults. */
const QUERY: Partial<Record<OperationId, string>> = {
  listTokens: 'chain=ethereum',
  checkHandle: 'kind=username&value=satoshi',
  estimatePoolRange: 'low=0.5&high=2',
  listPoolCandles: 'interval=1h',
  quoteZap: 'amountQuote=1000000&range=full',
  quoteSwap: 'sell=quote&amount=1000000',
};

/** The reads no case covers, and why. A write is not a case yet: it needs state a fixture cannot give. */
export const NOT_COVERED: Partial<Record<OperationId, string>> = {
  streamLiveEvents: 'A WebSocket, not a request and an answer: the live client test covers it.',
  getOperation: 'Answers only for an operation that was submitted first.',
};

const callerOf = (operation: ContractOperation): ConformanceCase['caller'] =>
  operation.auth === 'none' ? 'anon' : operation.auth;

/** The path of an operation with its parameters filled from the fixtures. */
export function pathOf(path: string, fixtures: ConformanceFixtures): string {
  const { pool } = fixtures;
  const values: Record<string, string> = {
    ...pool,
    address: fixtures.tokenAddress,
    id: path.includes('/positions/') ? fixtures.positionId : fixtures.walletId,
  };
  return path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no fixture for {${name}} in ${path}`);
    return encodeURIComponent(value);
  });
}

/** One case for every read that is a request and an answer; the writes are covered with the operation they belong to. */
export function conformanceCases(fixtures: ConformanceFixtures): ConformanceCase[] {
  const cases: ConformanceCase[] = [];
  for (const operation of operations as readonly ContractOperation[]) {
    if (operation.method !== 'get' || operation.operationId in NOT_COVERED) continue;
    if (operation.response.status !== 200 || !operation.response.schema) continue;
    const query = QUERY[operation.operationId as OperationId];
    cases.push({
      operationId: operation.operationId as OperationId,
      method: 'GET',
      url: pathOf(operation.path, fixtures) + (query ? `?${query}` : ''),
      caller: callerOf(operation),
      status: 200,
      schema: operation.response.schema,
    });
  }
  return cases;
}
