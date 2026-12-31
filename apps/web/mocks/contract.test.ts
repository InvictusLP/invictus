import { operations, problemSchema } from '@invictus/schemas';
import { type ConformanceFixtures, conformanceCases } from '@invictus/schemas/tests';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

// Every read the mock answers must match the contract (packages/schemas), because the web checks each answer with
// the contract's schema and shows nothing it rejects.

// Reads of the contract the mock does not serve yet; their screens are not built (alerts, settings, session, wallet).
const NOT_IN_MOCK = new Set<string>([
  'streamLiveEvents',
  'getMe',
  'listInbox',
  'listAlertRules',
  // Answers only an operation submitted first; covered with the operations domain.
  'getOperation',
  // The Telegram app's, on the internal listener; the browser never calls them.
  'listDeliveries',
  'getTelegramStatus',
  'listTelegramPositions',
  'getTelegramPosition',
  'listTelegramInbox',
  'listTelegramRules',
  'getTelegramRule',
  'listTelegramWallets',
  'listTelegramSessions',
  'getTelegramResult',
]);

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const first = runtime.market[0];
if (!first) throw new Error('the mock market is empty');
const pool = first;

/** The mock's own data for the shared cases: its first pool, and the ids of its signed-in account. */
function fixtures(): ConformanceFixtures {
  const { chain, protocol, variant, deployment, poolKey } = pool.identity;
  // Only the replay reads a position id here: a closed position's, the first of the history by position.
  const history = runtime.request('/v1/me/portfolio/history?group=position').body as {
    rows: { subject: { kind: string; id?: string } }[];
  };
  const positionId = history.rows.find((row) => row.subject.kind === 'position')?.subject.id;
  const wallets = runtime.request('/v1/me/wallets').body as { wallets: { id: string }[] };
  const walletId = wallets.wallets[0]?.id;
  if (!positionId || !walletId) throw new Error('the mock has no position or wallet to read with');
  return {
    pool: { chain, protocol, variant, deployment, poolKey: poolKey.value },
    tokenAddress: pool.base.address ?? 'native',
    positionId,
    walletId,
  };
}

const reads = conformanceCases(fixtures()).filter((entry) => !NOT_IN_MOCK.has(entry.operationId));

describe('mock answers against the contract', () => {
  it.each(reads)('$operationId answers its contract shape', (entry) => {
    const answer = runtime.request(entry.url);
    expect(answer.status).toBe(entry.status);
    expect(entry.schema.safeParse(answer.body).error?.issues ?? []).toEqual([]);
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
