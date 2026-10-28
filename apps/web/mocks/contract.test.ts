import { type ContractOperation, operations, problemSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

// Every read the mock answers must match the contract (packages/contracts), because the web checks each answer with
// the contract's schema and shows nothing it rejects. The mock still answers some routes in the shape of the web's
// old schemas (src/internal); those are listed here and leave the list as their domain moves to the contract.
const NOT_YET_CONTRACT = new Set<string>([
  'listPools',
  'searchPools',
  'listTokens',
  'getNetworkStatus',
  'getPool',
  'listPoolCandles',
  'getPoolDepth',
  'getPoolAnalytics',
  'getPoolStats',
  'estimatePoolRange',
  'quoteZap',
  'quoteSwap',
  'listWallets',
  'listPositions',
  'getPositionReplay',
  'getPortfolioSummary',
  'getPortfolioPerformance',
  'listPortfolioHistory',
  'getPortfolioCalendar',
  'listClaims',
  'listOperations',
]);

// Reads of the contract the mock does not serve yet; their screens are not built (alerts, settings, session, wallet).
const NOT_IN_MOCK = new Set<string>([
  'streamLiveEvents',
  'getMe',
  'listSessions',
  'getSettings',
  'listApprovals',
  'listAlertRules',
  'listInbox',
  // Answers only an operation submitted first; covered with the operations domain.
  'getOperation',
]);

// A query each read needs to be answered at all; the rest take their defaults.
const QUERY: Record<string, string> = {
  listTokens: 'chain=eip155:1',
  checkHandle: 'kind=username&value=satoshi',
  estimatePoolRange: 'low=0.5&high=2',
  quoteZap: 'amountQuote=1000000&range=full',
  quoteSwap: 'side=buy&amount=1000000',
};

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('the mock market is empty');
const pool = first;

/** The operation's path with its parameters filled from the mock's own data. */
function pathOf(operation: ContractOperation) {
  const { chain, protocol, variant, deployment, poolKey } = pool.identity;
  const filled = operation.path
    .replace('{chain}', chain)
    .replace('{protocol}', protocol)
    .replace('{variant}', variant)
    .replace('{deployment}', deployment)
    .replace('{poolKey}', poolKey.value);
  if (!filled.includes('{id}')) return filled;
  // Only the replay reads an id here: the first position of the list, in either shape until positions move.
  const list = runtime.request('/v1/me/positions').body as { items?: { id: string }[]; positions?: { id: string }[] };
  const id = (list.items ?? list.positions ?? [])[0]?.id;
  if (!id) throw new Error(`no id to read ${operation.operationId} with`);
  return filled.replace('{id}', id);
}

const reads = operations.filter((operation) => operation.method === 'get' && !NOT_IN_MOCK.has(operation.operationId));

describe('mock answers against the contract', () => {
  it.each(reads.filter((operation) => !NOT_YET_CONTRACT.has(operation.operationId)))(
    '$operationId answers its contract shape',
    (operation) => {
      const query = QUERY[operation.operationId];
      const answer = runtime.request(query ? `${pathOf(operation)}?${query}` : pathOf(operation));
      expect(answer.status).toBe(operation.response.status);
      const parsed = operation.response.schema?.safeParse(answer.body);
      expect(parsed?.error?.issues ?? []).toEqual([]);
    },
  );

  // Keeps the list honest: a read that already matches must leave it.
  it.each(reads.filter((operation) => NOT_YET_CONTRACT.has(operation.operationId)))(
    '$operationId is still listed because it does not match yet',
    (operation) => {
      const query = QUERY[operation.operationId];
      const answer = runtime.request(query ? `${pathOf(operation)}?${query}` : pathOf(operation));
      const matches =
        answer.status === operation.response.status && operation.response.schema?.safeParse(answer.body).success;
      expect(matches).toBe(false);
    },
  );

  it('answers an unknown route with a problem', () => {
    const answer = runtime.request('/v1/no-such-route');
    expect(answer.status).toBe(404);
    expect(problemSchema.safeParse(answer.body).success).toBe(true);
  });

  it('covers every read of the contract or names why not', () => {
    const known = new Set(operations.map((operation) => operation.operationId));
    for (const id of [...NOT_YET_CONTRACT, ...NOT_IN_MOCK]) expect(known.has(id)).toBe(true);
  });
});
