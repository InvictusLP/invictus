import { createLogger } from '@invictus/observability';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import config from '../../config.ts';
import { buildRegistry, selectChains } from '../../src/engine/registry.ts';
import type { RunnerEvent } from '../../src/engine/runner.ts';
import { loadEnv } from '../../src/env.ts';
import { startIndexer } from '../../src/indexer.ts';
import { type FakeNode, startFakeNode } from '../fakes/node.ts';
import { createTestDatabase, type TestDatabase } from './database.ts';

describe('the indexer process, from the environment to the database', () => {
  let database: TestDatabase;
  let node: FakeNode;

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), []);
    node = await startFakeNode({ start: 5000, blockMs: 100 });
  }, 120_000);

  afterAll(async () => {
    await node.close();
    await database.close();
  });

  it('follows a node that mines every 100 ms, keeps its lag and its structures bounded and drains on stop', async () => {
    const env = loadEnv({
      INVICTUS_ENV: 'local',
      DATABASE_URL: database.url,
      CACHE_REDIS_URL: inject('redisUrl'),
      RPC_ROBINHOOD_PRIMARY: node.url,
      AUDIT_RPC_ROBINHOOD: node.url.replace('127.0.0.1', 'localhost'),
    });
    const log = createLogger({ service: 'indexer', role: 'test', version: '0', env: 'local', level: 'silent' });
    const events: RunnerEvent[] = [];
    const running = await startIndexer({
      env,
      registry: selectChains(buildRegistry(config), ['eip155:4663']),
      log,
      onEvent: (_chain, event) => events.push(event),
    });
    // Not a fixed wait: under load the lease and the first reads take longer than the batches that follow.
    for (let i = 0; i < 600 && events.filter((event) => event.type === 'batch').length < 8; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    // Ready while the stores answer and no chain has halted.
    expect(await running.ready()).toBe(true);
    const { drained } = await running.stop();
    expect(drained).toBe(true);

    const batches = events.flatMap((event) => (event.type === 'batch' ? [event] : []));
    expect(batches.length).toBeGreaterThan(3);
    // A batch ends within a few blocks of the head the node reported: well inside 2 × the widest span.
    expect(Math.max(...batches.map((batch) => batch.lagBlocks))).toBeLessThan(40);
    for (const event of events) {
      if (event.type !== 'structures') continue;
      for (const { size, capacity } of event.sizes) expect(size).toBeLessThanOrEqual(capacity);
    }
    const checkpoint = await sql<{
      cursor_block: string;
    }>`SELECT cursor_block FROM network.checkpoints WHERE dataset = 'swaps'`.execute(database.owner);
    expect(Number(checkpoint.rows[0]?.cursor_block)).toBeGreaterThan(5000);
  }, 120_000);

  it('fails with the reason, and leaves nothing running, when a chain has no endpoint', async () => {
    const env = loadEnv({
      INVICTUS_ENV: 'local',
      DATABASE_URL: database.url,
      CACHE_REDIS_URL: inject('redisUrl'),
    });
    const log = createLogger({ service: 'indexer', role: 'test', version: '0', env: 'local', level: 'silent' });
    await expect(
      startIndexer({
        env,
        registry: selectChains(buildRegistry(config), ['eip155:4663']),
        log,
        onEvent: () => undefined,
      }),
    ).rejects.toThrow('no RPC endpoint is configured');
  }, 120_000);
});
