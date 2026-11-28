import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { readChainHealth, readRpcHealth } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const NOW = new Date('2026-11-12T12:00:00Z');
let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
  await sql
    .raw(`
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000), (2, 'eip155:1', 'ethereum', 'evm', 'Ethereum', 1, 64, 20000);
INSERT INTO network.heads (chain_no, latest_block, safe_block, finalized_block, latest_time, updated_at)
  VALUES (1, 1000, 990, 980, '2026-11-12T11:59:50Z', '2026-11-12T11:59:55Z');
INSERT INTO network.checkpoints (chain_no, dataset, scope, cursor_block, updated_at)
  VALUES (1, 'swaps', '', 995, '2026-11-12T11:59:56Z'), (1, 'pools', '', 900, '2026-11-12T11:00:00Z');
INSERT INTO network.rpc_health (chain_no, provider, name, latency_ms, checked_at)
  VALUES (1, 'alpha', 'Alpha', 42, '2026-11-12T11:59:00Z'), (1, 'beta', 'Beta', NULL, '2026-11-12T11:58:00Z');
INSERT INTO network.rpc_usage (bucket, chain_no, provider, method, purpose, requests, errors) VALUES
  ('2026-11-12T11:00:00Z', 1, 'alpha', 'eth_call', 'live', 90, 3),
  ('2026-11-12T10:00:00Z', 1, 'alpha', 'eth_getLogs', 'live', 10, 1),
  ('2026-11-10T10:00:00Z', 1, 'alpha', 'eth_call', 'live', 500, 500);`)
    .execute(db);
});
afterAll(() => own.drop());

describe('chain health', () => {
  it('gives each chain its head and every dataset cursor, and a chain without a head as null', async () => {
    const chains = await readChainHealth(db);
    expect(chains.map((chain) => chain.slug)).toEqual(['base', 'ethereum']);
    expect(chains[0]?.head?.latestBlock).toBe(1000n);
    expect(chains[0]?.cursors.map((cursor) => [cursor.dataset, cursor.cursorBlock])).toEqual([
      ['pools', 900n],
      ['swaps', 995n],
    ]);
    expect(chains[1]).toMatchObject({ head: null, cursors: [] });
  });
});

describe('rpc health', () => {
  it('counts calls and errors in the window only, and a failed check as no latency', async () => {
    const rows = await readRpcHealth(db, NOW, 24);
    expect(rows.map((row) => row.provider)).toEqual(['alpha', 'beta']);
    expect(rows[0]).toMatchObject({ latencyMs: 42, requests: 100n, errors: 4n });
    expect(rows[1]).toMatchObject({ latencyMs: null, requests: 0n, errors: 0n });
  });
});
