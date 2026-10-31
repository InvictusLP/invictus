import { type ContractOperation, operations, problemSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

// Every read the mock answers must match the contract (packages/contracts), because the web checks each answer with
// the contract's schema and shows nothing it rejects.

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
  // The Telegram app's, on the internal listener; the browser never calls it.
  'listDeliveries',
]);

// A query each read needs to be answered at all; the rest take their defaults.
const QUERY: Record<string, string> = {
  listTokens: 'chain=eip155:1',
  checkHandle: 'kind=username&value=satoshi',
  estimatePoolRange: 'low=0.5&high=2',
  listPoolCandles: 'interval=1h',
  quoteZap: 'amountQuote=1000000&range=full',
  quoteSwap: 'sell=quote&amount=1000000',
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
    .replace('{poolKey}', poolKey.value)
    // A token by its address: the pool's base token, on the registry.
    .replace('{address}', pool.base.address ?? 'native');
  if (!filled.includes('{id}')) return filled;
  // Only the replay reads an id here: a closed position's, the first of the history by position.
  const history = runtime.request('/v1/me/portfolio/history?group=position').body as {
    rows: { subject: { kind: string; id?: string } }[];
  };
  const id = history.rows.find((row) => row.subject.kind === 'position')?.subject.id;
  if (!id) throw new Error(`no id to read ${operation.operationId} with`);
  return filled.replace('{id}', id);
}

const reads = operations.filter((operation) => operation.method === 'get' && !NOT_IN_MOCK.has(operation.operationId));

describe('mock answers against the contract', () => {
  it.each(reads)('$operationId answers its contract shape', (operation) => {
    const query = QUERY[operation.operationId];
    const answer = runtime.request(query ? `${pathOf(operation)}?${query}` : pathOf(operation));
    expect(answer.status).toBe(operation.response.status);
    const parsed = operation.response.schema?.safeParse(answer.body);
    expect(parsed?.error?.issues ?? []).toEqual([]);
  });

  it('answers an unknown route with a problem', () => {
    const answer = runtime.request('/v1/no-such-route');
    expect(answer.status).toBe(404);
    expect(problemSchema.safeParse(answer.body).success).toBe(true);
  });

  it('covers every read of the contract or names why not', () => {
    const known = new Set<string>(operations.map((operation) => operation.operationId));
    for (const id of NOT_IN_MOCK) expect(known.has(id)).toBe(true);
  });
});
