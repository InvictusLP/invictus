import { createLogger } from '@invictus/observability';
import { sql } from 'kysely';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import config from '../../config.ts';
import { buildRegistry, selectChains } from '../../src/engine/registry.ts';
import type { RunnerEvent } from '../../src/engine/runner.ts';
import { loadEnv } from '../../src/env.ts';
import { type Running, startIndexer } from '../../src/indexer.ts';
import { createTestDatabase, type TestDatabase } from './database.ts';

// Foundry v1.8.7 (released 2026-10-29), the multi-platform index pinned by digest.
const ANVIL_IMAGE =
  'ghcr.io/foundry-rs/foundry@sha256:6fec6dc8249fb0231144b159e4ee1d86e486e3dc8eccb09a25e5e16ce494236b';
/** The chain under test follows Robinhood's rules: finality by depth, a fork bound of 4,000 blocks. */
const FORK_BOUND = 4_000;

describe('the indexer on a real EVM node whose chain is reorganised', () => {
  let database: TestDatabase;
  let container: StartedTestContainer;
  let url: string;
  let running: Running;
  const events: RunnerEvent[] = [];
  let nonce = 0;

  const rpc = async <T>(method: string, ...params: unknown[]): Promise<T> => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++nonce, method, params }),
    });
    const body = (await response.json()) as { result?: T; error?: { message: string } };
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result as T;
  };
  const head = async () => {
    const block = await rpc<{ number: string; hash: string }>('eth_getBlockByNumber', 'latest', false);
    return { number: Number(block.number), hash: block.hash };
  };
  /** Mines `count` blocks whose timestamps start at `timestamp`, so a fork's blocks differ from the ones it replaces. */
  const mine = (count: number, timestamp: number) => rpc('evm_mine', { timestamp, blocks: count });
  const checkpoint = async () => {
    const row = (
      await sql<{
        cursor_block: string;
        cursor_hash: Buffer | null;
      }>`SELECT cursor_block, cursor_hash FROM network.checkpoints WHERE dataset = 'swaps'`.execute(database.owner)
    ).rows[0];
    return row === undefined
      ? undefined
      : { number: Number(row.cursor_block), hash: `0x${row.cursor_hash?.toString('hex')}` };
  };
  const waitFor = async (condition: () => Promise<boolean>, what: string, seconds = 60) => {
    for (let i = 0; i < seconds * 10; i++) {
      if (await condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const atHead = async () => {
    const [node, stored] = [await head(), await checkpoint()];
    return stored?.number === node.number && stored.hash === node.hash;
  };
  const reorgs = () => events.flatMap((event) => (event.type === 'reorg' ? [event.depth] : []));

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), []);
    container = await new GenericContainer(ANVIL_IMAGE)
      .withCommand(['anvil --host 0.0.0.0 --no-mining --chain-id 4663'])
      .withExposedPorts(8545)
      .withWaitStrategy(Wait.forLogMessage(/Listening on/))
      .start();
    url = `http://${container.getHost()}:${container.getMappedPort(8545)}`;
    await mine(20, 1_800_000_000);
    const env = loadEnv({
      INVICTUS_ENV: 'local',
      DATABASE_URL: database.url,
      CACHE_REDIS_URL: inject('redisUrl'),
      RPC_ROBINHOOD_PRIMARY: url,
      // The audit reads need an operator of their own: the same node under another host name stands in for it here.
      AUDIT_RPC_ROBINHOOD: `http://${container.getHost() === '127.0.0.1' ? 'localhost' : '127.0.0.1'}:${container.getMappedPort(8545)}`,
    });
    const log = createLogger({ service: 'indexer', role: 'test', version: '0', env: 'local', level: 'silent' });
    running = await startIndexer({
      env,
      registry: selectChains(buildRegistry(config), ['eip155:4663']),
      log,
      onEvent: (_chain, event) => events.push(event),
    });
  }, 180_000);

  afterAll(async () => {
    // Each cleanup runs whatever the one before it did; every failure is reported once all have been tried.
    const failures: unknown[] = [];
    for (const cleanup of [() => running?.stop(), () => container?.stop(), () => database?.close()])
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length > 0) throw new AggregateError(failures, 'cleanup failed');
  });

  it('follows the chain, and a reorg of depth 1 or 3 leaves the checkpoint on the new canonical head', async () => {
    await waitFor(atHead, 'the first head');
    let timestamp = 1_900_000_000;
    for (const depth of [1, 3]) {
      const before = await head();
      const snapshot = await rpc<string>('evm_snapshot');
      timestamp += 1_000;
      await mine(depth, timestamp);
      await waitFor(atHead, `the head ${depth} blocks on`);
      expect(await rpc('evm_revert', snapshot)).toBe(true);
      expect((await head()).hash).toBe(before.hash);
      timestamp += 1_000_000;
      await mine(depth + 2, timestamp);
      await waitFor(atHead, `the head after a reorg of ${depth}`);
    }
    expect(reorgs()).toEqual([1, 3]);
  }, 120_000);

  it('stops with the reason when the reorg goes past the fork bound', async () => {
    await waitFor(atHead, 'the head');
    const snapshot = await rpc<string>('evm_snapshot');
    await mine(FORK_BOUND + 3, 2_000_000_000);
    await waitFor(atHead, 'the head past the bound', 600);
    expect(await rpc('evm_revert', snapshot)).toBe(true);
    await mine(FORK_BOUND + 5, 2_100_000_000);
    await waitFor(
      async () =>
        events.some(
          (event) => event.type === 'state' && event.to.kind === 'halted' && event.to.reason === 'fork-too-deep',
        ),
      'the chain to halt',
      300,
    );
    // A reorg the checkpoint cannot be walked back across is not a reorg of some depth: nothing is rolled back.
    expect(reorgs()).toEqual([1, 3]);
  }, 900_000);
});
